import * as assert from "assert";
import * as vscode from "vscode";
import { SQLDetector } from "../analysis/sqlDetect";
import { FileItem, QueriesTreeHost, QueriesTreeProvider, QueryItem } from "../providers/treeViewProvider";
import {
  buildExcludeGlob,
  createExcludeMatcher,
  DEFAULT_SCAN_EXCLUDE,
  enabledExcludeKeys,
  expandBraces,
  groupQueriesByFile,
  isPhpLikePath,
  mayBeFolder,
  normalizeScanSettings,
  PHP_FILE_GLOB,
  selectScanTargets,
  splitRelativePath,
  WorkspaceScanSettings,
} from "../providers/workspaceScan";
import { createDefaultSafetySignals } from "../analysis/phpAst";

suite("Workspace scan helpers", () => {
  test("default excludes skip vendor, node_modules, storage and cache at any depth", () => {
    const excluded = createExcludeMatcher(DEFAULT_SCAN_EXCLUDE);
    assert.ok(excluded("vendor/laravel/framework/src/DB.php"));
    assert.ok(excluded("packages/a/vendor/x.php"));
    assert.ok(excluded("node_modules/pkg/index.php"));
    assert.ok(excluded("storage/framework/views/abc.php"));
    assert.ok(excluded("bootstrap/cache/services.php"));
    assert.ok(!excluded("app/Models/User.php"));
    assert.ok(!excluded("src/vendors.php"), "a file named like the folder is not excluded");
  });

  test("folder patterns (files.exclude style) and braces", () => {
    const excluded = createExcludeMatcher(["**/.git", "build/{tmp,out}/**", "legacy/*.inc"]);
    assert.ok(excluded(".git/hooks/x.php"));
    assert.ok(excluded("build/tmp/a.php"));
    assert.ok(excluded("build/out/b/c.php"));
    assert.ok(!excluded("build/src/a.php"));
    assert.ok(excluded("legacy/db.inc"));
    assert.ok(!excluded("legacy/sub/db.inc"));
  });

  test("wildcards inside names", () => {
    const excluded = createExcludeMatcher(["log[0-9]", "cache[!a-z]/?.php", "**/*.gen.php", "a/**/z", "x*y*"]);
    for (const path of ["log7/a.php", "cache1/b.php", "c.gen.php", "d/e.gen.php", "a/z", "a/b/c/z/d.php", "xy/a.php", "x1y2.php"]) {
      assert.ok(excluded(path), path);
    }
    for (const path of ["logs/a.php", "cacheb/b.php", "cache1/bb.php", "gen.php", "b/a/z/d.php", "x.php"]) {
      assert.ok(!excluded(path), path);
    }
  });

  test("no exclude pattern fails or blocks the editor", () => {
    const excluded = createExcludeMatcher(["**/[z-a]/**", "[", "**/*a*a*a*a*a*a*a*b/**", "**/**/**/**/**/**/b/c", "{a,b", ""]);
    const path = `${"a".repeat(100)}/`.repeat(5) + "a.php";
    const started = Date.now();
    for (let i = 0; i < 1000; i++) {
      assert.ok(!excluded(path));
    }
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  });

  test("braces are expanded up to a limit, however many combinations there are", () => {
    const started = Date.now();
    for (const pattern of ["{a,b}".repeat(200), `${"{a,".repeat(300)}b${"}".repeat(300)}`, "{".repeat(900), "{a,b}".repeat(100_000)]) {
      assert.ok(expandBraces(pattern.slice(0, 1000)).length <= 64);
      createExcludeMatcher([pattern])("a.php");
      buildExcludeGlob([pattern]);
    }
    assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
    assert.strictEqual(expandBraces("{a,b,c}{d,e}", 4).length, 4);
    assert.ok(createExcludeMatcher(["x".repeat(2000), "app/**"])("app/a.php"), "the other patterns still apply");
  });

  test("Windows paths are normalized", () => {
    const excluded = createExcludeMatcher(DEFAULT_SCAN_EXCLUDE);
    assert.ok(excluded("vendor\\acme\\Db.php"));
    assert.deepStrictEqual(splitRelativePath("app\\Http\\Controller.php"), { label: "Controller.php", folder: "app/Http" });
    assert.deepStrictEqual(splitRelativePath("index.php"), { label: "index.php", folder: "" });
  });

  test("PHP-like files: .php, .PHP, .phtml, .inc", () => {
    for (const path of ["a.php", "b.PHP", "views/c.phtml", "lib/d.inc", "E.Php"]) {
      assert.ok(isPhpLikePath(path), path);
    }
    for (const path of ["a.js", "php", "a.php.bak", "a.html"]) {
      assert.ok(!isPhpLikePath(path), path);
    }
    assert.match(PHP_FILE_GLOB, /php,PHP/);
    assert.match(PHP_FILE_GLOB, /phtml/);
    assert.match(PHP_FILE_GLOB, /inc/);
  });

  test("paths that can be folders", () => {
    for (const path of ["/ws/app", "/ws/example.com", "/ws/v1.2", "/ws/.config"]) {
      assert.ok(mayBeFolder(path), path);
    }
    for (const path of ["/ws/a.php", "/ws/app.js", "/ws/app.min.css", "/ws/package-lock.json", "/ws/logo.SVG"]) {
      assert.ok(!mayBeFolder(path), path);
    }
  });

  test("findFiles exclude glob and brace expansion", () => {
    assert.deepStrictEqual(expandBraces("a/{b,c}/{d,e}"), ["a/b/d", "a/b/e", "a/c/d", "a/c/e"]);
    assert.strictEqual(buildExcludeGlob(["**/vendor/**"]), "**/vendor/**");
    assert.strictEqual(buildExcludeGlob(["**/vendor/**", "x/{a,b}"]), "{**/vendor/**,x/a,x/b}");
    assert.strictEqual(buildExcludeGlob([]), undefined);
  });

  test("settings normalization clamps maxFiles and keeps defaults", () => {
    assert.deepStrictEqual(normalizeScanSettings(undefined, undefined), { exclude: [...DEFAULT_SCAN_EXCLUDE], maxFiles: 2000 });
    assert.deepStrictEqual(normalizeScanSettings(["a/**", 3, ""], 0), { exclude: ["a/**"], maxFiles: 1 });
    assert.strictEqual(normalizeScanSettings([], 1e9).maxFiles, 20000);
    assert.deepStrictEqual(enabledExcludeKeys({ "**/.git": true, "**/tmp": false, "**/x": { when: "$(basename).ts" } }), ["**/.git"]);
  });

  test("scan targets: filtered, sorted and limited", () => {
    const settings: WorkspaceScanSettings = { exclude: [...DEFAULT_SCAN_EXCLUDE], maxFiles: 2 };
    const result = selectScanTargets(
      ["z.php", "vendor/a.php", "README.md", "b.phtml", "a.inc"],
      (p) => p,
      settings
    );
    assert.deepStrictEqual(result, { files: ["a.inc", "b.phtml"], truncated: true });
  });

  test("grouping by file: sorted, empty SQL dropped, queries ordered by line", () => {
    const q = (sql: string, line: number) => ({
      query: {
        sql, line: line + 1, column: 0, framework: "pdo", method: "query", hasBinding: false, isSafe: true,
        variables: [], enclosingLoop: false, loopType: null, surroundingCode: "", usesSprintfInterpolation: false,
        safetySignals: createDefaultSafetySignals(),
      },
      range: { startLine: line, startCharacter: 0, endLine: line, endCharacter: 5 },
    });
    const groups = groupQueriesByFile([
      { key: "k2", relativePath: "src/b.php", queries: [q("SELECT 2", 9), q("SELECT 1", 3)] },
      { key: "k1", relativePath: "a.php", queries: [q("SELECT 3", 1)] },
      { key: "k3", relativePath: "c.php", queries: [q("", 1)] },
    ]);
    assert.deepStrictEqual(groups.map((g) => [g.relativePath, g.label, g.folder]), [["a.php", "a.php", ""], ["src/b.php", "b.php", "src"]]);
    assert.deepStrictEqual(groups[1].queries.map((x) => x.query.sql), ["SELECT 1", "SELECT 2"]);
  });
});

