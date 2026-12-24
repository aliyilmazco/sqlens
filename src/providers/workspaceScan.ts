/**
 * Pure helpers for the workspace "SQL Queries" view: which files to scan,
 * exclude-glob matching, scan limits and grouping of queries by file.
 * No VS Code dependency, so it can be unit-tested directly.
 */
import type { SQLCall } from "../analysis/phpAst";
import type { LineRange } from "./sqlLocation";

export const DEFAULT_SCAN_EXCLUDE: readonly string[] = [
  "**/vendor/**",
  "**/node_modules/**",
  "**/storage/**",
  "**/cache/**",
];
export const DEFAULT_SCAN_MAX_FILES = 2000;
export const MAX_SCAN_MAX_FILES = 20000;
/** Files above this size are skipped (generated code, dumps). */
export const MAX_SCAN_FILE_BYTES = 1024 * 1024;

/** PHP-like file extensions scanned by the view (case-insensitive). */
export const PHP_FILE_EXTENSIONS: readonly string[] = ["php", "phtml", "inc"];

/** findFiles / FileSystemWatcher include glob (globs are case-sensitive). */
export const PHP_FILE_GLOB = `**/*.{${PHP_FILE_EXTENSIONS.flatMap((e) => [e, e.toUpperCase()]).join(",")}}`;

export interface WorkspaceScanSettings {
  exclude: string[];
  maxFiles: number;
}

export function normalizeScanSettings(exclude: unknown, maxFiles: unknown): WorkspaceScanSettings {
  const patterns = Array.isArray(exclude)
    ? exclude.filter((p): p is string => typeof p === "string" && p.trim() !== "").map((p) => p.trim())
    : [...DEFAULT_SCAN_EXCLUDE];
  const numeric = typeof maxFiles === "number" && Number.isFinite(maxFiles) ? Math.floor(maxFiles) : DEFAULT_SCAN_MAX_FILES;
  return { exclude: patterns, maxFiles: Math.min(MAX_SCAN_MAX_FILES, Math.max(1, numeric)) };
}

/** Normalizes a path to forward slashes (Windows-safe). */
export function toSlashPath(path: string): string {
  return path.replace(/\\/g, "/");
}

export function isPhpLikePath(path: string): boolean {
  const match = /\.([A-Za-z0-9]+)$/.exec(toSlashPath(path));
  return match !== null && PHP_FILE_EXTENSIONS.includes(match[1].toLowerCase());
}

const COMMON_FILE_EXTENSION_RE =
  /\.(?:[cm]?[jt]sx?|vue|s?css|less|map|json|lock|log|txt|md|html?|xml|ya?ml|twig|sql|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|zip|gz|tmp|swp|bak)$/i;

/**
 * True when a created or deleted path can be a folder. Watchers report a moved
 * folder as one event, without the files in it; names of common file types are
 * ruled out so that asset builds do not cause a lookup per file.
 */
export function mayBeFolder(path: string): boolean {
  return !isPhpLikePath(path) && !COMMON_FILE_EXTENSION_RE.test(path);
}

/** Keys of a `files.exclude`-style object that are switched on (`true`). */
export function enabledExcludeKeys(value: unknown): string[] {
  if (!value || typeof value !== "object") {
    return [];
  }
  return Object.entries(value as Record<string, unknown>)
    .filter(([, enabled]) => enabled === true)
    .map(([pattern]) => pattern);
}

/** Longer exclude patterns are ignored: a workspace must not be able to block the extension host. */
const MAX_GLOB_CHARS = 1000;

/** Expands `{a,b}` alternatives (nested allowed) to at most `cap` patterns. */
export function expandBraces(pattern: string, cap = 64): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) {
    return [pattern];
  }
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    } else if (ch === "," && depth === 1) {
      commas.push(i);
    }
  }
  if (close === -1) {
    return [pattern];
  }
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const bounds = [open, ...commas, close];
  const results: string[] = [];
  for (let n = 0; n < bounds.length - 1 && results.length < cap; n++) {
    const choice = pattern.slice(bounds[n] + 1, bounds[n + 1]);
    results.push(...expandBraces(head + choice + tail, cap - results.length));
  }
  return results;
}

function expandAll(patterns: readonly string[]): string[] {
  return patterns.filter((pattern) => pattern.length <= MAX_GLOB_CHARS).flatMap((pattern) => expandBraces(pattern));
}

/** Any number of items: characters for `*`, folders for `**`. */
const ANY = Symbol("any");
type Matcher<T> = typeof ANY | ((item: T) => boolean);

/**
 * Wildcard matching that only ever goes back to the last wildcard, so the time
 * grows with the lengths and no pattern can block the extension host.
 */
function matchesAll<T>(items: readonly T[], pattern: readonly Matcher<T>[]): boolean {
  let item = 0;
  let part = 0;
  let lastAny = -1;
  let retryFrom = 0;
  while (item < items.length) {
    const matcher = pattern[part];
    if (matcher === ANY) {
      lastAny = part++;
      retryFrom = item;
    } else if (matcher !== undefined && matcher(items[item])) {
      part++;
      item++;
    } else if (lastAny >= 0) {
      part = lastAny + 1;
      item = ++retryFrom;
    } else {
      return false;
    }
  }
  return pattern.slice(part).every((matcher) => matcher === ANY);
}

