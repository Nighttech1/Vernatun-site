import importlib.util
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

spec = importlib.util.spec_from_file_location("visits", Path(__file__).parents[1] / "liverooms/infra/vps/growth_visits.py")
visits = importlib.util.module_from_spec(spec)
spec.loader.exec_module(visits)


class TestVisits(unittest.TestCase):
    def test_signed_anonymous_cookie_and_idempotent_visit(self):
        secret = "test" * 10
        raw, signed = visits.visitor("", secret)
        self.assertEqual(visits.visitor(f"{visits.COOKIE}={signed}", secret)[0], raw)
        self.assertNotEqual(visits.visitor(f"{visits.COOKIE}={raw}.fake", secret)[0], raw)
        with tempfile.TemporaryDirectory() as temp:
            visits.DB = Path(temp) / "visits.db"
            for hour in (20,20,21):
                visits.enqueue(raw, "V-202611-CAR-1", secret, datetime(2026, 11, 30,hour,tzinfo=timezone.utc))
            with sqlite3.connect(visits.DB) as db:
                events = [json.loads(row[0]) for row in db.execute("SELECT payload FROM visits")]
            self.assertEqual(len(events), 2)  # across midnight in Moscow
            self.assertEqual(len({e["personId"] for e in events}), 1)
            self.assertNotIn(raw, str(events))
            self.assertTrue(all(e["contentId"] == "V-202611-CAR-1" for e in events))
