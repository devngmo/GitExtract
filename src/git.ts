import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;    // ISO-8601
  subject: string;
}

export type FileStatus = 'A' | 'M' | 'D' | 'T' | 'R' | 'C' | 'U';

export interface ChangedFile {
  relPath: string;      // repo-relative, POSIX separators
  status: FileStatus;   // status at the commit that touched it
  oldPath?: string;     // for renames/copies
  staged?: string;      // raw status char, for display
}

/**
 * Run a git command in the given cwd and return stdout as a string.
 */
export function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    cp.execFile('git', args, { cwd, maxBuffer: 1024 * 1024 * 100 }, (err: Error | null, stdout : string) => {
      if (err) {
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

/**
 * Run a git command and return stdout as a Buffer (used for blob content).
 */
function runGitBuffer(args: string[], cwd: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    cp.execFile(
      'git',
      args,
      { cwd, maxBuffer: 1024 * 1024 * 500, encoding: 'buffer' },
      (err: Error | null, stdout: Buffer) => {
        if (err) {
          reject(err);
        } else {
          resolve(stdout as Buffer);
        }
      }
    );
  });
}

export async function getRepoRoot(cwd: string): Promise<string> {
  return (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim();
}

/**
 * List recent commits reachable from HEAD. Newest first.
 */
export async function listRecentCommits(
  repoRoot: string,
  count = 200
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
 * Given a commit hash, return the hash of its first parent.
 * Throws for root commits (no parent).
 */
export async function firstParent(repoRoot: string, hash: string): Promise<string> {
  return (await runGit(['rev-parse', `${hash}^`], repoRoot)).trim();
}

/**
 * The empty tree object id, used to diff a root commit against "nothing".
 */
export async function emptyTree(repoRoot: string): Promise<string> {
  return (await runGit(['hash-object', '-t', 'tree', '/dev/null'], repoRoot)).trim();
}

/**
 * True if `maybeAncestor` is an ancestor of (or equal to) `descendant`.
 */
export function isAncestor(
  repoRoot: string,
  maybeAncestor: string,
  descendant: string
): Promise<boolean> {
  return new Promise((resolve) => {
    cp.execFile(
      'git',
      ['merge-base', '--is-ancestor', maybeAncestor, descendant],
      { cwd: repoRoot },
      (err: Error | null) => resolve(!err)
    );
  });
}

function parseStatusChar(raw: string): FileStatus {
  const c = raw[0]?.toUpperCase() ?? 'M';
  if (c === 'A' || c === 'M' || c === 'D' || c === 'T' || c === 'R' || c === 'C' || c === 'U') {
    return c as FileStatus;
  }
  return 'M';
}

/**
 * Files changed between two revs (inclusive of `toRev` content).
 * Renames are followed (`-M`), so a `R` entry has both `oldPath` and `relPath`.
 */
export async function diffNameStatus(
  repoRoot: string,
  fromRev: string,
  toRev: string
): Promise<{ files: ChangedFile[]; deleted: ChangedFile[] }> {
  const out = await runGit(
    ['diff', '--name-status', '-M', '--no-ext-diff', fromRev, toRev],
    repoRoot
  );
  const files: ChangedFile[] = [];
  const deleted: ChangedFile[] = [];

  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split('\t');
    const raw = parts[0];
    const status = parseStatusChar(raw);

    if ((status === 'R' || status === 'C') && parts.length >= 3) {
      const oldPath = parts[1];
      const newPath = parts[2];
      files.push({ relPath: newPath, status, oldPath, staged: raw });
      continue;
    }

    const relPath = parts[parts.length - 1];
    if (status === 'D') {
      deleted.push({ relPath, status, staged: raw });
    } else {
      files.push({ relPath, status, staged: raw });
    }
  }
  return { files, deleted };
}

/**
 * Files changed by a single commit vs its first parent.
 * Root commits are diffed against the empty tree.
 */
export async function diffForCommit(
  repoRoot: string,
  hash: string
): Promise<{ files: ChangedFile[]; deleted: ChangedFile[] }> {
  let parent: string;
  try {
    parent = await firstParent(repoRoot, hash);
  } catch {
    parent = await emptyTree(repoRoot);
  }
  return diffNameStatus(repoRoot, parent, hash);
}

/**
 * Write the blob of `relPath` as it exists at `rev` to `dstRoot/relPath`.
 * Creates intermediate directories. Throws if the blob doesn't exist
 * (e.g. path was deleted at that rev) — callers should exclude deletions first.
 */
export async function writeBlobAtRev(
  repoRoot: string,
  rev: string,
  relPath: string,
  dstRoot: string
): Promise<void> {
  const buf = await runGitBuffer(['show', `${rev}:${relPath}`], repoRoot);
  const dst = path.join(dstRoot, relPath);
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  await fs.promises.writeFile(dst, buf);
}

/**
 * Check that `relPath` exists as a blob at `rev`.
 * Uses `git cat-file -e <rev>:<path>` which exits 0 only if the object exists.
 */
export function blobExistsAtRev(
  repoRoot: string,
  rev: string,
  relPath: string
): Promise<boolean> {
  return new Promise((resolve) => {
    cp.execFile(
      'git',
      ['cat-file', '-e', `${rev}:${relPath}`],
      { cwd: repoRoot },
      (err: Error | null) => resolve(!err)
    );
  });
}

export async function resolveCommitSubject(
  repoRoot: string,
  hash: string
): Promise<string> {
  try {
    return (await runGit(['log', '-1', '--pretty=%s', hash], repoRoot)).trim();
  } catch {
    return hash.slice(0, 8);
  }
}