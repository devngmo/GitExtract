import * as vscode from 'vscode';
import { CommitInfo, getRepoRoot, listRecentCommits } from './git';

export class CommitItem extends vscode.TreeItem {
  constructor(
    public readonly info: CommitInfo,
    public readonly isRangeAnchor: boolean
  ) {
    super(info.subject, vscode.TreeItemCollapsibleState.None);
    this.id = info.hash;
    this.contextValue = 'commit';
    this.description = `${info.shortHash} · ${info.author}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${info.subject}**`,
        '',
        `- Hash: \`${info.hash}\``,
        `- Author: ${info.author}`,
        `- Date: ${info.date}`
      ].join('\n')
    );
    this.iconPath = new vscode.ThemeIcon(
      isRangeAnchor ? 'pinned' : 'git-commit'
    );
  }
}

export class CommitsProvider implements vscode.TreeDataProvider<CommitItem> {
  private _onDidChangeTreeData =
    new vscode.EventEmitter<CommitItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private commits: CommitInfo[] = [];
  private error: string | undefined;
  private anchorHash: string | undefined;

  constructor() {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  setAnchor(hash: string | undefined): void {
    this.anchorHash = hash;
    this.refresh();
  }

  getAnchor(): string | undefined {
    return this.anchorHash;
  }

  async getTreeItem(element: CommitItem): Promise<vscode.TreeItem> {
    return element;
  }

  async getChildren(element?: CommitItem): Promise<CommitItem[]> {
    if (element) {
      return [];
    }

    try {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        this.error = 'Open a folder / workspace first.';
        this.commits = [];
        return [];
      }
      const repoRoot = await getRepoRoot(folder.uri.fsPath);
      this.commits = await listRecentCommits(repoRoot, 100);
      this.error = undefined;
    } catch (e: any) {
      this.error = `Failed to read commits: ${e?.message ?? e}`;
      this.commits = [];
    }

    return this.commits.map(
      (c) => new CommitItem(c, c.hash === this.anchorHash)
    );
  }

  getError(): string | undefined {
    return this.error;
  }
}