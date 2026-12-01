"""Verify journal data and interactions with the dashboard's JavaScript runtime."""
import shutil
import subprocess
import unittest
from pathlib import Path


class JournalTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('node'), 'Node is required for journal checks')
    def test_journal(self):
        result = subprocess.run(['node', str(Path(__file__).with_suffix('.js'))], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
