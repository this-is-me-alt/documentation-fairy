# Task List API

> [!NOTE]
> **Documentation Audit:** Last synchronized on `2026-12-08` | Branch: `main` | Commit: [`7919290`](https://github.com/this-is-me-alt/documentation-fairy/commit/7919290)

The task tracker exposes an in-memory list through `list_tasks()` in `tasks.py`.

## `list_tasks()`

Returns a new list containing a copy of every task. Each task has:

- `title`: the task description
- `completed`: whether the task is complete

The current function takes no arguments and returns both completed and incomplete tasks. Callers can modify returned dictionaries without changing the stored tasks.
