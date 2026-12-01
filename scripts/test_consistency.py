"""Run browser-independent consistency calculation checks when Node is available."""
import shutil
import subprocess
import unittest
from pathlib import Path


class ConsistencyTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('node'), 'Node is required for JavaScript calculation checks')
    def test_consistency_calculations(self):
        script = Path(__file__).with_suffix('.js')
        result = subprocess.run(['node', str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
