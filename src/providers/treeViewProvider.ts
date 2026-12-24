import * as vscode from "vscode";
import { SQLCall } from "../analysis/phpAst";
import { dedentSql, summarizeSql } from "../analysis/sqlSummary";
import { toVsRange } from "./queryRanges";
import { injectionRisk } from "./queryStatus";
import { locateQueries } from "./sqlLocation";
import {
  buildExcludeGlob,
  createExcludeMatcher,
  enabledExcludeKeys,
  FileGroup,
  FileQueries,
  groupQueriesByFile,
  isPhpLikePath,
  MAX_SCAN_FILE_BYTES,
  mayContainPhp,
  PHP_FILE_GLOB,
  querySignature,
  ScannedQuery,
  selectScanTargets,
  sqlLabel,
  WorkspaceScanSettings,
} from "./workspaceScan";

export const QUERIES_VIEW_ID = "sqlensQueriesView";

/** Everything the view needs from VS Code and the analyzer (faked in tests). */
export interface QueriesTreeHost {
  isEnabled(): boolean;
  scanSettings(): WorkspaceScanSettings;
  /** `files.exclude` patterns that are switched on. */
  filesExclude(): string[];
  /** Files of the workspace, or only those below `folder`. */
  findFiles(
    include: string,
    exclude: string | undefined,
    maxResults: number,
    folder?: vscode.Uri
  ): Thenable<vscode.Uri[]>;
  isDirectory(uri: vscode.Uri): Thenable<boolean>;
  readFile(uri: vscode.Uri): Thenable<Uint8Array>;
  /** Workspace-relative path, or undefined when outside the workspace. */
  relativePath(uri: vscode.Uri): string | undefined;
  /** The open document for `uri`, if any (its text wins over the disk). */
  openDocument(uri: vscode.Uri): vscode.TextDocument | undefined;
  /** Detects queries; `document` is set for open documents (shared cache). */
  analyze(text: string, document?: vscode.TextDocument): SQLCall[];
  withProgress<T>(task: () => Promise<T>): Thenable<T>;
}

/** Host backed by the VS Code API. Files are read with workspace.fs, never opened as documents. */
export function createVsCodeTreeHost(
  options: Pick<QueriesTreeHost, "isEnabled" | "scanSettings" | "analyze">
): QueriesTreeHost {
  return {
    ...options,
    filesExclude: () => enabledExcludeKeys(vscode.workspace.getConfiguration("files").get("exclude")),
    findFiles: (include, exclude, maxResults, folder) =>
      vscode.workspace.findFiles(folder ? new vscode.RelativePattern(folder, include) : include, exclude, maxResults),
    isDirectory: async (uri) => {
      try {
        return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
      } catch {
        return false; // gone again
      }
    },
    readFile: (uri) => vscode.workspace.fs.readFile(uri),
    relativePath: (uri) =>
      vscode.workspace.getWorkspaceFolder(uri) ? vscode.workspace.asRelativePath(uri, false) : undefined,
    openDocument: (uri) => {
      const key = uri.toString();
      return vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    },
    withProgress: (task) => vscode.window.withProgress({ location: { viewId: QUERIES_VIEW_ID } }, task),
  };
}

interface FileState extends FileQueries {
  uri: vscode.Uri;
  /** Queries came from unsaved editor text: re-read the disk when it closes. */
  fromEditor: boolean;
  signature: string;
}

type SqlTreeNode = FileItem | QueryItem | vscode.TreeItem;

/**
 * A map by URI that knows the folders of its keys. Thousands of files can be
 * deleted at once (`git checkout`), and only for a folder all keys are searched.
 */
class UriMap<T> extends Map<string, T> {
  /** May still hold folders whose files are gone, which only costs a search. */
  private readonly folders = new Set<string>();