/** In-memory workspace for the provider. */
class FakeHost implements QueriesTreeHost {
  readonly files = new Map<string, string>();
  enabled = true;
  settings: WorkspaceScanSettings = { exclude: [...DEFAULT_SCAN_EXCLUDE], maxFiles: 100 };
  reads = 0;
  findCalls = 0;
  private readonly detector = new SQLDetector();

  uri(path: string): vscode.Uri {
    return vscode.Uri.file(`/ws/${path}`);
  }
  isEnabled(): boolean {
    return this.enabled;
  }
  scanSettings(): WorkspaceScanSettings {
    return this.settings;
  }
  filesExclude(): string[] {
    return [];
  }
  findFiles(
    _include: string,
    _exclude: string | undefined,
    maxResults: number,
    folder?: vscode.Uri
  ): Thenable<vscode.Uri[]> {
    this.findCalls++;
    // Like a glob search that ignores excludes: the provider must filter.
    const uris = [...this.files.keys()].map((p) => this.uri(p));
    const below = folder ? uris.filter((uri) => uri.path.startsWith(folder.path + "/")) : uris;
    return Promise.resolve(below.slice(0, maxResults));
  }
  isDirectory(uri: vscode.Uri): Thenable<boolean> {
    return Promise.resolve([...this.files.keys()].some((p) => this.uri(p).path.startsWith(uri.path + "/")));
  }
  /** Moves a folder on disk, without telling the provider. */
  move(from: string, to: string): void {
    for (const [path, text] of [...this.files]) {
      if (path.startsWith(from + "/")) {
        this.files.delete(path);
        this.files.set(to + path.slice(from.length), text);
      }
    }
  }
  readFile(uri: vscode.Uri): Thenable<Uint8Array> {
    this.reads++;
    const text = this.files.get(this.relativePath(uri) ?? "");
    return text === undefined ? Promise.reject(new Error("ENOENT")) : Promise.resolve(Buffer.from(text, "utf8"));
  }
  relativePath(uri: vscode.Uri): string | undefined {
    return uri.path.startsWith("/ws/") ? uri.path.slice(4) : undefined;
  }
  openDocument(): vscode.TextDocument | undefined {
    return undefined;
  }
  analyze(text: string): ReturnType<SQLDetector["detectSQLInDocument"]>["queries"] {
    return this.detector.detectSQLInDocument(text).queries;
  }
  withProgress<T>(task: () => Promise<T>): Thenable<T> {
    return task();
  }
}

