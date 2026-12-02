import * as vscode from 'vscode';
import { CommitItem, CommitsProvider } from './commitsProvider';
import { ChangedFilesProvider, FileNode, FolderNode } from './changedFilesProvider';
import { computeSnapshot } from './selection';
import {
  exportFilesByPath,
  exportSnapshot,
  promptRangeExport,
  requireRepoRoot
} from './copy';

export function activate(context: vscode.ExtensionContext) {
  const commitsProvider = new CommitsProvider();
  const filesProvider = new ChangedFilesProvider();

  const commitsView = vscode.window.createTreeView('copyChangedFiles.commits', {
    treeDataProvider: commitsProvider,
    showCollapseAll: false,
    canSelectMany: true
  });

  const filesView = vscode.window.createTreeView('copyChangedFiles.changedFiles', {
    treeDataProvider: filesProvider,
    showCollapseAll: true
  });

  const getSelectedCommits = (): CommitItem[] =>
    commitsView.selection.slice() as CommitItem[];

  const updateChrome = () => {
    const selected = getSelectedCommits();
    const snap = filesProvider.getSnapshot();

    if (selected.length === 0) {
      filesView.message = 'Select one or more commits above to see their changed files.';
      filesView.description = undefined;
    } else if (!snap) {
      filesView.message = 'Computing…';
      filesView.description = `${selected.length} commit(s) selected`;
    } else {
      filesView.message = undefined;
      filesView.description = snap.title;
    }

    vscode.commands.executeCommand(
      'setContext',
      'copyChangedFiles.selectionCount',
      selected.length
    );
  };

  const rebuildSnapshot = async (): Promise<void> => {
    const selected = getSelectedCommits();
    if (selected.length === 0) {
      filesProvider.setSnapshot(undefined);
      updateChrome();
      return;
    }
    const repoRoot = await requireRepoRoot();
    if (!repoRoot) {
      filesProvider.setSnapshot(undefined);
      updateChrome();
      return;
    }
    try {
      const snap = await computeSnapshot(repoRoot, selected.map((s) => s.info));
      filesProvider.setSnapshot(snap);
    } catch (e: any) {
      filesProvider.setSnapshot(undefined);
      vscode.window.showErrorMessage(e?.message ?? String(e));
    }
    updateChrome();
  };

  commitsView.onDidChangeSelection(async () => {
    await rebuildSnapshot();
  });

  context.subscriptions.push(
    commitsView,
    filesView,

    vscode.commands.registerCommand('copyChangedFiles.refresh', async () => {
      commitsProvider.refresh();
      // Recompute against whatever the tree has selected after refresh.
      setTimeout(() => { void rebuildSnapshot(); }, 0);
    }),

    vscode.commands.registerCommand('copyChangedFiles.refreshChangedFiles', async () => {
      await rebuildSnapshot();
    }),

    vscode.commands.registerCommand('copyChangedFiles.exportSelection', async () => {
      const snap = filesProvider.getSnapshot();
      if (!snap) {
        vscode.window.showInformationMessage('Select one or more commits first.');
        return;
      }
      await exportSnapshot(snap);
    }),

    vscode.commands.registerCommand('copyChangedFiles.exportCommit', async (item?: CommitItem) => {
      if (!item) {
        return;
      }
      const repoRoot = await requireRepoRoot();
      if (!repoRoot) {
        return;
      }
      try {
        const snap = await computeSnapshot(repoRoot, [item.info]);
        await exportSnapshot(snap);
      } catch (e: any) {
        vscode.window.showErrorMessage(e?.message ?? String(e));
      }
    }),

    vscode.commands.registerCommand('copyChangedFiles.copyFromCommitRange', promptRangeExport),

    // ---- Changed-files view commands ----

    vscode.commands.registerCommand(
      'copyChangedFiles.exportChangedFiles',
      async (arg?: FolderNode | unknown) => {
        const snap = filesProvider.getSnapshot();
        if (!snap) {
          vscode.window.showInformationMessage('No commits selected.');
          return;
        }
        if (arg instanceof FolderNode) {
          const paths = arg.collectPresentPaths();
          await exportFilesByPath(snap.contentRev, paths, `folder ${arg.folderPath}`);
          return;
        }
        await exportSnapshot(snap);
      }
    ),

    vscode.commands.registerCommand('copyChangedFiles.exportSingleFile', async (node?: FileNode) => {
      const snap = filesProvider.getSnapshot();
      if (!snap || !node) {
        return;
      }
      if (node.file.status === 'D') {
        vscode.window.showWarningMessage(
          `${node.file.relPath} is not present at ${snap.contentRev.slice(0, 8)} and cannot be exported.`
        );
        return;
      }
      await exportFilesByPath(snap.contentRev, [node.file.relPath], node.file.relPath);
    }),

    vscode.commands.registerCommand('copyChangedFiles.revealFile', async (node?: FileNode) => {
      const snap = filesProvider.getSnapshot();
      if (!node || !snap) {
        return;
      }
      if (node.file.status === 'D') {
        vscode.window.showWarningMessage(
          `${node.file.relPath} is deleted at ${snap.contentRev.slice(0, 8)}.`
        );
        return;
      }
      const repoRoot = await requireRepoRoot();
      if (!repoRoot) {
        return;
      }
      // Open the blob at the snapshot's contentRev via the git URI scheme,
      // so the user sees exactly what would be exported even if the working
      // tree is dirty or on a different branch.
      const uri = vscode.Uri.parse(
        `git:/${repoRoot}/${node.file.relPath}?${JSON.stringify({
          path: `${repoRoot}/${node.file.relPath}`,
          ref: snap.contentRev
        })}`
      );
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch {
        // Fallback: read blob content ourselves and open an untitled doc.
        try {
          const { runGit } = await import('./git');
          const content = await runGit(
            ['show', `${snap.contentRev}:${node.file.relPath}`],
            repoRoot
          );
          const doc = await vscode.workspace.openTextDocument({
            content,
            language: guessLanguage(node.file.relPath)
          });
          await vscode.window.showTextDocument(doc, { preview: true });
        } catch (e: any) {
          vscode.window.showErrorMessage(`Cannot open file: ${e?.message ?? e}`);
        }
      }
    })
  );

  updateChrome();
}

function guessLanguage(p: string): string {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescriptreact',
    js: 'javascript', jsx: 'javascriptreact',
    json: 'json', md: 'markdown',
    py: 'python', go: 'go', rs: 'rust',
    java: 'java', rb: 'ruby', php: 'php',
    css: 'css', scss: 'scss', html: 'html',
    yml: 'yaml', yaml: 'yaml', toml: 'toml',
    sh: 'shellscript', c: 'c', h: 'c',
    cpp: 'cpp', hpp: 'cpp', cs: 'csharp'
  };
  return map[ext] ?? 'plaintext';
}

export function deactivate() {}