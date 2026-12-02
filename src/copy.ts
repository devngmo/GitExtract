import * as vscode from 'vscode';
import * as path from 'path';
import {
  getRepoRoot,
  writeBlobAtRev
} from './git';
import type { ChangedFilesSnapshot } from './changedFilesProvider';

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

async function pickDestinationFolder(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Export to this folder'
  });
  return picked?.[0]?.fsPath;
}

/**
 * Write each file in `relPaths` at its content in commit `rev` to `dstRoot`,
 * preserving the repo-relative path.
 */
export async function exportAtRev(
  label: string,
  rev: string,
  relPaths: string[],
  deletedCount: number
): Promise<void> {
  if (relPaths.length === 0) {
    vscode.window.showInformationMessage(
      `No files to export for ${label}` +
        (deletedCount ? ` (${deletedCount} deleted file(s) skipped).` : '.')
    );
    return;
  }

  const repoRoot = await requireRepoRoot();
  if (!repoRoot) {
    return;
  }

  const dstRoot = await pickDestinationFolder();
  if (!dstRoot) {
    return;
  }

  let copied = 0;
  const failed: { rel: string; error: string }[] = [];

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Exporting ${relPaths.length} file(s) — ${label}`,
      cancellable: false
    },
    async (progress) => {
      const total = relPaths.length;
      for (let i = 0; i < total; i++) {
        const rel = relPaths[i];
        progress.report({
          message: `${i + 1}/${total}: ${rel}`,
          increment: (1 / total) * 100
        });
        try {
          await writeBlobAtRev(repoRoot, rev, rel, dstRoot);
          copied++;
        } catch (err: any) {
          failed.push({ rel, error: err?.message ?? String(err) });
        }
      }
    }
  );

  const lines = [
    `Exported ${copied} file(s) at ${rev.slice(0, 8)} to:`,
    dstRoot,
    deletedCount ? `Skipped ${deletedCount} file(s) deleted at that commit.` : '',
    failed.length ? `Failed: ${failed.length}` : ''
  ].filter(Boolean);

  if (failed.length) {
    vscode.window.showWarningMessage(lines.join('\n'));
    console.warn('[copy-changed-files] failures:', failed);
  } else {
    vscode.window.showInformationMessage(lines.join('\n'));
  }
}

export async function exportSnapshot(snapshot: ChangedFilesSnapshot): Promise<void> {
  await exportAtRev(
    snapshot.title,
    snapshot.contentRev,
    snapshot.files.map((f) => f.relPath),
    snapshot.deleted.length
  );
}

export async function exportFilesByPath(
  rev: string,
  relPaths: string[],
  label: string
): Promise<void> {
  await exportAtRev(label, rev, relPaths, 0);
}

/**
 * Ad-hoc range export via text prompt. Interprets `from..to` as
 * "content at `to`, for files changed between `from` and `to`".
 */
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

  const { runGit } = await import('./git');
  const out = await runGit(
    ['diff', '--name-only', '-M', '--diff-filter=d', from, to],
    repoRoot
  );
  const files = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  await exportAtRev(`range ${range}`, to.trim(), files, 0);
}

// Keep a reference so `path` import isn't flagged as unused by future edits.
void path;