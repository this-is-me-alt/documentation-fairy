import unittest

from tasks import list_tasks


class ListTasksTests(unittest.TestCase):
    def test_returns_all_tasks_as_copies(self):
        tasks = list_tasks()

        self.assertEqual(len(tasks), 3)
        self.assertIsNot(tasks[0], list_tasks()[0])


if __name__ == "__main__":
    unittest.main()
