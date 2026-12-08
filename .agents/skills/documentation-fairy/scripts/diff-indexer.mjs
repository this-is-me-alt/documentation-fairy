#!/usr/bin/env node

/**
 * Documentation Fairy: diff indexer
 * ---------------------------------
 * Background: the "documentation-fairy" is an AI agent/skill (see ../SKILL.md
 * and .agents/agents/documentation-fairy/agent.md) that keeps README.md,
 * CLAUDE.md, AGENTS.md and docs/ in step with the code. To do that it first
 * needs to know WHAT changed in the working tree. This script answers that
 * question and saves the answer where the agent can read it.
 *
 * What it does:
 *   1. Finds the repository root (so it works from any subfolder).
 *   2. Decides which situation it is in (`mode`, see below).
 *   3. Asks git which files changed and collects a compact line-level diff
 *      for each of them.
 *   4. Writes everything to `.docs-cache.json` in the repository root.
 *
 * Modes (the agent reads `mode` first, because it decides the workflow):
 *   working-tree  Uncommitted changes exist. Diffs are staged + unstaged vs HEAD.
 *   last-commit   Clean tree, so the files and diffs of the latest commit are
 *                 used instead (docs are often synced right after committing).
 *   initial       A repository with no commits yet but real project files.
 *                 Everything is "new", so diffs would just be the whole
 *                 project; they are omitted and `keyFiles` lists where to
 *                 start reading.
 *   empty         A brand-new project: nothing but a LICENSE, .gitignore or a
 *                 stub README (the files GitHub adds to a new repository).
 *                 The agent creates a starter README from
 *                 ../templates/README.starter.md.
 *
 * How to run it (from anywhere inside the repository):
 *   node ./.agents/skills/documentation-fairy/scripts/diff-indexer.mjs
 *   node ./.agents/skills/documentation-fairy/scripts/diff-indexer.mjs --include-untracked
 *
 * Untracked files (new files not yet `git add`ed) are NOT indexed by default.
 * Gitignored files are never indexed either way, but a new file can still be
 * scratch work or hold secrets, and its whole content would be copied into the
 * cache. `--include-untracked` opts in, so brand-new files get their paths and
 * contents listed alongside the tracked changes. Either way the number of
 * untracked files is reported (`untracked.count`) so nothing is silently missed.
 *
 * Input:  the git state of the repository containing the current directory.
 * Output: console summary + `.docs-cache.json` (gitignored, safe to delete;
 *         rewritten on every run, including when the tree is clean, so
 *         `indexedAt` always tells you how fresh it is). Shape:
 *           {
 *             indexedAt: ISO timestamp of this run,
 *             mode:  one of the modes above,
 *             projectName: folder name of the repository root,
 *             git:   { branch, hash, lastCommitDate, remoteUrl },
 *             files: [{ status, index, worktree, filePath, originalPath? }],
 *             diffs: { "<filePath>": "<diff text>" },
 *             untracked: { included, count },  // see the flag above
 *             keyFiles: [...]   // `initial` mode only: manifests and entry points
 *             readme:   {...}   // `empty` mode only: { path, exists, stub }
 *           }
 *         `hash`, `lastCommitDate` and `remoteUrl` are null when they do not
 *         exist (no commits, no remote) rather than placeholder strings.
 *         `status` is a one-token summary ("M", "A", "D", "R", "??").
 *         `index` / `worktree` are git's raw two-column codes (staged side /
 *         unstaged side), e.g. "M" + " " is staged-only, "M" + "M" is both.
 *         `originalPath` is set for renames and copies.
 *
 * The script only READS git. It never stages, commits or edits tracked files.
 * Note: `.claude/skills/documentation-fairy` is a symlink to
 * `.agents/skills/documentation-fairy`, so there is only one copy of this file.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/** The cache this script writes. It is never reported as a project change. */
const CACHE_FILE = '.docs-cache.json';

/** Context lines kept around each change; small to keep the cache compact. */
const DIFF_CONTEXT_LINES = 1;

/** Diffs longer than this many characters are truncated (keeps the cache readable). */
const MAX_DIFF_CHARS = 20000;

/** git output buffer (bytes). Node's 1 MB default throws on large diffs. */
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Generated files whose diffs are noise for documentation work. They still
 * appear in `files`; only the diff text is replaced with a short note.
 */
const SKIP_DIFF_PATTERN = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|Cargo\.lock)$|\.lock$/;

/**
 * Runs git with an argument array (no shell, so file names with spaces or
 * shell characters are safe) and returns stdout as a string.
 *
 * @param {string[]} args git arguments, e.g. ['status', '--porcelain']
 * @param {string} [cwd] directory to run in; defaults to the current one
 * @returns {string}
 */