const php = (sql: string) => `<?php\n$pdo->query("${sql}");\n`;

async function labels(provider: QueriesTreeProvider): Promise<string[][]> {
  const roots = await provider.getChildren();
  const result: string[][] = [];
  for (const root of roots) {
    if (root instanceof FileItem) {
      const children = (await provider.getChildren(root)) as QueryItem[];
      result.push([String(root.label), ...children.map((c) => String(c.label))]);
    } else {
      result.push([String(root.label)]);
    }
  }
  return result;
}

suite("Queries tree provider", () => {
  test("lazy scan: nothing is read until the view asks for children", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    assert.strictEqual(host.findCalls, 0);
    assert.strictEqual(provider.isScanned, false);
    await provider.getChildren();
    assert.strictEqual(host.findCalls, 1);
    await provider.getChildren();
    assert.strictEqual(host.findCalls, 1, "second request is served from the cache");
    provider.dispose();
  });

  test("groups queries by file, skips vendor and non-PHP files, selects the SQL range", async () => {
    const host = new FakeHost();
    host.files.set("app/User.php", php("SELECT id FROM users") + `$pdo->query("DELETE FROM sessions WHERE id = 1");\n`);
    host.files.set("vendor/lib/Db.php", php("SELECT * FROM vendor_table"));
    host.files.set("views/list.phtml", php("SELECT name FROM items"));
    host.files.set("notes.txt", php("SELECT nope FROM txt"));
    const provider = new QueriesTreeProvider(host);

    assert.deepStrictEqual(await labels(provider), [
      ["User.php", "SELECT id FROM users", "DELETE FROM sessions WHERE id = 1"],
      ["list.phtml", "SELECT name FROM items"],
    ]);
    assert.strictEqual(host.reads, 2, "vendor and .txt files are never read");

    const [userFile] = await provider.getChildren();
    const [first] = (await provider.getChildren(userFile)) as QueryItem[];
    const selection = (first.command!.arguments![1] as { selection: vscode.Range }).selection;
    assert.deepStrictEqual(
      [selection.start.line, selection.start.character, selection.end.line, selection.end.character],
      [1, 12, 1, 34],
      "selects the SQL literal"
    );
    assert.strictEqual((userFile as FileItem).description, "2 · app");
    provider.dispose();
  });

  test("maxFiles limits the scan and adds an info node", async () => {
    const host = new FakeHost();
    host.settings = { exclude: [], maxFiles: 1 };
    host.files.set("a.php", php("SELECT 1 FROM a"));
    host.files.set("b.php", php("SELECT 2 FROM b"));
    const provider = new QueriesTreeProvider(host);
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 1 FROM a"], ["Scan limited to 1 PHP files"]]);
    provider.dispose();
  });

  test("incremental updates: edited document, created and deleted files", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);
    await provider.getChildren();
    let changes = 0;
    provider.onDidChangeTreeData(() => changes++);

    // Live text of an open, edited document: no disk read, no rescan.
    const readsBefore = host.reads;
    const edited = php("SELECT 9 FROM a");
    provider.updateFromDocument({
      uri: host.uri("a.php"),
      getText: () => edited,
      isDirty: true,
      version: 2,
    } as unknown as vscode.TextDocument);
    assert.strictEqual(host.reads, readsBefore);
    assert.strictEqual(changes, 1);
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 9 FROM a"]]);

    // Same queries again: no refresh event.
    provider.updateFromDocument({ uri: host.uri("a.php"), getText: () => edited, isDirty: true } as unknown as vscode.TextDocument);
    assert.strictEqual(changes, 1);

    // A new file on disk; a vendor file is ignored.
    host.files.set("b.php", php("SELECT 2 FROM b"));
    host.files.set("vendor/x.php", php("SELECT 3 FROM x"));
    provider.onFileEvent(host.uri("b.php"), "create");
    provider.onFileEvent(host.uri("vendor/x.php"), "create");
    await provider.flushPending();
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 9 FROM a"], ["b.php", "SELECT 2 FROM b"]]);

    // Deleting a folder removes everything below it.
    host.files.delete("b.php");
    provider.onFileEvent(vscode.Uri.file("/ws"), "delete");
    assert.deepStrictEqual(await labels(provider), []);
    assert.strictEqual(host.findCalls, 1, "never rescanned");
    provider.dispose();
  });

  test("a moved folder is one event: its files leave the old place and appear at the new one", async () => {
    const host = new FakeHost();
    host.files.set("app/a.php", php("SELECT 1 FROM a"));
    host.files.set("app/sub/b.php", php("SELECT 2 FROM b"));
    host.files.set("app/readme.txt", "no PHP");
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);
    await provider.getChildren();

    host.move("app", "lib");
    provider.onFileEvent(host.uri("lib"), "create");
    provider.onFileEvent(host.uri("app"), "delete");
    await provider.flushPending();
    const groups = (await provider.getChildren()) as FileItem[];
    assert.deepStrictEqual(groups.map((g) => g.group.relativePath), ["lib/a.php", "lib/sub/b.php"]);
    provider.dispose();
  });

  test("created folders: excluded ones and plain files are not searched", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);
    await provider.getChildren();
    const searches = host.findCalls;

    host.files.set("vendor/acme/Db.php", php("SELECT 2 FROM b"));
    provider.onFileEvent(host.uri("vendor"), "create");
    provider.onFileEvent(host.uri("vendor/acme"), "create");
    provider.onFileEvent(host.uri("Makefile"), "create");
    await provider.flushPending();
    assert.strictEqual(host.findCalls, searches);
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 1 FROM a"]]);
    provider.dispose();
  });

  test("changes made while the first scan runs are not lost", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    host.files.set("gone/b.php", php("SELECT 2 FROM b"));
    host.files.set("late.php", php("SELECT 3 FROM late"));
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);

    // The search has listed the files; a.php and gone/b.php are read before the changes below.
    const readFile = host.readFile.bind(host);
    host.readFile = async (uri) => {
      const bytes = await readFile(uri);
      if (uri.path.endsWith("late.php")) {
        host.files.set("a.php", php("SELECT 10 FROM a"));
        provider.onFileEvent(host.uri("a.php"), "change");
        host.files.delete("gone/b.php");
        provider.onFileEvent(host.uri("gone"), "delete");
        host.files.set("new/c.php", php("SELECT 4 FROM c"));
        provider.onFileEvent(host.uri("new"), "create");
        host.files.set("vendor/x.php", php("SELECT 5 FROM x"));
        provider.onFileEvent(host.uri("vendor/x.php"), "create");
      }
      return bytes;
    };
    await provider.getChildren();
    await provider.flushPending();
    assert.deepStrictEqual(await labels(provider), [
      ["a.php", "SELECT 10 FROM a"],
      ["late.php", "SELECT 3 FROM late"],
      ["c.php", "SELECT 4 FROM c"],
    ]);
    provider.dispose();
  });

  test("changes queued for a new scan are not lost while an old file is still being read", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);
    await provider.getChildren();

    const readFile = host.readFile.bind(host);
    let finishRead: () => void = () => undefined;
    host.readFile = (uri) => new Promise((resolve) => (finishRead = () => resolve(readFile(uri))));
    provider.onFileEvent(host.uri("a.php"), "change");
    const slowUpdate = provider.flushPending();

    host.readFile = readFile;
    provider.refresh();
    await provider.getChildren();
    host.files.set("b.php", php("SELECT 2 FROM b"));
    provider.onFileEvent(host.uri("b.php"), "create");
    await provider.flushPending();
    finishRead();
    await slowUpdate;
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 1 FROM a"], ["b.php", "SELECT 2 FROM b"]]);
    provider.dispose();
  });

  test("a file or folder that is deleted while it is read again does not come back", async () => {
    for (const deleted of ["app/a.php", "app"]) {
      const host = new FakeHost();
      host.files.set("app/a.php", php("SELECT 1 FROM a"));
      host.files.set("b.php", php("SELECT 2 FROM b"));
      const provider = new QueriesTreeProvider(host);
      provider.setVisible(true);
      await provider.getChildren();

      const readFile = host.readFile.bind(host);
      host.readFile = async (uri) => {
        const bytes = await readFile(uri);
        if (uri.path.endsWith("a.php")) {
          host.files.delete("app/a.php");
          provider.onFileEvent(host.uri(deleted), "delete");
        }
        return bytes;
      };
      provider.onFileEvent(host.uri("app/a.php"), "change");
      provider.onFileEvent(host.uri("b.php"), "change");
      await provider.flushPending();
      assert.deepStrictEqual(await labels(provider), [["b.php", "SELECT 2 FROM b"]], deleted);
      provider.dispose();
    }
  });

  test("a folder that cannot be searched does not stop the other updates", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    provider.setVisible(true);
    await provider.getChildren();

    host.files.set("lib/b.php", php("SELECT 2 FROM b"));
    host.files.set("new/c.php", php("SELECT 3 FROM c"));
    const findFiles = host.findFiles.bind(host);
    host.findFiles = (include, exclude, limit, folder) =>
      folder?.path === "/ws/lib" ? Promise.reject(new Error("EACCES")) : findFiles(include, exclude, limit, folder);
    provider.onFileEvent(host.uri("lib"), "create");
    provider.onFileEvent(host.uri("new"), "create");
    await provider.flushPending();
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 1 FROM a"], ["c.php", "SELECT 3 FROM c"]]);
    provider.dispose();
  });

  test("a deleted file is found without searching the whole list", async () => {
    const host = new FakeHost();
    host.settings = { exclude: [], maxFiles: 2000 };
    for (let i = 0; i < 2000; i++) {
      host.files.set(`app/${i}.php`, "<?php\n");
    }
    const provider = new QueriesTreeProvider(host);
    await provider.getChildren();
    const deleted = Array.from({ length: 100_000 }, (_, i) => host.uri(`cache/${i}.php`));
    const started = Date.now();
    for (const uri of deleted) {
      provider.onFileEvent(uri, "delete");
    }
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
    provider.dispose();
  });

  test("events before the first scan are ignored; hidden view defers updates", async () => {
    const host = new FakeHost();
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    provider.onFileEvent(host.uri("a.php"), "change");
    assert.strictEqual(host.reads, 0);

    await provider.getChildren();
    const reads = host.reads;
    host.files.set("a.php", php("SELECT 5 FROM a"));
    provider.setVisible(false);
    provider.onFileEvent(host.uri("a.php"), "change");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.strictEqual(host.reads, reads, "not processed while hidden");
    provider.setVisible(true);
    await provider.flushPending();
    assert.deepStrictEqual(await labels(provider), [["a.php", "SELECT 5 FROM a"]]);
    provider.dispose();
  });

  test("disabled: no children and no scan", async () => {
    const host = new FakeHost();
    host.enabled = false;
    host.files.set("a.php", php("SELECT 1 FROM a"));
    const provider = new QueriesTreeProvider(host);
    assert.deepStrictEqual(await provider.getChildren(), []);
    assert.strictEqual(host.findCalls, 0);
    provider.dispose();
  });
});
