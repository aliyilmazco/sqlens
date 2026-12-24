import * as vscode from "vscode";
import { randomBytes } from "crypto";
import { dedentSql } from "../analysis/sqlSummary";

interface ExplainResult {
  query: string;
  plan: any[];
  warnings: string[];
  suggestions: string[];
}

export class ExplainWebviewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "sqlensExplainView";

  private _view?: vscode.WebviewView;
  /** Last result or error: sent again when the view (re)loads, so nothing is lost while it opens. */
  private _lastMessage?: object;
  private _outputChannel?: vscode.OutputChannel;

  constructor(private readonly _extensionContext: vscode.ExtensionContext) {}

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionContext.extensionUri],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    const messageListener = webviewView.webview.onDidReceiveMessage((message) => {
      if (message?.type === "ready" && this._lastMessage) {
        void webviewView.webview.postMessage(this._lastMessage);
      }
    });

    webviewView.onDidDispose(() => {
      messageListener.dispose();
      if (this._view === webviewView) {
        this._view = undefined;
      }
    });
  }

  public showExplainResult(explained: ExplainResult) {
    const result = { ...explained, query: dedentSql(explained.query) };
    if (!this.postToView({ type: "explainResult", result })) {
      this.showInOutputChannel(result);
    }
  }

  public showError(message: string) {
    this.postToView({ type: "error", message });
  }

  /** Returns false when the view has not been opened yet. */
  private postToView(message: object): boolean {
    this._lastMessage = message;
    if (!this._view) {
      return false;
    }
    this._view.show?.(true);
    void this._view.webview.postMessage(message);
    return true;
  }

  private getOutputChannel(): vscode.OutputChannel {
    if (!this._outputChannel) {
      this._outputChannel = vscode.window.createOutputChannel("SQLens - Explain");
      this._extensionContext.subscriptions.push(this._outputChannel);
    }
    return this._outputChannel;
  }

  private showInOutputChannel({ query, plan, warnings, suggestions }: ExplainResult) {
    const output = this.getOutputChannel();
    output.clear();
    output.appendLine("-- SQL Explain Plan --\n");
    output.appendLine(query);

    if (plan.length > 0) {
      output.appendLine("\n-- Execution Plan --");
      const keys = Object.keys(plan[0]);
      output.appendLine(keys.join("\t"));
      output.appendLine("-".repeat(keys.length * 15));
      for (const row of plan) {
        output.appendLine(keys.map((k) => String(row[k] ?? "")).join("\t"));
      }
    }

    if (warnings.length > 0) {
      output.appendLine("\n-- Warnings --");
      warnings.forEach((warning) => output.appendLine(`[WARN] ${warning}`));
    }

    if (suggestions.length > 0) {
      output.appendLine("\n-- Suggestions --");
      suggestions.forEach((suggestion) => output.appendLine(`-> ${suggestion}`));
    }

    output.show(true);
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    const nonce = randomBytes(16).toString("base64");
    return `<!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>SQL Explain Plan</title>
        <style>
            body {
                font-family: var(--vscode-font-family);
                font-size: var(--vscode-font-size);
                color: var(--vscode-foreground);
                background-color: var(--vscode-editor-background);
                padding: 10px;
                margin: 0;
            }
            
            .explain-container {
                margin-bottom: 20px;
            }
            
            .sql-query {
                background-color: var(--vscode-textCodeBlock-background);
                border: 1px solid var(--vscode-panel-border);
                border-radius: 4px;
                padding: 10px;
                font-family: var(--vscode-editor-font-family);
                font-size: var(--vscode-editor-font-size);
                margin-bottom: 15px;
                white-space: pre-wrap;
                overflow-x: auto;
            }
            
            .explain-table {
                width: 100%;
                border-collapse: collapse;
                margin-bottom: 15px;
            }
            
            .explain-table th,
            .explain-table td {
                border: 1px solid var(--vscode-panel-border);
                padding: 8px;
                text-align: left;
                font-size: 12px;
            }
            
            .explain-table th {
                background-color: var(--vscode-button-background);
                color: var(--vscode-button-foreground);
                font-weight: bold;
            }
            
            .warnings {
                background-color: var(--vscode-inputValidation-warningBackground);
                border: 1px solid var(--vscode-inputValidation-warningBorder);
                border-radius: 4px;
                padding: 10px;
                margin-bottom: 15px;
            }
            
            .suggestions {
                background-color: var(--vscode-inputValidation-infoBackground);
                border: 1px solid var(--vscode-inputValidation-infoBorder);
                border-radius: 4px;
                padding: 10px;
            }
            
            .empty-state {
                text-align: center;
                color: var(--vscode-descriptionForeground);
                padding: 40px 20px;
            }
            
            .section-title {
                font-weight: bold;
                margin-bottom: 10px;
                color: var(--vscode-foreground);
            }
            
            ul {
                margin: 5px 0;
                padding-left: 20px;
            }
        </style>
    </head>
    <body>
        <div id="content">
            <div class="empty-state">
                <p>📊 SQL Explain Plan Viewer</p>
                <p>Select a query and click "Explain" to see the execution plan.</p>
            </div>
        </div>

        <script nonce="${nonce}">
            const vscode = acquireVsCodeApi();

            function escapeHtml(str) {
                const div = document.createElement('div');
                div.appendChild(document.createTextNode(str));
                return div.innerHTML;
            }

            window.addEventListener('message', event => {
                const message = event.data;
                
                switch (message.type) {
                    case 'explainResult':
                        showExplainResult(message.result);
                        break;
                    case 'error':
                        showError(message.message);
                        break;
                }
            });
            
            function showExplainResult(result) {
                const warningsHtml = result.warnings.length > 0 ? \`
                    <div class="warnings">
                        <div class="section-title">⚠️ Warnings</div>
                        <ul>
                            \${result.warnings.map(w => \`<li>\${escapeHtml(w)}</li>\`).join('')}
                        </ul>
                    </div>
                \` : '';

                const suggestionsHtml = result.suggestions.length > 0 ? \`
                    <div class="suggestions">
                        <div class="section-title">💡 Suggestions</div>
                        <ul>
                            \${result.suggestions.map(s => \`<li>\${escapeHtml(s)}</li>\`).join('')}
                        </ul>
                    </div>
                \` : '';

                document.getElementById('content').innerHTML = \`
                    <div class="explain-container">
                        <div class="section-title">SQL Query</div>
                        <div class="sql-query">\${escapeHtml(result.query)}</div>

                        <div class="section-title">Execution Plan</div>
                        <table class="explain-table">
                            <thead>
                                <tr>
                                    <th>Select Type</th>
                                    <th>Table</th>
                                    <th>Type</th>
                                    <th>Key</th>
                                    <th>Rows</th>
                                    <th>Extra</th>
                                </tr>
                            </thead>
                            <tbody>
                                \${result.plan.map(row => \`
                                    <tr>
                                        <td>\${escapeHtml(row.select_type || '')}</td>
                                        <td>\${escapeHtml(row.table || '')}</td>
                                        <td>\${escapeHtml(row.type || '')}</td>
                                        <td>\${escapeHtml(row.key || 'NULL')}</td>
                                        <td>\${escapeHtml(String(row.rows ?? ''))}</td>
                                        <td>\${escapeHtml(row.Extra || '')}</td>
                                    </tr>
                                \`).join('')}
                            </tbody>
                        </table>

                        \${warningsHtml}
                        \${suggestionsHtml}
                    </div>
                \`;
            }
            
            function showError(message) {
                document.getElementById('content').innerHTML = \`
                    <div class="warnings">
                        <div class="section-title">❌ Error</div>
                        <p>\${escapeHtml(message)}</p>
                    </div>
                \`;
            }

            vscode.postMessage({ type: 'ready' });
        </script>
    </body>
    </html>`;
  }
}
