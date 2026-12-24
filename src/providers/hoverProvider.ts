import * as vscode from "vscode";
import { SQLCall } from "../analysis/phpAst";
import { AnalysisCache } from "../analysis/analysisCache";
import { listNames, summarizeSql } from "../analysis/sqlSummary";
import { commandLinkTarget } from "../utils/commandLink";
import { createSettingsSource } from "../utils/config";
import { plainMarkdown } from "../utils/markdown";
import { selectCodeLensActions, SqlensSettingsSource } from "../utils/settings";
import { locateDocumentQueries, queryPosition } from "./queryRanges";
import { injectionRisk } from "./queryStatus";
import { pickQueryAtPosition } from "./sqlLocation";

/** What the ezSQL methods that run SQL return. */
const EZSQL_METHODS: Record<string, { summary: string; example: string }> = {
  get_results: {
    summary: "returns all rows as an array of objects.",
    example: '$db->get_results("SELECT id, name FROM users")',
  },
  get_row: {
    summary: "returns one row as an object, or null.",
    example: '$db->get_row("SELECT id, name FROM users WHERE id = 1")',
  },
  get_var: {
    summary: "returns the first column of the first row, or null.",
    example: '$db->get_var("SELECT COUNT(*) FROM users")',
  },
  get_col: {
    summary: "returns one column as an array.",
    example: '$db->get_col("SELECT name FROM users")',
  },
  query: {
    summary: "runs any statement and returns the number of rows, or false when it fails.",
    example: '$db->query("DELETE FROM sessions WHERE expired = 1")',
  },
};

export class HoverProvider implements vscode.HoverProvider {
  private static readonly links = {
    preview: ["Preview Query", "sqlens.previewQuery"],
    explain: ["Explain Plan", "sqlens.explainQuery"],
  } as const;

  /** Commands the hover's action links may run (see isTrusted below). */
  static readonly hoverCommands = Object.values(HoverProvider.links).map(([, command]) => command);

  constructor(
    private cache: AnalysisCache,
    private readonly settings: Pick<SqlensSettingsSource, "isEnabled"> = createSettingsSource()
  ) {}

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    _token: vscode.CancellationToken
  ): Promise<vscode.Hover | undefined> {
    if (!this.settings.isEnabled()) {
      return undefined;
    }

    // The query under the cursor: inside its SQL argument, or the nearest call
    // starting at/before the cursor on that line (two queries on one line).
    const located = pickQueryAtPosition(
      locateDocumentQueries(this.cache, document),
      position.line,
      position.character
    );
    if (!located) {
      return undefined;
    }

    const hover = this.createHoverInfo(located.query, document);
    return new vscode.Hover(hover);
  }

  private createHoverInfo(sqlQuery: SQLCall, document: vscode.TextDocument): vscode.MarkdownString {
    const markdown = new vscode.MarkdownString();
    // Only our own action links may run. Everything derived from the PHP/SQL
    // source goes through plainMarkdown(), so it cannot inject links.
    markdown.isTrusted = { enabledCommands: HoverProvider.hoverCommands };

    markdown.appendMarkdown(`### SQL Query Analysis\n\n`);
    const { type, tables, columns } = summarizeSql(sqlQuery.sql);
    if (type) {
      this.appendField(markdown, "Type", type);
    }
    this.appendField(markdown, "Framework", sqlQuery.framework);
    if (tables.length > 0) {
      this.appendField(markdown, "Tables", listNames(tables));
    }
    if (columns.length > 0) {
      this.appendField(markdown, "Columns", listNames(columns));
    }
    this.appendField(markdown, "Injection risk", `${sqlQuery.isSafe ? "" : "⚠️ "}${injectionRisk(sqlQuery)}`);
    this.appendField(markdown, "Parameter binding", sqlQuery.hasBinding ? "Yes" : "No");

    // Anti-patterns grouped by category
    const uri = document.uri.toString();
    const code = document.getText();
    const { shown: antiPatterns, ignored } = this.cache.getFindings(uri, document.version, code, sqlQuery);
    if (antiPatterns.length > 0) {
      markdown.appendMarkdown(`### Issues Found\n\n`);

      const categoryLabels: Record<string, string> = {
        security: "Security",
        safety: "Data Safety",
        performance: "Performance",
        correctness: "Correctness",
        "best-practice": "Best Practice",
      };

      const grouped: Record<string, typeof antiPatterns> = {};
      for (const p of antiPatterns) {
        const cat = p.category || "other";
        if (!grouped[cat]) { grouped[cat] = []; }
        grouped[cat].push(p);
      }

      for (const [cat, patterns] of Object.entries(grouped)) {
        const label = categoryLabels[cat] || cat;
        markdown.appendMarkdown(`**${label}:**\n\n`);
        for (const pattern of patterns) {
          const severityIcon = this.getSeverityIcon(pattern.severity);
          // The name is what ignore comments and sqlens.disabledRules take.
          markdown.appendMarkdown(`${severityIcon} ${plainMarkdown(pattern.message)} \`${pattern.type}\`\n\n`);
          if (pattern.suggestion) {
            markdown.appendMarkdown(`  *${plainMarkdown(pattern.suggestion)}*\n\n`);
          }
        }
      }
    }

    if (ignored.length > 0) {
      this.appendField(markdown, "Ignored by a comment", [...new Set(ignored.map((p) => p.type))].join(", "));
    }

    if (sqlQuery.framework === "ezsql") {
      markdown.appendMarkdown(this.ezSqlHelp(sqlQuery.method));
    }

    const links = selectCodeLensActions({ enabled: true, actions: ["preview", "explain"] }, type).map((action) => {
      const [title, command] = HoverProvider.links[action as "preview" | "explain"];
      return `[${title}](${commandLinkTarget(command, [sqlQuery.sql, uri, queryPosition(sqlQuery)])})`;
    });
    if (links.length > 0) {
      markdown.appendMarkdown(`---\n\n${links.join(" | ")}`);
    }

    return markdown;
  }

  private appendField(markdown: vscode.MarkdownString, label: string, value: string): void {
    markdown.appendMarkdown(`**${label}:** ${plainMarkdown(value)}\n\n`);
  }

  private ezSqlHelp(method: string): string {
    const { summary, example } = EZSQL_METHODS[method.toLowerCase()] ?? {};
    return `### ezSQL\n\n`
      + (summary ? `\`${method}()\` ${summary}\n\n\`${example}\`\n\n` : "")
      + "- Put every value from outside through `$db->escape()` and between quotes, or cast it to a number.\n"
      + "- `$db->last_error` holds the error of the last query; `$db->show_errors()` prints it while you develop.\n"
      + "- The query cache stores rows by the text of the query, so it also stores the result of `NOW()` and `RAND()`.\n\n";
  }

  private getSeverityIcon(severity: string): string {
    switch (severity) {
      case "error":
        return "🚨";
      case "warning":
        return "⚠️";
      case "info":
        return "ℹ️";
      default:
        return "📝";
    }
  }
}
