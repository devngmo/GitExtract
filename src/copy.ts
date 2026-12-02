import * as vscode from 'vscode';
import * as path from 'path';
import {
  copyFilesPreservingPath,
  getChangedFiles,
  getChangedFilesForCommit,
  getRepoRoot
} from './git';

export async function pickDestinationFolder(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Export to this folder'
  });
  return picked?.[0]?.fsPath;
}

export async function requireRepoRoot(): Promise<string | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open a folder / workspace first.');
    return undefined;
  }
  try {
    return await getRepoRoot(folder.uri.fsPath);
  } catch (e: any) {
    vscode.window.showErrorMessage(`Not a git repository: ${e?.message ?? e}`);
    return undefined;
  }
}

async function exportFiles(
  repoRoot: string,
  label: string,
  files: string[],
  deleted: string[]
): Promise<void> {
  if (files.length === 0) {
    vscode.window.showInformationMessage(
      `No added/modified files for ${label}.`
    );
    return;
  }

  const dstRoot = await pickDestinationFolder();
  if (!dstRoot) {
    return;
  }

  let result:
    | { copied: number; skipped: number; failed: { rel: string; error: string }[] }
    | undefined;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Exporting ${files.length} file(s) — ${label}`,
      cancellable: false
    },
    async (progress) => {
      result = await copyFilesPreservingPath(
        repoRoot,
        dstRoot,
        files,
        (done, total, current) => {
          progress.report({
            message: current ? `${done + 1}/${total}: ${current}` : '',
            increment: total ? (1 / total) * 100 : 0
          });
        }
      );
    }
  );

  const r = result!;
  const lines = [
    `Exported ${r.copied} file(s) to:`,
    dstRoot,
    deleted.length ? `Skipped ${deleted.length} deleted file(s).` : '',
    r.skipped ? `Skipped ${r.skipped} file(s) not on disk.` : '',
    r.failed.length ? `Failed: ${r.failed.length}` : ''
  ].filter(Boolean);

  if (r.failed.length) {
    vscode.window.showWarningMessage(lines.join('\n'));
    console.warn('[copy-changed-files] failures:', r.failed);
  } else {
    vscode.window.showInformationMessage(lines.join('\n'));
  }
}

export async function exportSingleCommit(hash: string, label?: string): Promise<void> {
  const repoRoot = await requireRepoRoot();
  if (!repoRoot) {
    return;
  }
  let changed;
  try {
    changed = await getChangedFilesForCommit(repoRoot, hash);
  } catch (e: any) {
    vscode.window.showErrorMessage(`git diff failed: ${e?.message ?? e}`);
    return;
  }
  await exportFiles(
    repoRoot,
    label ?? `commit ${hash.slice(0, 8)}`,
    changed.addedModified,
    changed.deleted
  );
}

export async function exportRange(
  newerHash: string,
  olderHash: string,
  label?: string
): Promise<void> {
  const repoRoot = await requireRepoRoot();
  if (!repoRoot) {
    return;
  }
  // Diff older..newer => files changed across the range
  let changed;
  try {
    changed = await getChangedFiles(repoRoot, olderHash, newerHash);
  } catch (e: any) {
    vscode.window.showErrorMessage(`git diff failed: ${e?.message ?? e}`);
    return;
  }
  await exportFiles(
    repoRoot,
    label ?? `${olderHash.slice(0, 8)}..${newerHash.slice(0, 8)}`,
    changed.addedModified,
    changed.deleted
  );
}

export async function promptRangeExport(): Promise<void> {
  const repoRoot = await requireRepoRoot();
  if (!repoRoot) {
    return;
  }
  const range = await vscode.window.showInputBox({
    title: 'Commit range',
    prompt: 'Enter commit range (e.g. HEAD~3..HEAD or main..feature)',
    value: 'HEAD~1..HEAD',
    validateInput: (v) => (v && v.includes('..') ? undefined : 'Use format FROM..TO')
  });
  if (!range) {
    return;
  }
  const [from, to] = range.split('..');
  if (!from || !to) {
    vscode.window.showErrorMessage('Invalid commit range.');
    return;
  }
  await exportRange(to, from, range);
}