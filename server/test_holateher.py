"""Tests of the project parts: emig parser and the change-only store.  python server/test_holateher.py"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import emig            # noqa: E402
from store import Store  # noqa: E402


def feed(ts, trains):
    return json.dumps({"timestamp": "x", "lastUpdated": ts, "trains": trains}).encode()


def veh(uic, lat, lon, moving=False, num="", typ="", tid="", heading=None, delay=None):
    return {"trainNumber": num, "uic": uic, "uicRaw": uic, "lat": lat, "lon": lon, "heading": heading, "moving": moving,
            "type": typ, "from": "A" if tid else "", "to": "B" if tid else "", "delayMin": delay, "trainId": tid}


class ParseTest(unittest.TestCase):
    def test_duplicate_keeps_train_entry(self):
        ts, vs = emig.parse(feed(100, [veh("915506300069", 47.0, 19.0),
                                       veh("915506300069", 47.001, 19.0, True, "44793", "T", "00-x 44793")]))
        self.assertEqual(ts, 100)
        self.assertEqual(len(vs), 1)
        self.assertEqual(vs[0]["number"], "44793")
        self.assertEqual(emig.kind_of(vs[0]), "freight")

    def test_bad_shape(self):
        with self.assertRaises(ValueError):
            emig.parse(b'{"trains": "nope"}')
        with self.assertRaises(ValueError):
            emig.parse(b"[]")


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.s = Store(os.path.join(self.dir, "t.sqlite"))

    def add(self, ts, *vs):
        return self.s.add(*emig.parse(feed(ts, list(vs))))

    def rows(self):
        return self.s.q("SELECT COUNT(*) FROM obs")[0][0]

    def test_change_only_and_history(self):
        self.add(100, veh("111111111111", 47.0, 19.0), veh("222222222222", 47.5, 19.5, True, "1", "T", "r1"))
        self.assertEqual(self.rows(), 2)
        # parked loco jitters 10 m: not stored; the train moves 1 km: stored
        self.add(128, veh("111111111111", 47.00009, 19.0), veh("222222222222", 47.509, 19.5, True, "1", "T", "r1"))
        self.assertEqual(self.rows(), 3)
        self.assertFalse(self.add(128, veh("111111111111", 47.0, 19.0)))   # same file again
        # the train leaves the feed
        self.add(156, veh("111111111111", 47.0, 19.0))
        self.assertEqual(self.rows(), 4)
        live = {v["id"]: v for v in self.s.items_at(156)}
        self.assertEqual(set(live), {"111111111111"})
        past = {v["id"]: v for v in self.s.items_at(self.s.snapshot_at(130))}
        self.assertEqual(set(past), {"111111111111", "222222222222"})
        self.assertAlmostEqual(past["222222222222"]["lat"], 47.509)
        self.assertEqual(past["222222222222"]["kind"], "freight")
        h = self.s.history("222222222222", 0, 200)
        self.assertEqual([p[0] for p in h["points"]], [100, 128, 156])
        self.assertIsNone(h["points"][-1][1])
        self.assertEqual(self.s.locos()[0]["id"], "222222222222")
        self.assertEqual(self.s.locos()[0]["freightRuns"], 1)

    def test_restart_keeps_state(self):
        self.add(100, veh("111111111111", 47.0, 19.0))
        s2 = Store(os.path.join(self.dir, "t.sqlite"))
        s2.add(*emig.parse(feed(128, [veh("111111111111", 47.00009, 19.0)])))
        self.assertEqual(s2.q("SELECT COUNT(*) FROM obs")[0][0], 1)   # jitter after a restart: still not stored
        self.assertEqual(len(s2.items_at(128)), 1)

    def test_empty_answer_refused_once(self):
        from railkit.snapstore import EmptyResponse
        self.add(100, veh("111111111111", 47.0, 19.0))
        with self.assertRaises(EmptyResponse):
            self.add(128)
        self.add(156)
        self.assertEqual(self.s.items_at(156), [])


if __name__ == "__main__":
    unittest.main()