function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Finds the top-level directory of the repository, so git commands and the
 * cache file do not depend on which subfolder the script was started from.
 *
 * @returns {string|null} absolute path, or null when not inside a git repo
 */
function getRepoRoot() {
  try {
    return git(['rev-parse', '--show-toplevel']).trim();
  } catch (err) {
    return null;
  }
}

/**
 * Reports whether HEAD points at a commit (false in a repository with no
 * commits yet).
 *
 * @param {string} cwd repository root
 * @returns {boolean}
 */
function hasCommits(cwd) {
  try {
    git(['rev-parse', '--verify', 'HEAD'], cwd);
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Reads identifying info about the repository so the agent can stamp
 * documentation with "synchronized on <date> | branch | commit" headers
 * (the "Documentation Audit" note at the top of CLAUDE.md).
 *
 * Works on a repository with no commits: the branch name is still known, and
 * `hash` / `lastCommitDate` are null. `remoteUrl` (e.g. the GitHub URL, used to
 * build commit links) is null when no `origin` remote exists.
 *
 * @param {string} cwd repository root
 * @param {boolean} hasHead whether the repository has any commits
 * @returns {{branch: string, hash: string|null, lastCommitDate: string|null,
 *   remoteUrl: string|null}}
 */
function getGitMetadata(cwd, hasHead) {
  const attempt = args => {
    try {
      return git(args, cwd).trim() || null;
    } catch (err) {
      return null;
    }
  };
  return {
    // symbolic-ref also works before the first commit; rev-parse covers detached HEAD.
    branch: attempt(['symbolic-ref', '--short', 'HEAD']) || attempt(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown',
    hash: hasHead ? attempt(['rev-parse', '--short', 'HEAD']) : null,
    lastCommitDate: hasHead ? attempt(['log', '-1', '--format=%cd', '--date=short']) : null,
    remoteUrl: attempt(['remote', 'get-url', 'origin']),
  };
}

/**
 * Lists every file with uncommitted changes: staged and unstaged edits to
 * tracked files, plus untracked files only when `includeUntracked` is true.
 * Gitignored files never appear (git skips them).
 *
 * Uses `git status --porcelain -z`, which separates entries with NUL bytes
 * and never quotes paths, so names with spaces or unusual characters parse
 * correctly. Each entry is `XY path`, where X is the staged (index) state and
 * Y the unstaged (worktree) state:
 *   "M" modified  "A" added  "D" deleted  "R" renamed  "C" copied  "??" untracked
 * Renames and copies are followed by an extra entry holding the old path.
 * `--untracked-files=all` lists files inside new folders individually.
 *
 * @param {string} cwd repository root
 * @param {boolean} includeUntracked whether to report untracked ("??") files
 * @returns {Array<{status: string, index: string, worktree: string,
 *   filePath: string, originalPath?: string}>} one entry per changed file; an
 *   empty array means the working tree is clean (or git failed).
 */
function getDiffStatus(cwd, includeUntracked) {
  let raw;
  try {
    raw = git(['status', '--porcelain', '-z', `--untracked-files=${includeUntracked ? 'all' : 'no'}`], cwd);
  } catch (err) {
    console.error('Failed to query git status:', err.message);
    return [];
  }

  const entries = raw.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const index = entries[i][0];
    const worktree = entries[i][1];
    const filePath = entries[i].slice(3);
    const file = { status: summarizeStatus(index, worktree), index, worktree, filePath };
    if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') {
      file.originalPath = entries[++i];
    }
    files.push(file);
  }
  return files.filter(f => f.filePath !== CACHE_FILE);
}

/**
 * Lists the files that make up the project right now: tracked files plus
 * untracked ones that are not gitignored, minus anything deleted on disk.
 *
 * @param {string} cwd repository root
 * @returns {string[]} repo-relative paths
 */
function listProjectFiles(cwd) {
  const raw = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd);
  return [...new Set(raw.split('\0').filter(Boolean))].filter(f => f !== CACHE_FILE && fs.existsSync(path.join(cwd, f)));
}

/** Files GitHub or `git init` add to a new repository; they carry no project content. */
const BOILERPLATE_FILE = /^(\.gitignore|\.gitattributes|LICEN[CS]E(\.\w+)?|COPYING)$/i;
const ROOT_README = /^readme(\.\w+)?$/i;

/**
 * A README is a "stub" when it has at most 3 non-blank lines, which is what
 * GitHub generates ("# repo-name" plus an optional description).
 *
 * @param {string} cwd repository root
 * @param {string} relPath README path relative to the root
 * @returns {boolean}
 */
