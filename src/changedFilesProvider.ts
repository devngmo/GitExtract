import * as vscode from 'vscode';
import * as path from 'path';
import type { ChangedFile, FileStatus } from './git';

export interface ChangedFilesSnapshot {
  /** Human-readable label shown as the view description. */
  title: string;
  /** The commit whose tree defines "latest content" for the export. */
  contentRev: string;
  /** All hashes in the selection (for refresh/recompute). */
  sourceHashes: string[];
  /** Files that will be written on export (status !== 'D' at contentRev). */
  files: ChangedFile[];
  /** Files that were touched but are deleted as of `contentRev`; dimmed in the tree. */
  deleted: ChangedFile[];
}

// ---------- Tree items ----------

export class FileNode extends vscode.TreeItem {
  readonly kind = 'file';
  constructor(public readonly file: ChangedFile) {
    super(path.basename(file.relPath), vscode.TreeItemCollapsibleState.None);
    this.id = `file:${file.relPath}:${file.status}`;
    this.contextValue = 'changedFile';
    this.resourceUri = vscode.Uri.file(file.relPath);
    this.description = statusLabel(file.status);
    this.tooltip = new vscode.MarkdownString(
      [
        `**${file.relPath}**`,
        '',
        `- Status: \`${file.status}\``,
        file.oldPath ? `- Previous path: \`${file.oldPath}\`` : ''
      ]
        .filter(Boolean)
        .join('\n')
    );
    this.iconPath = statusIcon(file.status);
    if (file.status !== 'D') {
      this.command = {
        command: 'copyChangedFiles.revealFile',
        title: 'Open File',
        arguments: [this]
      };
    }
  }
}

export class FolderNode extends vscode.TreeItem {
  readonly kind = 'folder';
  constructor(
    public readonly name: string,
    public readonly folderPath: string,
    public readonly children: (FolderNode | FileNode)[],
    public readonly presentCount: number,
    public readonly deletedCount: number
  ) {
    super(name, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `folder:${folderPath}`;
    this.contextValue = 'changedFolder';
    this.iconPath = vscode.ThemeIcon.Folder;
    const total = presentCount + deletedCount;
    this.description = total > 1 ? `${total} files` : '';
    this.tooltip = `${folderPath || '(root)'} — ${presentCount} present, ${deletedCount} deleted`;
  }

  collectPresentPaths(): string[] {
    const out: string[] = [];
    const walk = (n: FolderNode | FileNode) => {
      if (n instanceof FileNode) {
        if (n.file.status !== 'D') {
          out.push(n.file.relPath);
        }
      } else {
        n.children.forEach(walk);
      }
    };
    this.children.forEach(walk);
    return out;
  }
}

function statusLabel(s: FileStatus): string {
  switch (s) {
    case 'A': return 'Added';
    case 'M': return 'Modified';
    case 'D': return 'Deleted';
    case 'T': return 'Type changed';
    case 'R': return 'Renamed';
    case 'C': return 'Copied';
    default:  return 'Changed';
  }
}

function statusIcon(s: FileStatus): vscode.ThemeIcon {
  switch (s) {
    case 'A': return new vscode.ThemeIcon('diff-added', new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
    case 'M': return new vscode.ThemeIcon('diff-modified', new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
    case 'D': return new vscode.ThemeIcon('diff-removed', new vscode.ThemeColor('gitDecoration.deletedResourceForeground'));
    case 'R': return new vscode.ThemeIcon('diff-renamed', new vscode.ThemeColor('gitDecoration.renamedResourceForeground'));
    case 'C': return new vscode.ThemeIcon('diff-added');
    case 'T': return new vscode.ThemeIcon('diff-modified');
    default:  return new vscode.ThemeIcon('file');
  }
}

// ---------- Provider ----------

interface FolderBucket {
  files: FileNode[];
  folders: Map<string, FolderBucket>;
}

export class ChangedFilesProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private snapshot: ChangedFilesSnapshot | undefined;
  private rootNodes: (FolderNode | FileNode)[] = [];

  setSnapshot(snapshot: ChangedFilesSnapshot | undefined): void {
    this.snapshot = snapshot;
    this.rootNodes = snapshot ? buildTree(snapshot.files, snapshot.deleted) : [];
    this._onDidChangeTreeData.fire();
  }

  getSnapshot(): ChangedFilesSnapshot | undefined {
    return this.snapshot;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (!this.snapshot) {
      return [];
    }
    if (!element) {
      return this.rootNodes;
    }
    if (element instanceof FolderNode) {
      return element.children;
    }
    return [];
  }
}

// ---------- Tree building ----------

function splitPath(p: string): string[] {
  return p.split('/').filter(Boolean);
}

function ensureBucket(root: FolderBucket, parts: string[]): FolderBucket {
  let cur = root;
  for (const part of parts) {
    let next = cur.folders.get(part);
    if (!next) {
      next = { files: [], folders: new Map() };
      cur.folders.set(part, next);
    }
    cur = next;
  }
  return cur;
}

function buildTree(files: ChangedFile[], deleted: ChangedFile[]): (FolderNode | FileNode)[] {
  const root: FolderBucket = { files: [], folders: new Map() };

  const add = (f: ChangedFile) => {
    const parts = splitPath(f.relPath);
    const dirParts = parts.slice(0, -1);
    const bucket = ensureBucket(root, dirParts);
    bucket.files.push(new FileNode(f));
  };
  files.forEach(add);
  deleted.forEach(add);

  const toNodes = (bucket: FolderBucket, currentPath: string): (FolderNode | FileNode)[] => {
    const out: (FolderNode | FileNode)[] = [];

    const folderNames = Array.from(bucket.folders.keys()).sort((a, b) => a.localeCompare(b));
    for (const name of folderNames) {
      const sub = bucket.folders.get(name)!;
      const folderPath = currentPath ? `${currentPath}/${name}` : name;
      const children = toNodes(sub, folderPath);
      let present = 0;
      let del = 0;
      const count = (ns: (FolderNode | FileNode)[]) => {
        for (const n of ns) {
          if (n instanceof FileNode) {
            if (n.file.status === 'D') {
              del++;
            } else {
              present++;
            }
          } else {
            count(n.children);
          }
        }
      };
      count(children);
      out.push(new FolderNode(name, folderPath, children, present, del));
    }

    const sortedFiles = bucket.files
      .slice()
      .sort((a, b) => a.file.relPath.localeCompare(b.file.relPath));
    out.push(...sortedFiles);
    return out;
  };

  return toNodes(root, '');
}