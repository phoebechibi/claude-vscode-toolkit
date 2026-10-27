import * as vscode from "vscode";

/**
 * Shows Claude's answers as read-only Markdown beside the editor. One document
 * per key ("explain", "review"), so repeated runs replace the previous answer
 * instead of piling up untitled tabs.
 */
export class ResultDocuments implements vscode.TextDocumentContentProvider, vscode.Disposable {
  static readonly scheme = "claude-result";

  private readonly contents = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  private readonly registration: vscode.Disposable;

  constructor() {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(
      ResultDocuments.scheme,
      this,
    );
  }

  readonly onDidChange = this.changed.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.path) ?? "";
  }

  async show(key: string, markdown: string): Promise<void> {
    const uri = vscode.Uri.parse(`${ResultDocuments.scheme}:/${key}.md`);
    this.contents.set(uri.path, markdown);
    this.changed.fire(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: true,
      preserveFocus: false,
    });
  }

  dispose(): void {
    this.registration.dispose();
    this.changed.dispose();
  }
}
