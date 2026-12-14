"""Quick tests of the kit server parts (no network):  python server/test_railkit.py"""
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from railkit.details import Details                  # noqa: E402
from railkit.snapstore import EmptyResponse, SnapStore  # noqa: E402
from railkit.timeutil import cet_to_epoch, epoch_to_cet  # noqa: E402


class DetailsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.calls = []

    def make(self, **kw):
        def fetch(key):
            self.calls.append(key)
            time.sleep(0.05)
            return {"key": key, "n": len(self.calls)}
        return Details(os.path.join(self.dir, "d.sqlite"), fetch, **kw)

    def test_min_age_and_history(self):
        d = self.make(min_age=60)
        a = d.get("x")
        b = d.get("x")
        self.assertEqual(self.calls, ["x"])               # second click answered from the stored copy
        self.assertEqual(a["data"], b["data"])
        self.assertEqual(d.get("x", ts=a["fetched"])["data"], a["data"])   # history: stored copy
        self.assertIsNone(d.get("x", ts=a["fetched"] - 10)["data"])       # before the first fetch: nothing
        self.assertEqual(self.calls, ["x"])               # history never asks the upstream

    def test_parallel_clicks_share_one_request(self):
        d = self.make(min_age=60)
        ts = [threading.Thread(target=d.get, args=("y",)) for _ in range(5)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(self.calls, ["y"])

    def test_global_limit(self):
        d = self.make(min_age=0, limit=3, window=60)
        for k in "abcde":
            d.get(k)
        self.assertEqual(len(self.calls), 3)
        self.assertIn("note", d.get("f"))

    def test_can_fetch_and_errors(self):
        d = Details(os.path.join(self.dir, "e.sqlite"), fetch=lambda k: 1 / 0, can_fetch=lambda k: k != "gone")
        self.assertEqual(d.get("gone")["note"], "not running now")
        self.assertIn("error", d.get("z"))


class SnapStoreTest(unittest.TestCase):
    def test_empty_guard(self):
        s = SnapStore(os.path.join(tempfile.mkdtemp(), "s.sqlite"))
        s.add(100, [{"id": 1, "lat": 48.0, "lon": 16.0}])
        with self.assertRaises(EmptyResponse):
            s.add(200, [])
        self.assertEqual(s.snapshot_at(), 100)            # the empty answer was not stored
        s.add(300, [])                                    # second empty answer in a row: stored
        self.assertEqual(s.snapshot_at(), 300)
        s.add(400, [{"id": 2, "lat": None, "lon": 16.0}, {"id": 3, "lat": 48.1, "lon": 16.1}])
        self.assertEqual([i["id"] for i in s.items_at(400)], [3])   # no coordinates: dropped


class TimeTest(unittest.TestCase):
    def test_dst(self):
        # last Sunday of March 2026 = 29th: 01:59 CET -> 03:00 CEST
        self.assertEqual(cet_to_epoch("29.03.2026 03:00") - cet_to_epoch("29.03.2026 01:00"), 3600)
        # last Sunday of October 2026 = 25th
        self.assertEqual(cet_to_epoch("26.10.2026 00:00") - cet_to_epoch("25.10.2026 00:00"), 25 * 3600)
        self.assertEqual(epoch_to_cet(cet_to_epoch("01.07.2026 12:00")).hour, 12)


if __name__ == "__main__":
    unittest.main(verbosity=1)
