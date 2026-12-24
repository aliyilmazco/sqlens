import { PreviewResult } from "./types";

const MAX_CELL_CHARS = 200;
const MAX_CELL_BYTES = 32;

const VISIBLE_ESCAPES: Record<string, string> = { "\t": "\\t", "\n": "\\n", "\r": "\\r" };

/** Control characters and line separators would break the one-line-per-row layout. */
function escapeControlCharacters(text: string): string {
  return text.replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (ch) => VISIBLE_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

function formatText(text: string): string {
  if (text.length <= MAX_CELL_CHARS) {
    return escapeControlCharacters(text);
  }
  // Do not cut a surrogate pair in half.
  const head = text.slice(0, MAX_CELL_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  return `${escapeControlCharacters(head)}… (${text.length} characters)`;
}

function formatBytes(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, MAX_CELL_BYTES)).toString("hex");
  return bytes.byteLength > MAX_CELL_BYTES ? `0x${hex}… (${bytes.byteLength} bytes)` : `0x${hex}`;
}

function formatObject(value: object): string {
  try {
    const json = JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item));
    return formatText(json ?? String(value));
  } catch {
    // Circular structures have no JSON form.
    return formatText(String(value));
  }
}

/** One result value as text that stays on one line. */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (value instanceof Uint8Array) {
    return formatBytes(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  return typeof value === "object" ? formatObject(value) : formatText(String(value));
}

/** Output channel lines for a preview: header, separator, rows and a note when rows were left out. */
export function formatPreview(result: PreviewResult): string[] {
  if (result.rows.length === 0) {
    return ["(no results)"];
  }
  const header = result.columns.map(formatCell).join("\t");
  const lines = [
    header,
    "-".repeat(Math.max(result.columns.length * 15, 15)),
    ...result.rows.map((row) => row.map(formatCell).join("\t")),
  ];
  if (result.truncated) {
    lines.push(`(more rows not shown, only the first ${result.rows.length})`);
  }
  return lines;
}
