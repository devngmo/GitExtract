import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;      // ISO-ish
  subject: string;
}

export function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    cp.execFile('git', args, { cwd, maxBuffer: 1024 * 1024 * 100 }, (err, stdout) => {
      if (err) {
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

export async function getRepoRoot(cwd: string): Promise<string> {
  return (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim();
}

/**
 * Parse output of `git log --pretty=...` with our delimiter scheme.
 * Format: hash<US>short<US>author<US>date<US>subject<RS>
 */
export async function listRecentCommits(
  repoRoot: string,
  count = 100
): Promise<CommitInfo[]> {
  const US = '\x1f';
  const RS = '\x1e';
  const fmt = ['%H', '%h', '%an', '%ad', '%s'].join(US) + RS;
  const out = await runGit(
    [
      'log',
      `--max-count=${count}`,
      '--date=iso-strict',
      `--pretty=format:${fmt}`,
      'HEAD'
    ],
    repoRoot
  );

  const commits: CommitInfo[] = [];
  for (const record of out.split(RS)) {
    if (!record.trim()) {
      continue;
    }
    const line = record.replace(/^\r?\n/, '');
    const parts = line.split(US);
    if (parts.length < 5) {
      continue;
    }
    commits.push({
      hash: parts[0],
      shortHash: parts[1],
      author: parts[2],
      date: parts[3],
      subject: parts[4]
    });
  }
  return commits;
}

/**
 * Files changed between two revs (inclusive of "toRev" content).
 * For a single commit, use `<hash>~1` and `<hash>`.
 */
export async function getChangedFiles(
  repoRoot: string,
  fromRev: string,
  toRev: string
): Promise<{ addedModified: string[]; deleted: string[] }> {
  const out = await runGit(
    ['diff', '--name-status', '--no-renames', fromRev, toRev],
    repoRoot
  );
  const addedModified: string[] = [];
  const deleted: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split('\t');
    const status = parts[0];
    const file = parts[parts.length - 1];
    if (status.startsWith('D')) {
      deleted.push(file);
    } else {
      addedModified.push(file);
    }
  }
  return { addedModified, deleted };
}

/**
 * Files changed by a single commit (diff against its first parent).
 * Root commits: diff against empty tree.
 */
export async function getChangedFilesForCommit(
  repoRoot: string,
  hash: string
): Promise<{ addedModified: string[]; deleted: string[] }> {
  let parent: string | null = null;
  try {
    parent = (await runGit(['rev-parse', `${hash}^`], repoRoot)).trim();
  } catch {
    parent = null;
  }
  if (parent) {
    return getChangedFiles(repoRoot, parent, hash);
  }
  // Root commit: use empty tree
  const emptyTree = (
    await runGit(['hash-object', '-t', 'tree', '/dev/null'], repoRoot)
  ).trim();
  return getChangedFiles(repoRoot, emptyTree, hash);
}

/**
 * Copy files preserving relative paths. Returns list of failures.
 */
export async function copyFilesPreservingPath(
  srcRoot: string,
  dstRoot: string,
  relPaths: string[],
  onProgress?: (done: number, total: number, current: string) => void
): Promise<{ copied: number; skipped: number; failed: { rel: string; error: string }[] }> {
  let copied = 0;
  let skipped = 0;
  const failed: { rel: string; error: string }[] = [];

  for (let i = 0; i < relPaths.length; i++) {
    const rel = relPaths[i];
    onProgress?.(i, relPaths.length, rel);
    const src = path.join(srcRoot, rel);
    const dst = path.join(dstRoot, rel);
    try {
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
        skipped++;
        continue;
      }
      await fs.promises.mkdir(path.dirname(dst), { recursive: true });
      await fs.promises.copyFile(src, dst);
      copied++;
    } catch (err: any) {
      failed.push({ rel, error: err?.message ?? String(err) });
    }
  }
  onProgress?.(relPaths.length, relPaths.length, '');
  return { copied, skipped, failed };
}