function isStubReadme(cwd, relPath) {
  const lines = fs.readFileSync(path.join(cwd, relPath), 'utf8').split('\n');
  return lines.filter(l => l.trim()).length <= 3;
}

/**
 * Decides whether the project is "empty": every file is boilerplate or a stub
 * README. Also reports the README's state so the agent knows whether to create
 * it or fill in the stub.
 *
 * @param {string[]} projectFiles output of listProjectFiles()
 * @param {string} cwd repository root
 * @returns {{empty: boolean, readme: {path: string, exists: boolean, stub: boolean}}}
 */
function classifyProject(projectFiles, cwd) {
  const readmePath = projectFiles.find(f => ROOT_README.test(f));
  const readme = {
    path: readmePath || 'README.md',
    exists: Boolean(readmePath),
    stub: readmePath ? isStubReadme(cwd, readmePath) : false,
  };
  const others = projectFiles.filter(f => !BOILERPLATE_FILE.test(f) && f !== readmePath);
  return { empty: others.length === 0 && (!readme.exists || readme.stub), readme };
}

/**
 * For `initial` mode: picks the files an agent should read first to understand
 * a project with no history (dependency manifests, container/build files, and
 * conventional entry points).
 *
 * @param {string[]} projectFiles output of listProjectFiles()
 * @returns {string[]} up to 40 repo-relative paths
 */
function findKeyFiles(projectFiles) {
  const key = /^(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|pom\.xml|Gemfile|Dockerfile|docker-compose[^/]*\.ya?ml|Makefile|readme(\.\w+)?|(src|app|lib|cmd)\/(main|index|app|__main__)\.\w+|(main|index|app|server)\.\w+)$/i;
  return projectFiles.filter(f => key.test(f)).slice(0, 40);
}

/**
 * Lists the files touched by the latest commit, in the same shape as
 * getDiffStatus(). Used by `last-commit` mode when the working tree is clean.
 *
 * @param {string} cwd repository root
 * @returns {Array<{status: string, index: string, worktree: string,
 *   filePath: string, originalPath?: string}>}
 */
function getLastCommitFiles(cwd) {
  let raw;
  try {
    raw = git(['diff-tree', '--no-commit-id', '--name-status', '-r', '-z', '--root', 'HEAD'], cwd);
  } catch (err) {
    return [];
  }
  const tokens = raw.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++][0]; // "R100" -> "R"
    const file = { status: code, index: code, worktree: ' ' };
    if (code === 'R' || code === 'C') file.originalPath = tokens[i++];
    file.filePath = tokens[i++];
    files.push(file);
  }
  return files.filter(f => f.filePath !== CACHE_FILE);
}

/**
 * Counts untracked files that are not gitignored, so the report can say how
 * many were left out of the index.
 *
 * @param {string} cwd repository root
 * @returns {number}
 */
function countUntracked(cwd) {
  const raw = git(['ls-files', '-z', '--others', '--exclude-standard'], cwd);
  return raw.split('\0').filter(f => f && f !== CACHE_FILE).length;
}

/**
 * Collapses git's two-column code into one token for display and filtering.
 * Untracked stays "??"; otherwise the staged code wins unless it is blank.
 *
 * @param {string} index staged-side code
 * @param {string} worktree unstaged-side code
 * @returns {string}
 */
function summarizeStatus(index, worktree) {
  if (index === '?' && worktree === '?') return '??';
  return index !== ' ' ? index : worktree;
}

/**
 * Produces the diff text for one changed file.
 *   - Tracked files: `git diff HEAD`, so staged and unstaged edits are both
 *     included (a plain `git diff` would miss anything already `git add`ed).
 *   - Untracked files: git has nothing to compare against, so the file is
 *     diffed against /dev/null, which shows its whole content as additions.
 *   - Lock files are skipped and oversized diffs are truncated.
 *
 * @param {{status: string, filePath: string, originalPath?: string}} file
 * @param {string} cwd repository root
 * @param {'working-tree'|'last-commit'} mode `last-commit` diffs the latest commit instead
 * @returns {string}
 */
