import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { AntiPatternDetector } from "../analysis/antiPatterns";
import { RULE_CATALOG } from "../analysis/rules/ruleTypes";
import { CONFIGURABLE_FRAMEWORKS, SQLDetector } from "../analysis/sqlDetect";

// The README and its translations must describe the extension as it is.

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), "utf8");
const TRANSLATIONS = fs.readdirSync(path.join(ROOT, "docs/i18n")).filter((name) => name.endsWith(".md")).map((name) => `docs/i18n/${name}`);
const DOCUMENTS = ["README.md", ...TRANSLATIONS];
const manifest = JSON.parse(read("package.json"));

const INJECTION_RULES = ["SQL_INJECTION", "SPRINTF_TAINT", "WPDB_NO_PREPARE", "LARAVEL_RAW_NO_BINDING", "EZSQL_NO_ESCAPE"];

/** Rows of the rule tables: name and severity. */
function ruleRows(text: string): string[] {
  return [...text.matchAll(/^\| `([A-Z][A-Z_]+)` \| (\w+) \|/gm)].map(([, name, severity]) => `${name} ${severity}`);
}

function codeBlocks(text: string, language: string): string[] {
  return [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)].filter((m) => m[1] === language).map((m) => m[2]);
}

/** Code without its comments, which translations may change. */
function withoutComments(code: string): string {
  return code.replace(/^(\s*)\/\/.*$|\s+(?:\/\/|#) .*$|\/\*.*?\*\//gm, "$1").replace(/\n\s*\n+/g, "\n").trim();
}

/** The anchor GitHub gives a heading. */
function slug(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
}

/** What every section has, whatever the language: names in code, rows, list items, pictures and links. */
function sections(text: string): Array<Record<string, unknown>> {
  const prose = text.replace(/^```[\s\S]*?^```/gm, "").replace(/^<a id="[^"]+"><\/a>\n/gm, "");
  return prose.split(/^(?=#{2,} )/m).slice(1).map((section) => {
    const all = (pattern: RegExp): string[] => [...new Set([...section.matchAll(pattern)].map((m) => m[1] ?? m[0]))].sort();
    return {
      level: /^#+/.exec(section)?.[0],
      code: all(/`([^`\n]+)`/g).filter((code) => !code.startsWith("//") && !code.startsWith("/*")),
      rows: section.match(/^\|/gm)?.length ?? 0,
      items: section.match(/^(?:- |\d+\. )/gm)?.length ?? 0,
      paragraphs: section.split(/\n\s*\n/).filter((part) => /\S/.test(part)).length,
      pictures: all(/<img src="[^"]*?(\w[\w-]*\.png)"[^>]*width="\d+"/g),
      links: all(/\]\(([^)\s]+)\)/g).map((target) => target.replace(/^(?:\.\.\/)+/, "")),
      keys: all(/<kbd>\w+<\/kbd>/g),
    };
  });
}

suite("Documentation", () => {
  test("there are translations", () => {
    assert.ok(TRANSLATIONS.length >= 9, TRANSLATIONS.join(", "));
  });

  test("the README has every rule under its category, with its severity", () => {
    const titles = { security: "Security", safety: "Data safety", correctness: "Correctness", performance: "Performance", "best-practice": "Best practice" };
    const text = read("README.md");
    for (const [category, title] of Object.entries(titles)) {
      const section = text.split(`### ${title}\n`)[1].split(/^#+ /m)[0];
      const expected = RULE_CATALOG.filter((rule) => rule.category === category).map((rule) => `${rule.type} ${rule.defaultSeverity}`);
      assert.deepStrictEqual(ruleRows(section).sort(), expected.sort(), title);
    }
    assert.ok(text.includes(`**${RULE_CATALOG.length} rules**`), `the README should say that there are ${RULE_CATALOG.length} rules`);
  });

  for (const file of DOCUMENTS) {
    const text = read(file);

    test(`${file}: settings, commands and API ids`, () => {
      const commands: Array<{ command: string; title: string }> = manifest.contributes.commands;
      const hidden = new Set(manifest.contributes.menus.commandPalette
        .filter((entry: { when: string }) => entry.when === "false").map((entry: { command: string }) => entry.command));
      const missing = [
        ...Object.keys(manifest.contributes.configuration.properties).map((name) => `\`${name}\``),
        ...commands.filter(({ command }) => !hidden.has(command)).map(({ title }) => `\`SQLens: ${title}\``),
        ...CONFIGURABLE_FRAMEWORKS.map((id) => `| \`${id}\` |`),
      ].filter((name) => !text.includes(name));
      assert.deepStrictEqual(missing, []);
      const unknown = [...text.matchAll(/`(sqlens\.[\w.]+\w)`/g)].map((m) => m[1])
        .filter((name) => !(name in manifest.contributes.configuration.properties));
      assert.deepStrictEqual(unknown, [], "settings that do not exist");
    });

    test(`${file}: links lead somewhere`, () => {
      const prose = text.replace(/^```[\s\S]*?^```/gm, "");
      const anchors = new Set([
        ...[...prose.matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1])),
        ...[...prose.matchAll(/<a id="([^"]+)">/g)].map((m) => m[1]),
      ]);
      const repository = "https://github.com/aliyilmazco/sqlens/blob/main/";
      for (const [, markdown, html] of prose.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)) {
        const target = markdown ?? html;
        if (target.startsWith("#")) {
          assert.ok(anchors.has(target.slice(1)), `${target} is no heading`);
        } else if (target.startsWith(repository)) {
          assert.ok(fs.existsSync(path.join(ROOT, target.slice(repository.length))), target);
        } else if (!/^https:/.test(target)) {
          assert.ok(fs.existsSync(path.join(ROOT, path.dirname(file), target)), target);
        }
      }
    });
  }

  for (const file of TRANSLATIONS) {
    test(`${file}: the same sections as the README`, () => {
      const [original, translation] = [read("README.md"), read(file)];
      const headings = [...original.replace(/^```[\s\S]*?^```/gm, "").matchAll(/^#{2,} (.+)$/gm)].map((m) => slug(m[1]));
      assert.deepStrictEqual([...translation.matchAll(/^<a id="([^"]+)"><\/a>\n#{2,} /gm)].map((m) => m[1]), headings);
      sections(original).forEach((section, index) => {
        assert.deepStrictEqual(sections(translation)[index], section, headings[index]);
      });
      assert.ok(translation.split('<a href="../../README.md">').length > 2, "a link in the language bar and one in the note");
    });

    test(`${file}: the same rules and code as the README`, () => {
      const [original, translation] = [read("README.md"), read(file)];
      assert.deepStrictEqual(ruleRows(translation), ruleRows(original));
      for (const language of ["php", "jsonc", "bash"]) {
        assert.deepStrictEqual(codeBlocks(translation, language).map(withoutComments), codeBlocks(original, language).map(withoutComments));
      }
      const marks = (text: string): string[] => text.match(/✅|❌ [A-Z_]+|sqlens-ignore-[\w-]+(?: [A-Z][A-Z_, ]+)?/g) ?? [];
      assert.deepStrictEqual(
        codeBlocks(translation, "php").map(marks), codeBlocks(original, "php").map(marks), "marks and ignore comments"
      );
    });
  }

  codeBlocks(read("README.md"), "php").filter((code) => /✅|❌/.test(code)).forEach((code, index) => {
    test(`README example ${index + 1} is reported as it says`, () => {
      const lines = code.split("\n");
      const { queries } = new SQLDetector().detectSQLInDocument(`<?php\n${code}`);
      const rules = new AntiPatternDetector();
      const marks = lines.flatMap((line, at) => /^\/\/ (?:✅|❌)/.test(line) ? [at] : []);
      const seen = new Set<number>();
      for (const query of queries) {
        const first = (query.statementLine ?? query.line) - 2;
        const mark = Math.max(...marks.filter((at) => at <= first));
        seen.add(mark);
        const expected = /^\/\/ ❌ ([A-Z_]+)/.exec(lines[mark])?.[1];
        const found = rules.detectAntiPatterns(query).map(({ type }) => type as string);
        if (expected) {
          assert.ok(found.includes(expected), `${lines[mark]}: found ${found.join(", ") || "nothing"}`);
        } else {
          assert.deepStrictEqual(found.filter((type) => INJECTION_RULES.includes(type)), [], lines[mark]);
        }
      }
      assert.deepStrictEqual([...seen].sort((a, b) => a - b), marks, "every mark is about a query");
    });
  });
});
