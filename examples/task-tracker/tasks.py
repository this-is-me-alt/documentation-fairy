"""In-memory task list used to demonstrate documentation updates."""

TASKS = (
    {"title": "Review the pull request", "completed": False},
    {"title": "Write release notes", "completed": True},
    {"title": "Update the user guide", "completed": False},
)


def list_tasks():
    """Return copies of all tasks."""
    return [task.copy() for task in TASKS]
