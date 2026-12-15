"""Include the original independent review in the normal API test job without changing its checks."""
from importlib.util import find_spec
import json
from pathlib import Path
import subprocess
import sys
import unittest


@unittest.skipUnless(find_spec("fastapi") and find_spec("httpx"), "requires API dev dependencies")
class ReviewReplay(unittest.TestCase):
    def test_replay_review(self):
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run([sys.executable, "-B", "tools/replay_review.py", "--strict"],
                                cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=240)
        failures = [line for line in result.stdout.splitlines() if '"status": "REVIEW"' in line]
        self.assertEqual(result.returncode, 0, "\n".join(failures + [result.stderr]))
        self.assertEqual(json.loads(result.stdout.splitlines()[-1]), {"total": 25, "OK": 25, "REVIEW": 0})