function getFileDiff(file, cwd, mode) {
  if (SKIP_DIFF_PATTERN.test(file.filePath)) {
    return '(diff omitted: generated lock file)';
  }

  const base = ['diff', `--unified=${DIFF_CONTEXT_LINES}`];
  let args;
  if (mode === 'last-commit') {
    const paths = file.originalPath ? [file.originalPath, file.filePath] : [file.filePath];
    args = ['show', '--format=', `--unified=${DIFF_CONTEXT_LINES}`, 'HEAD', '--', ...paths];
  } else if (file.status === '??') {
    args = [...base, '--no-index', '--', '/dev/null', file.filePath];
  } else {
    // Include the old path for renames so git can pair them up.
    const paths = file.originalPath ? [file.originalPath, file.filePath] : [file.filePath];
    args = [...base, 'HEAD', '--', ...paths];
  }

  let text;
  try {
    text = git(args, cwd);
  } catch (err) {
    // `git diff --no-index` exits 1 when files differ; the diff is on stdout.
    if (err.status === 1 && err.stdout) {
      text = err.stdout.toString();
    } else {
      return 'Could not retrieve diff details.';
    }
  }

  text = text.trim();
  if (text.length > MAX_DIFF_CHARS) {
    text = `${text.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated at ${MAX_DIFF_CHARS} characters)`;
  }
  return text;
}

/**
 * Fetches the textual diff for every changed file (modified, added, deleted,
 * renamed and untracked) so the agent can see WHICH lines changed, not just
 * that a file changed.
 *
 * @param {Array<{status: string, filePath: string, originalPath?: string}>} files
 *   output of getDiffStatus()
 * @param {string} cwd repository root
 * @param {'working-tree'|'last-commit'} mode which comparison to use
 * @returns {Record<string, string>} map of file path -> diff text. If git
 *   fails for a file, its value is a placeholder message instead of throwing.
 */
function getDetailedDiffs(files, cwd, mode) {
  const diffs = {};
  for (const file of files) {
    diffs[file.filePath] = getFileDiff(file, cwd, mode);
  }
  return diffs;
}

/**
 * Entry point: works out the mode, gathers the data that mode needs, prints a
 * human-readable summary, and writes the JSON cache the agent reads next.
 * The cache is written every run, even for a clean tree, so an old cache can
 * never be mistaken for current state.
 */
function main() {
  console.log('🔍 Documentation Fairy Diff Indexer');
  const includeUntracked = process.argv.includes('--include-untracked');

  const repoRoot = getRepoRoot();
  if (!repoRoot) {
    console.error('❌ Not inside a git repository. Run `git init` first; nothing to index.');
    process.exitCode = 1;
    return;
  }

  // The cache lives in the repository root; it is listed in .gitignore.
  const cachePath = path.join(repoRoot, '.docs-cache.json');
  const hasHead = hasCommits(repoRoot);
  const gitMeta = getGitMetadata(repoRoot, hasHead);
  const projectFiles = listProjectFiles(repoRoot);
  const { empty, readme } = classifyProject(projectFiles, repoRoot);
  const untracked = { included: includeUntracked, count: countUntracked(repoRoot) };

  let mode;
  let files = [];
  let diffs = {};
  const extra = {};

  if (empty) {
    mode = 'empty';
    extra.readme = readme;
    console.log('🌱 Brand-new project (no real content yet): the agent should create a starter README.');
  } else if (!hasHead) {
    mode = 'initial';
    files = getDiffStatus(repoRoot, includeUntracked);
    extra.keyFiles = findKeyFiles(projectFiles);
    console.log(`🆕 No commits yet: ${projectFiles.length} files, diffs omitted. Read the key files instead.`);
  } else {
    files = getDiffStatus(repoRoot, includeUntracked);
    mode = 'working-tree';
    if (files.length === 0) {
      files = getLastCommitFiles(repoRoot);
      mode = 'last-commit';
      console.log('🟢 Working tree is clean; indexing the latest commit instead.');
    }
    diffs = getDetailedDiffs(files, repoRoot, mode);
  }

  if (!includeUntracked && untracked.count > 0 && mode !== 'empty') {
    console.log(`⏭️  ${untracked.count} untracked file(s) not indexed. Re-run with --include-untracked to add them.`);
  }
  console.log(`📍 Mode: ${mode} | Branch: ${gitMeta.branch}${gitMeta.hash ? ` (${gitMeta.hash})` : ''}`);
  if (files.length > 0) {
    console.log(`📦 ${files.length} files:`);
    files.forEach(f => {
      const from = f.originalPath ? ` (from ${f.originalPath})` : '';
      console.log(`   [${f.status}] ${f.filePath}${from}`);
    });
  }

  // This object is the whole contract with the documentation-fairy agent.
  const payload = {
    indexedAt: new Date().toISOString(),
    mode,
    projectName: path.basename(repoRoot),
    git: gitMeta,
    untracked,
    files,
    diffs,
    ...extra,
  };

  try {
    fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2));
    console.log(`\n💾 Diff cache written to: ${cachePath}`);
  } catch (err) {
    console.error('❌ Failed to write cache file:', err.message);
    process.exitCode = 1;
  }
}

main();