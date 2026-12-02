import {
  blobExistsAtRev,
  diffForCommit,
  isAncestor
} from './git';
import type { CommitInfo, ChangedFile } from './git';
import type { ChangedFilesSnapshot } from './changedFilesProvider';

/**
 * Sort commits oldest → newest by author date.
 * (Author date is stable across rebases; matches what users see in the log.)
 */
export function sortByDateAsc(commits: CommitInfo[]): CommitInfo[] {
  return commits
    .slice()
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

/**
 * Resolve the single "newest" commit among a selection.
 * The newest is the one that is a descendant of (or equal to) every other
 * selected commit. Throws if the selection spans diverged branches.
 */
export async function resolveNewest(
  repoRoot: string,
  hashes: string[]
): Promise<string> {
  if (hashes.length === 0) {
    throw new Error('Empty selection.');
  }
  if (hashes.length === 1) {
    return hashes[0];
  }

  for (const candidate of hashes) {
    let isDescendantOfAll = true;
    for (const other of hashes) {
      if (other === candidate) {
        continue;
      }
      if (!(await isAncestor(repoRoot, other, candidate))) {
        isDescendantOfAll = false;
        break;
      }
    }
    if (isDescendantOfAll) {
      return candidate;
    }
  }

  throw new Error(
    'Selected commits are not on a single linear history. ' +
      'Pick commits from one branch (or clear and re-select).'
  );
}

/**
 * Compute the snapshot for a selection of commits.
 *
 * File list = union of every commit's own changed paths.
 * Content   = blob at `newest` (endpoint commit).
 * Files that are not present at `newest` (added-then-deleted, or deleted
 * within the range) go into `deleted` and are not exported.
 */
export async function computeSnapshot(
  repoRoot: string,
  commits: CommitInfo[]
): Promise<ChangedFilesSnapshot> {
  if (commits.length === 0) {
    throw new Error('Empty selection.');
  }

  const hashes = commits.map((c) => c.hash);
  const newest = await resolveNewest(repoRoot, hashes);

  // Union of paths touched by the selection, tracking the *latest* status
  // observed for each path (in chronological order).
  type Agg = { file: ChangedFile; lastStatus: ChangedFile['status'] };
  const byPath = new Map<string, Agg>();

  const ordered = sortByDateAsc(commits);
  for (const c of ordered) {
    const { files, deleted } = await diffForCommit(repoRoot, c.hash);
    for (const f of files) {
      byPath.set(f.relPath, { file: f, lastStatus: f.status });
    }
    for (const d of deleted) {
      byPath.set(d.relPath, { file: d, lastStatus: 'D' });
    }
  }

  // Partition based on actual presence at `newest` — this is authoritative,
  // independent of the last status char seen in history (a file could have
  // been re-added after being deleted, etc.).
  const presentFiles: ChangedFile[] = [];
  const deletedAtEndpoint: ChangedFile[] = [];
  for (const { file } of byPath.values()) {
    const exists = await blobExistsAtRev(repoRoot, newest, file.relPath);
    if (exists) {
      presentFiles.push(file);
    } else {
      deletedAtEndpoint.push({ ...file, status: 'D' });
    }
  }

  presentFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));
  deletedAtEndpoint.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const newestInfo = commits.find((c) => c.hash === newest)!;
  const title =
    commits.length === 1
      ? `${newestInfo.shortHash} · ${newestInfo.subject}`
      : `${commits.length} commits → content @ ${newestInfo.shortHash}`;

  return {
    title,
    contentRev: newest,
    sourceHashes: hashes,
    files: presentFiles,
    deleted: deletedAtEndpoint
  };
}