  override set(key: string, value: T): this {
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      const folder = key.slice(0, end);
      if (this.folders.has(folder)) {
        break; // and so are its parents
      }
      this.folders.add(folder);
    }
    return super.set(key, value);
  }

  /** Deletes `uri` and everything below it; returns the deleted values. */
  deleteUnder(uri: vscode.Uri): T[] {
    const target = uri.toString().replace(/\/$/, "");
    const removed: T[] = [];
    const remove = (key: string) => {
      const value = this.get(key);
      if (value !== undefined) {
        removed.push(value);
        this.delete(key);
      }
    };
    remove(target);
    if (this.folders.has(target)) {
      [...this.keys()].filter((key) => key.startsWith(`${target}/`)).forEach(remove);
    }
    return removed;
  }
}

/** `key` is `uri` itself or something below it. */
function isAtOrBelow(key: string, uri: vscode.Uri): boolean {
  const target = uri.toString().replace(/\/$/, "");
  return key === target || key.startsWith(`${target}/`);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function decodeUtf8(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

/**
 * Workspace "SQL Queries" view, grouped by file.
 *
 * - The workspace is scanned lazily, the first time the view asks for its
 *   children (it is visible), with exclude globs and a file limit.
 * - Afterwards only single files are re-analyzed: edited documents (live
 *   text) and file-system events (create/change/delete, also of folders).
 *   Events arriving while the first scan runs or while the view is hidden are
 *   queued until the scan is done / the view is shown again.
 */
export class QueriesTreeProvider implements vscode.TreeDataProvider<SqlTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SqlTreeNode | undefined | void>();
  readonly onDidChangeTreeData: vscode.Event<SqlTreeNode | undefined | void> = this.emitter.event;

  /** undefined until the first scan finished. */
  private files: UriMap<FileState> | undefined;
  private scanning: Promise<void> | undefined;
  private generation = 0;
  private truncated = false;
  private settings: WorkspaceScanSettings | undefined;
  private excludeGlob: string | undefined;
  private isExcluded: (relativePath: string) => boolean = () => false;

  private visible = false;
  private readonly pending = new UriMap<vscode.Uri>();
  /** Created paths that may be folders: replaced by the PHP files in them. */
  private readonly pendingFolders = new UriMap<vscode.Uri>();
  /** Deleted while the first scan runs: the scan may already have read them. */
  private deletedDuringScan: vscode.Uri[] = [];
  /** Key of the file that is being read again; undefined when it is deleted meanwhile. */
  private reading: string | undefined;
  private needsRescan = false;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private processing = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly host: QueriesTreeHost) {}

  /** Connects visibility tracking to the tree view. */
  attachView(view: vscode.TreeView<SqlTreeNode>): void {
    this.setVisible(view.visible);
    this.disposables.push(view.onDidChangeVisibility((e) => this.setVisible(e.visible)));
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) {
      return;
    }
    if (this.needsRescan) {
      this.refresh();
    } else if (this.hasPending) {
      this.schedulePending(0);
    }
  }

  /** True once the first scan finished (exposed for tests and status). */
  get isScanned(): boolean {
    return this.files !== undefined;
  }

  /** Drops everything and rescans the next time the view is shown. */
  refresh(): void {
    this.generation++;
    this.files = undefined;
    this.scanning = undefined;
    this.truncated = false;
    this.needsRescan = false;
    this.pending.clear();
    this.pendingFolders.clear();
    this.deletedDuringScan = [];
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = undefined;
    }
    this.emitter.fire();
  }

  getTreeItem(element: SqlTreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: SqlTreeNode): Promise<SqlTreeNode[]> {
    if (!this.host.isEnabled()) {
      return [];
    }
    if (element instanceof FileItem) {
      return element.group.queries.map((q) => new QueryItem(q, element.resourceUri!));
    }
    if (element) {
      return [];
    }

    await this.ensureScanned();
    if (!this.files) {
      return [];
    }
    const groups = groupQueriesByFile(this.files.values());
    const state = groups.length > 15
      ? vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.Expanded;
    const nodes: SqlTreeNode[] = groups.map((group) => new FileItem(group, this.files!.get(group.key)!.uri, state));
    if (this.truncated && this.settings) {
      const info = new vscode.TreeItem(`Scan limited to ${this.settings.maxFiles} PHP files`);
      info.tooltip = "Raise sqlens.workspaceScan.maxFiles or add folders to sqlens.workspaceScan.exclude.";
      info.iconPath = new vscode.ThemeIcon("info");
      info.contextValue = "scanLimit";
      nodes.push(info);
    }
    return nodes;
  }

  /** Live text of an edited PHP document (call debounced). */
  updateFromDocument(document: vscode.TextDocument): void {
    if (!this.host.isEnabled() || !this.inScope(document.uri)) {
      return;
    }
    if (!this.files) {
      if (this.scanning) {
        this.queue(document.uri);
      }
      return;
    }
    const key = document.uri.toString();
    if (!this.files.has(key) && this.isFull()) {
      this.markTruncated();
      return;
    }
    const state = this.buildState(document.uri, document.getText(), document, document.isDirty);
    if (state && this.store(key, state)) {
      this.emitter.fire();
    }
  }

  /** A document was closed: if it had unsaved text, read the file again. */
  onDocumentClosed(document: vscode.TextDocument): void {
    const readFromEditor = this.files
      ? this.files.get(document.uri.toString())?.fromEditor
      : this.scanning && this.inScope(document.uri);
    if (readFromEditor) {
      this.queue(document.uri);
    }
  }

  /**
   * File-system event of a PHP file or a folder, from the watchers or from
   * workspace file operations.
   */
  onFileEvent(uri: vscode.Uri, kind: "create" | "change" | "delete"): void {
    if (!this.files && !this.scanning) {
      return; // never scanned: the first scan will see the current state
    }
    if (kind === "delete") {
      this.removeUnder(uri);
    } else if (this.inScope(uri)) {
      this.queue(uri);
    } else if (kind === "create" && this.mayContainScanTargets(uri)) {
      this.queue(uri, this.pendingFolders);
    }
  }

  /** Removes `uri` and everything below it (deleted/renamed folder). */
  removeUnder(uri: vscode.Uri): void {
    this.pending.deleteUnder(uri);
    this.pendingFolders.deleteUnder(uri);
    if (this.reading !== undefined && isAtOrBelow(this.reading, uri)) {
      this.reading = undefined;
    }
    if (!this.files) {
      this.deletedDuringScan.push(uri);
      return;
    }
    if (this.files.deleteUnder(uri).some((file) => file.queries.length > 0)) {
      this.emitter.fire();
    }
  }

  /** Waits for queued single-file updates (tests). */
  async flushPending(): Promise<void> {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = undefined;
    }
    await this.processPending();
  }

  private ensureScanned(): Promise<void> {
    if (this.files) {
      return Promise.resolve();
    }
    if (!this.scanning) {
      const generation = ++this.generation;
      const run = Promise.resolve(this.host.withProgress(() => this.scan(generation)));
      this.scanning = run
        .catch(() => undefined)
        .then(() => {
          if (this.generation === generation) {
            this.scanning = undefined;
          }
        });
    }
    return this.scanning;
  }

  private async scan(generation: number): Promise<void> {
    this.deletedDuringScan = [];
    const settings = this.host.scanSettings();
    const excludes = [...settings.exclude, ...this.host.filesExclude()];
    const isExcluded = createExcludeMatcher(excludes);
    const excludeGlob = buildExcludeGlob(excludes);
    const found = await this.host.findFiles(PHP_FILE_GLOB, excludeGlob, settings.maxFiles + 1);
    if (generation !== this.generation) {
      return;
    }

    const targets = selectScanTargets(
      found,
      (uri) => this.host.relativePath(uri) ?? uri.path,
      settings,
      isExcluded
    );
    const files = new UriMap<FileState>();
    let count = 0;
    for (const uri of targets.files) {
      if (generation !== this.generation) {
        return;
      }
      const state = await this.analyzeFile(uri);
      if (state) {
        files.set(uri.toString(), state);
      }
      if (++count % 25 === 0) {
        await yieldToEventLoop();
      }
    }
    if (generation !== this.generation) {
      return;
    }

    for (const uri of this.deletedDuringScan) {
      files.deleteUnder(uri);
    }
    this.deletedDuringScan = [];
    this.settings = settings;
    this.excludeGlob = excludeGlob;
    this.isExcluded = isExcluded;
    this.truncated = targets.truncated || found.length > settings.maxFiles;
    this.files = files;
    this.schedulePending();
  }

  private async analyzeFile(uri: vscode.Uri): Promise<FileState | undefined> {
    const document = this.host.openDocument(uri);
    if (document) {
      return this.buildState(uri, document.getText(), document, document.isDirty);
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.host.readFile(uri);
    } catch {
      return undefined; // deleted meanwhile or unreadable
    }
    if (bytes.byteLength > MAX_SCAN_FILE_BYTES) {
      return this.buildState(uri, "", undefined, false);
    }
    return this.buildState(uri, decodeUtf8(bytes), undefined, false);
  }

  private buildState(
    uri: vscode.Uri,
    text: string,
    document: vscode.TextDocument | undefined,
    fromEditor: boolean
  ): FileState | undefined {
    let queries: ScannedQuery[] = [];
    if (mayContainPhp(text)) {
      try {
        const detected = this.host.analyze(text, document);
        queries = locateQueries(text, detected).map(({ query, range }) => ({ query, range }));
      } catch {
        queries = [];
      }
    }
    return {
      key: uri.toString(),
      uri,
      relativePath: this.host.relativePath(uri) ?? uri.path,
      queries,
      fromEditor,
      signature: querySignature(queries),
    };
  }

  /** Stores a file state; true when the visible list changed. */
  private store(key: string, state: FileState): boolean {
    if (!this.files) {
      return false;
    }
    const previous = this.files.get(key);
    this.files.set(key, state);
    return previous?.signature !== state.signature;
  }

  private inScope(uri: vscode.Uri): boolean {
    if (!isPhpLikePath(uri.path)) {
      return false;
    }
    const relative = this.host.relativePath(uri);
    return relative !== undefined && !this.isExcluded(relative);
  }

  /** False for PHP files and for folders whose content is excluded. */
  private mayContainScanTargets(uri: vscode.Uri): boolean {
    const relative = this.host.relativePath(uri);
    return relative !== undefined && !isPhpLikePath(uri.path) && !this.isExcluded(`${relative}/file.php`);
  }

  private get hasPending(): boolean {
    return this.pending.size > 0 || this.pendingFolders.size > 0;
  }

  private isFull(): boolean {
    return this.files !== undefined && this.settings !== undefined && this.files.size >= this.settings.maxFiles;
  }

  private markTruncated(): void {
    if (!this.truncated) {
      this.truncated = true;
      this.emitter.fire();
    }
  }

  private queue(uri: vscode.Uri, target: Map<string, vscode.Uri> = this.pending): void {
    target.set(uri.toString(), uri);
    // A burst bigger than the scan limit (branch switch): rescan instead.
    if (this.files && this.settings && target.size > this.settings.maxFiles) {
      this.pending.clear();
      this.pendingFolders.clear();
      this.needsRescan = true;
      if (this.visible) {
        this.refresh();
      }
      return;
    }
    this.schedulePending();
  }

  private schedulePending(delayMs = 500): void {
    if (!this.visible || !this.hasPending) {
      return;
    }
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
    }
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = undefined;
      void this.processPending();
    }, delayMs);
  }

  private async processPending(): Promise<void> {
    if (this.processing || !this.files) {
      return;
    }
    this.processing = true;
    let changed = false;
    try {
      while (this.hasPending && this.files) {
        if (this.pendingFolders.size > 0) {
          await this.expandFolders();
          continue;
        }
        const [key, uri] = this.pending.entries().next().value as [string, vscode.Uri];
        this.pending.delete(key);
        if (!this.inScope(uri)) {
          continue; // queued before the first scan knew the excludes
        }
        if (!this.files.has(key) && this.isFull()) {
          this.markTruncated();
          continue;
        }
        const generation = this.generation;
        this.reading = key;
        const state = await this.analyzeFile(uri);
        if (generation !== this.generation || !this.files) {
          break;
        }
        if (state && this.reading === key) {
          changed = this.store(key, state) || changed;
        } else if (this.files.delete(key)) {
          changed = true;
        }
        await yieldToEventLoop();
      }
    } finally {
      this.processing = false;
      this.reading = undefined;
      if (changed) {
        this.emitter.fire();
      }
      // After a refresh the rest of the queue belongs to the new scan.
      this.schedulePending();
    }
  }

  /** Queues the PHP files of created folders (a moved folder is one event). */
  private async expandFolders(): Promise<void> {
    const folders = [...this.pendingFolders.values()];
    this.pendingFolders.clear();
    for (const folder of folders) {
      const generation = this.generation;
      const found = await this.findIn(folder).catch(() => []); // gone again
      if (generation !== this.generation) {
        return;
      }
      for (const uri of found) {
        this.pending.set(uri.toString(), uri);
      }
    }
  }

  private async findIn(folder: vscode.Uri): Promise<readonly vscode.Uri[]> {
    if (!this.mayContainScanTargets(folder) || !(await this.host.isDirectory(folder))) {
      return [];
    }
    const limit = (this.settings?.maxFiles ?? 0) + 1;
    return this.host.findFiles(PHP_FILE_GLOB, this.excludeGlob, limit, folder);
  }

  dispose(): void {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
    }
    this.generation++;
    this.pending.clear();
    this.pendingFolders.clear();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.emitter.dispose();
  }
}

