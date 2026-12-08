# Documentation Fairy

> [!NOTE]
> **Documentation Audit:** Last synchronized on `2026-12-08` | Branch: `main` | Commit: [`7919290`](https://github.com/this-is-me-alt/documentation-fairy/commit/7919290)

Documentation Fairy is an AI skill that uses Git changes to help keep project documentation accurate. This repository includes the skill, its diff indexer, and a small sample project you can use to try the workflow.

![Before and after: a code change leaves documentation stale until Documentation Fairy indexes the Git diff and updates the relevant guide with an audit note.](docs/assets/documentation-fairy-before-after.png)

## What you need

- Git
- Node.js with support for ES modules (`.mjs`) to run the indexer
- An AI coding assistant that supports this skill format and has the Documentation Fairy skill enabled

No `package.json`, npm install, or Node dependencies are needed. The sample project is Python; Python is only needed if you want to run its tests.

## Try the demo

Start from a clean checkout so the indexer can focus on the demo change. In your AI coding assistant, open this repository and make sure the Documentation Fairy skill is available.

1. Ask your coding assistant to make this change in `examples/task-tracker/tasks.py`, without updating docs yet:

   > Add an optional `completed` argument to `list_tasks`. With `None`, return all tasks; with `True` or `False`, return only tasks whose `completed` field matches. Continue returning copies, and add tests for both filter values and the default.

2. Run the existing sample tests (optional):

   ```bash
   python -m unittest discover -s examples/task-tracker -v
   ```

3. Generate the change index from the repository root:

   ```bash
   node ./.agents/skills/documentation-fairy/scripts/diff-indexer.mjs
   ```

   The command writes `.docs-cache.json`. Check that its `mode` is `working-tree` and that `examples/task-tracker/tasks.py` appears under `files`. The cache is local and ignored by Git.

4. Ask the assistant to use Documentation Fairy, for example:

   > Update the documentation for the code changes recorded in `.docs-cache.json`. Read the relevant diff, update the appropriate existing docs, and add the Documentation Audit note. Do not change the implementation.

5. Review the diff. The expected documentation target is [`examples/task-tracker/docs/tasks.md`](examples/task-tracker/docs/tasks.md): it should describe the new filter behavior and include an audit note. The sample README links to that page rather than duplicating its API details.

The indexer only reads Git state and writes its local cache; the AI skill is what edits documentation. It does not stage or commit changes.

## How the indexer handles Git state

- With uncommitted changes, it indexes the working tree (`working-tree` mode).
- With a clean tree, it indexes the latest commit (`last-commit` mode).
- In a repository with no commits, it reports `initial` or `empty` and omits full diffs.
- Untracked files are excluded by default. Stage files you want indexed, or explicitly opt in with `--include-untracked`.

See [the skill instructions](.agents/skills/documentation-fairy/SKILL.md) for the full cache format, workflow modes, and capabilities.