/** `[a-z_]` or `[!a-z]`; undefined when the brackets hold no valid set. */
function characterSet(body: string): ((ch: string) => boolean) | undefined {
  const negated = body.startsWith("!") || body.startsWith("^");
  try {
    const set = new RegExp(`^[${negated ? "^" : ""}${body.slice(negated ? 1 : 0).replace(/[\]^]/g, "\\$&")}]$`, "u");
    return (ch) => set.test(ch);
  } catch {
    return undefined; // a range like z-a
  }
}

/** Matcher for one folder or file name. */
function compileSegment(segment: string): (name: string) => boolean {
  if (!/[*?[]/.test(segment)) {
    return (name) => name === segment;
  }
  const pattern: Matcher<string>[] = [];
  const characters = [...segment];
  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i];
    const close = ch === "[" ? characters.indexOf("]", i + 2) : -1;
    const set = close > 0 ? characterSet(characters.slice(i + 1, close).join("")) : undefined;
    if (ch === "*") {
      pattern.push(ANY);
    } else if (ch === "?") {
      pattern.push(() => true);
    } else if (set) {
      pattern.push(set);
      i = close;
    } else {
      pattern.push((other) => other === ch);
    }
  }
  return (name) => matchesAll([...name], pattern);
}

function pathSegments(path: string): string[] {
  return toSlashPath(path)
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
}

/** Matcher for a relative path, for one brace-free glob. */
function compileGlob(glob: string): Matcher<string>[] {
  return pathSegments(glob).map((segment) => (segment === "**" ? ANY : compileSegment(segment)));
}

/**
 * Builds a matcher for exclude globs with folder semantics: a path is
 * excluded when it, or any of its parent folders, matches a pattern.
 */
export function createExcludeMatcher(patterns: readonly string[]): (relativePath: string) => boolean {
  const globs = expandAll(patterns)
    .map(compileGlob)
    .filter((glob) => glob.length > 0);
  return (relativePath) => {
    const segments = pathSegments(relativePath);
    return globs.some((glob) => matchesAll(segments, [...glob, ANY]));
  };
}

/** One glob for `workspace.findFiles` excludes: `{a,b,c}` (braces expanded first). */
export function buildExcludeGlob(patterns: readonly string[]): string | undefined {
  const expanded = expandAll(patterns).filter((p) => !/[{},]/.test(p));
  if (expanded.length === 0) {
    return undefined;
  }
  return expanded.length === 1 ? expanded[0] : `{${expanded.join(",")}}`;
}

/**
 * Picks the files to scan: PHP-like, not excluded, sorted, at most maxFiles.
 */
export function selectScanTargets<T>(
  files: readonly T[],
  relativePathOf: (file: T) => string,
  settings: WorkspaceScanSettings,
  isExcluded: (relativePath: string) => boolean = createExcludeMatcher(settings.exclude)
): { files: T[]; truncated: boolean } {
  const candidates = files
    .map((file) => ({ file, path: toSlashPath(relativePathOf(file)) }))
    .filter((c) => isPhpLikePath(c.path) && !isExcluded(c.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files: candidates.slice(0, settings.maxFiles).map((c) => c.file),
    truncated: candidates.length > settings.maxFiles,
  };
}

/** Cheap pre-check: text that cannot contain PHP code yields no queries. */
export function mayContainPhp(text: string): boolean {
  return text.includes("<?");
}

export interface ScannedQuery {
  query: SQLCall;
  range: LineRange;
}

export interface FileQueries {
  key: string;
  relativePath: string;
  queries: ScannedQuery[];
}

export interface FileGroup {
  key: string;
  relativePath: string;
  /** File name only. */
  label: string;
  /** Folder (relative), empty at the root. */
  folder: string;
  queries: ScannedQuery[];
}

/** Queries worth listing (ezSQL helpers like hide_errors() carry no SQL). */
export function listableQueries<Q extends { query: SQLCall }>(queries: readonly Q[]): Q[] {
  return queries.filter((q) => q.query.sql.trim() !== "");
}

export function splitRelativePath(relativePath: string): { label: string; folder: string } {
  const path = toSlashPath(relativePath);
  const slash = path.lastIndexOf("/");
  return slash === -1
    ? { label: path, folder: "" }
    : { label: path.slice(slash + 1), folder: path.slice(0, slash) };
}

/** Groups by file, drops files without listable queries, sorts by path then line. */
export function groupQueriesByFile(files: Iterable<FileQueries>): FileGroup[] {
  const groups: FileGroup[] = [];
  for (const file of files) {
    const queries = listableQueries(file.queries).sort(
      (a, b) => a.range.startLine - b.range.startLine || a.range.startCharacter - b.range.startCharacter
    );
    if (queries.length === 0) {
      continue;
    }
    const { label, folder } = splitRelativePath(file.relativePath);
    groups.push({ key: file.key, relativePath: toSlashPath(file.relativePath), label, folder, queries });
  }
  return groups.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
}

/** One-line label for a query. */
export function sqlLabel(sql: string, maxLength = 60): string {
  const cleaned = sql.replace(/\s+/g, " ").trim();
  return cleaned.length <= maxLength ? cleaned : cleaned.slice(0, maxLength - 3) + "...";
}

/** Stable signature to skip tree refreshes when nothing changed. */
export function querySignature(queries: readonly ScannedQuery[]): string {
  return queries
    .map((q) => `${q.range.startLine}:${q.range.startCharacter}:${q.query.isSafe ? 1 : 0}:${q.query.sql}`)
    .join("\u0000");
}