export class FileItem extends vscode.TreeItem {
  constructor(
    public readonly group: FileGroup,
    uri: vscode.Uri,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(group.label, collapsibleState);
    const count = group.queries.length;
    this.id = `file:${group.key}`;
    this.resourceUri = uri;
    this.iconPath = vscode.ThemeIcon.File;
    this.description = group.folder ? `${count} · ${group.folder}` : `${count}`;
    this.tooltip = `${group.relativePath}\n${count} SQL ${count === 1 ? "query" : "queries"}`;
    this.contextValue = "sqlFile";
  }
}

export class QueryItem extends vscode.TreeItem {
  constructor(
    public readonly scanned: ScannedQuery,
    public readonly file: vscode.Uri
  ) {
    super(sqlLabel(scanned.query.sql), vscode.TreeItemCollapsibleState.None);
    const { query, range } = scanned;
    const sqlType = summarizeSql(query.sql).type || "SQL";
    const line = range.startLine + 1;

    this.id = `query:${file.toString()}:${range.startLine}:${range.startCharacter}`;
    this.description = `${sqlType} · line ${line}`;
    this.tooltip = [
      `${sqlType} query - ${query.framework}`, `Line: ${line}`, `Injection risk: ${injectionRisk(query)}`, "", dedentSql(query.sql),
    ].join("\n");
    this.contextValue = "queryItem";
    this.iconPath = QueryItem.iconFor(sqlType);

    // Open the file with the SQL argument selected.
    this.command = {
      command: "vscode.open",
      title: "Open",
      arguments: [file, { selection: toVsRange(range) }],
    };
  }

  private static iconFor(sqlType: string): vscode.ThemeIcon {
    switch (sqlType) {
      case "SELECT":
        return new vscode.ThemeIcon("search");
      case "INSERT":
        return new vscode.ThemeIcon("add");
      case "UPDATE":
        return new vscode.ThemeIcon("edit");
      case "DELETE":
        return new vscode.ThemeIcon("trash");
      default:
        return new vscode.ThemeIcon("database");
    }
  }
}
