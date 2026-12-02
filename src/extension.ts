import * as vscode from 'vscode';
import { CommitItem, CommitsProvider } from './commitsProvider';
import {
  exportRange,
  exportSingleCommit,
  promptRangeExport
} from './copy';
import { listRecentCommits, getRepoRoot } from './git';

export function activate(context: vscode.ExtensionContext) {
  const provider = new CommitsProvider();
  const treeView = vscode.window.createTreeView('copyChangedFiles.commits', {
    treeDataProvider: provider,
    showCollapseAll: false
  });

  context.subscriptions.push(
    treeView,
    vscode.commands.registerCommand('copyChangedFiles.refresh', () =>
      provider.refresh()
    ),

    // Export a single commit (inline button / context menu)
    vscode.commands.registerCommand(
      'copyChangedFiles.exportCommit',
      async (item?: CommitItem) => {
        if (!item) {
          // Invoked without arg → ask via quick pick
          const picked = await pickCommitFromQuickPick();
          if (!picked) {
            return;
          }
          await exportSingleCommit(picked.info.hash, picked.info.subject);
          return;
        }
        await exportSingleCommit(item.info.hash, item.info.subject);
      }
    ),

    // Pin a commit as the range anchor
    vscode.commands.registerCommand(
      'copyChangedFiles.selectForRange',
      async (item?: CommitItem) => {
        if (!item) {
          const picked = await pickCommitFromQuickPick();
          if (!picked) {
            return;
          }
          provider.setAnchor(picked.info.hash);
          vscode.window.showInformationMessage(
            `Anchor set to ${picked.info.shortHash}. Now select a second commit and click "Export Selected".`
          );
          return;
        }
        provider.setAnchor(item.info.hash);
        vscode.window.showInformationMessage(
          `Anchor set to ${item.info.shortHash}. Now select a second commit and click "Export Selected".`
        );
      }
    ),

    vscode.commands.registerCommand(
      'copyChangedFiles.clearSelection',
      () => {
        provider.setAnchor(undefined);
        vscode.window.showInformationMessage('Range selection cleared.');
      }
    ),

    // Export range: uses anchor + currently selected item in tree (or quick pick)
    vscode.commands.registerCommand(
      'copyChangedFiles.exportSelection',
      async () => {
        const anchor = provider.getAnchor();
        const selected = treeView.selection[0];
        if (!anchor) {
          vscode.window.showErrorMessage(
            'No anchor set. Use the pin button on a commit to set the range start.'
          );
          return;
        }
        let endHash: string | undefined = selected?.info.hash;
        if (!endHash) {
          const picked = await pickCommitFromQuickPick();
          if (!picked) {
            return;
          }
          endHash = picked.info.hash;
        }
        if (endHash === anchor) {
          // Same commit → treat as single-commit export
          await exportSingleCommit(anchor);
          return;
        }
        // We need to know which is older. Ask git.
        const repoRoot = (await getRepoRoot(
          vscode.workspace.workspaceFolders![0].uri.fsPath
        ))!;
        const order = await orderRevisions(repoRoot, anchor, endHash);
        await exportRange(order.newer, order.older);
      }
    ),

    vscode.commands.registerCommand(
      'copyChangedFiles.copyFromCommitRange',
      promptRangeExport
    )
  );

  // Selection change → update title context (optional UX hint)
  treeView.onDidChangeSelection((e) => {
    const anchor = provider.getAnchor();
    if (anchor && e.selection[0]) {
      vscode.commands.executeCommand(
        'setContext',
        'copyChangedFiles.hasAnchorAndSelection',
        true
      );
    } else {
      vscode.commands.executeCommand(
        'setContext',
        'copyChangedFiles.hasAnchorAndSelection',
        false
      );
    }
  });
}

/**
 * Given two revs, ask git which descends from which.
 * Returns { older, newer }.
 */
async function orderRevisions(
  repoRoot: string,
  a: string,
  b: string
): Promise<{ older: string; newer: string }> {
  // `git merge-base --is-ancestor A B` → exit 0 if A is ancestor of B (A older)
  const isAncestor = (x: string, y: string) =>
    new Promise<boolean>((resolve) => {
      const { execFile } = require('child_process');
      execFile('git', ['merge-base', '--is-ancestor', x, y], { cwd: repoRoot }, (err: any) =>
        resolve(!err)
      );
    });

  if (await isAncestor(a, b)) {
    return { older: a, newer: b };
  }
  if (await isAncestor(b, a)) {
    return { older: b, newer: a };
  }
  // Diverged: default to a..b (user's intent is arbitrary; keep stable)
  return { older: a, newer: b };
}

async function pickCommitFromQuickPick(): Promise<CommitItem | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open a folder / workspace first.');
    return undefined;
  }
  let commits;
  try {
    const root = await getRepoRoot(folder.uri.fsPath);
    commits = await listRecentCommits(root, 100);
  } catch (e: any) {
    vscode.window.showErrorMessage(`Failed to read commits: ${e?.message ?? e}`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    commits.map((c) => ({
      label: `$(git-commit) ${c.subject}`,
      description: `${c.shortHash} · ${c.author}`,
      detail: c.date,
      info: c
    })),
    { placeHolder: 'Pick a commit', matchOnDescription: true, matchOnDetail: true }
  );
  if (!picked) {
    return undefined;
  }
  return new CommitItem(picked.info, false);
}

export function deactivate() {}