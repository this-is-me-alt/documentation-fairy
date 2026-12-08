---
name: documentation-fairy
description: 'Keeps documentation in sync with code by indexing git changes (uncommitted work, or the latest commit when the tree is clean), removing redundant or outdated docs, and stamping audit headers. In a brand-new or empty repository it creates a starter README instead. Triggers: update-docs, update-backend-docs, update-all-project-docs, create-commit-message, create-readme.'
---

# Documentation Fairy Skill

A skill to keep project documentation dynamically updated and closely aligned with the codebase state using Git status queries and automated indexing.

## When to Use This Skill

Use this skill when you need to:

- Document newly implemented features, endpoints, or classes.
- Audit and clean up outdated instructions or redundancies inside `CLAUDE.md`, `AGENTS.md`, or the `docs/` folder.
- Ensure that updates to the codebase immediately trigger doc updates during a pull request or workspace change.
- Keep track of documentation metadata, such as modification timestamps and associated commit hashes.

## Prerequisites

- **Git**: The project must be a Git repository to extract diff information.
- **Node.js**: Needed to run the indexing script.

## Core Capabilities

### 1. Codebase Modification Indexing

Run the bundled diff indexer utility to scan modified files, parse inline changes, and cache the analysis in the repository root. It works from any folder inside the repository:

```bash
node ./.agents/skills/documentation-fairy/scripts/diff-indexer.mjs
```

This utility generates a local `.docs-cache.json` file. The cache logs the date of the check, the active branch name, the short commit hash, and a compact unified diff (1 line of context) for each changed file.

What the cache contains:

- **`files`**: every modified, added, deleted, and renamed file (plus untracked files when `--include-untracked` is used). Each entry has `status` (a one-token summary such as `M`, `A`, `D`, `R`, or `??`), `index` and `worktree` (git's raw staged and unstaged codes, so `M` + `M` means both), `filePath`, and `originalPath` for renames and copies.
- **`diffs`**: a map of file path to diff text. Staged and unstaged edits are combined (diffed against `HEAD`), and untracked files, when included, show their whole content as additions. Lock files get a "diff omitted" note, and diffs over 20,000 characters are truncated.
- **`untracked`**: `{ included, count }`. New files that are not yet `git add`ed are **not** indexed by default, because they may be scratch work or hold secrets (gitignored files are never indexed). `count` says how many were left out. If the user's change is mostly new files, re-run with `--include-untracked`, or ask them to `git add` the files they want documented.
- **`mode`**: which situation the indexer found. See *Choosing a workflow by `mode`* below.
- **`projectName`** and **`git.remoteUrl`**: the folder name and the `origin` URL (or `null`), for titles and commit links.
- The cache is rewritten on every run. On a clean tree `files` is empty, so check `indexedAt` to see how fresh it is.

### Choosing a workflow by `mode`

Read `mode` from `.docs-cache.json` before doing anything else:

| `mode` | Meaning | What to do |
| :--- | :--- | :--- |
| `working-tree` | Uncommitted changes exist. | Run the diff-driven audit (capabilities 2 to 4). |
| `last-commit` | The tree is clean, so the latest commit was indexed. | Same as `working-tree`, using the commit's files and diffs. |
| `initial` | Files exist but there are no commits yet. Diffs are omitted because everything is new. | Read the files in `keyFiles` (manifests, entry points), then write or fix the README from what the code actually does. |
| `empty` | A brand-new project: only a LICENSE, `.gitignore` or a stub README. | Create the starter README (see below). |

### Empty repositories: create a starter README

When `mode` is `empty`, there is nothing to sync, so create the project's first README:

1. Read `templates/README.starter.md` in this skill's folder.
2. Fill the placeholders: `{{PROJECT_NAME}}` from `projectName`, `{{DATE}}` from `indexedAt` (date part only), `{{BRANCH}}` from `git.branch`.
3. Write it to `readme.path` from the cache (normally `README.md`).
   - If `readme.exists` is true (a stub), keep any one-line description the stub already had by using it in place of the placeholder sentence, then overwrite the stub.
   - Never overwrite a README that is not a stub. The indexer only reports `empty` when the README has 3 or fewer non-blank lines.
4. Add `.docs-cache.json` to `.gitignore` (create the file if needed) so the indexer's cache is never committed.
5. Tell the user what you created and that the next run, after they have added code and committed, will switch to updating docs.
6. Do not create `docs/`, `CLAUDE.md` or `AGENTS.md` yet. There is nothing to document, and empty files get stale.

### 2. Documentation Audit & Redundancy Removal

Analyze the cached file list and matching docs to:

- Identify overlapping explanations (e.g. details replicated across both the README and a specific guide).
- Merge split instructions and reference the primary source rather than duplicating content.
- Eliminate outdated CLI parameters, deprecated config keys, and retired setup flows.

### 3. Context Stamping

When editing documentation pages, prefix the update with a standardized audit stamp. This allows teams to trace exactly when and why the file was edited relative to the Git history.

Format:

```markdown
> [!NOTE]
> **Documentation Audit:** Last synchronized on `YYYY-MM-DD` | Branch: `branch-name` | Commit: `[short-hash](url)`
```

### 4. Semantic Commit Message Generation

Analyze codebase diffs or `.docs-cache.json` logs to suggest conventional commit messages (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`). Ensure they are concise, detailed, and adhere to conventional commit specs.

---

## Usage Examples

### Example 1: Index Changes and Sync Documentation

1. Run the diff indexer to track current workspace changes:

   ```bash
   node ./.agents/skills/documentation-fairy/scripts/diff-indexer.mjs
   ```

2. Read the resulting `.docs-cache.json` file:

   ```json
   {
     "indexedAt": "2026-06-29T23:52:42.000Z",
     "git": {
       "branch": "feature/options-strategy",
       "hash": "a4d3f1e",
       "lastCommitDate": "2026-06-28"
     },
     "files": [
       { "status": "M", "index": " ", "worktree": "M", "filePath": "backend/main.py" }
     ],
     "diffs": {
       "backend/main.py": "@@ -12,1 +12,2 @@ ... + router.include_router(strategy_router)"
     }
   }
   ```

3. Locate relevant docs (e.g., [docs/reference/architecture/](file:///path/to/docs/reference/architecture) or [CLAUDE.md](file:///path/to/CLAUDE.md)) and add the new routing info while applying the audit stamp.

### Example 2: Pruning Redundant Setup Guides

If a guide exists in both the root `README.md` and `docs/guides/environment/`:

1. Consolidate the source of truth to the specialized file under `docs/guides/`.
2. Edit `README.md` to reference the specific guide under `docs/guides/` with a clean hyperlink, deleting the redundant block of copy from `README.md`.

### Example 3: Conventional Commit Suggestions

Query the documentation fairy to formulate conventional commit messages for staged/unstaged changes:
"Suggest 3 conventional commits for the modifications saved in `.docs-cache.json`."

---

## Guidelines

1. **Keep it Concise**: Focus on architecture, API contracts, setup procedures, and code guidelines. Do not document line-by-line function mechanics.
2. **Audit Timestamps**: Always add or update the `Documentation Audit` note at the top of modified files.
3. **Reference, Don't Duplicate**: Prefer linking to files over copying code blocks or configurations.
4. **Remove Unused Docs**: If a feature or class is deleted from the codebase, delete its corresponding documentation files and references immediately.

---

## Limitations

- **State Cache Lifespan**: `.docs-cache.json` is a temporary local file, regenerated on every run. This repository already lists it in `.gitignore`; add it there in other projects so it is not committed.
- **Git Context Availability**: Outside a git repository the indexer prints an error and exits with code 1 (run `git init` first). In a repository with no commits yet it still works: the branch is read normally, `hash` and `lastCommitDate` are `null`, and the mode is `empty` or `initial`.
- **What counts as empty**: only `.gitignore`, `.gitattributes`, `LICENSE`/`LICENCE`/`COPYING` and a README of 3 or fewer non-blank lines. Anything else makes the project non-empty.
- **Read-only**: The indexer only reads git state. It never stages, commits, or edits tracked files.
