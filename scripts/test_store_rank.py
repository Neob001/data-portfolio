import unittest

import store_rank


class StoreRankTest(unittest.TestCase):
    def test_summarise_records_our_positions_and_the_leaders(self):
        items = [
            {"username": "a", "name": "x", "title": "X", "stats": {"totalUsers30Days": 9}},
            {"username": "factpipe", "name": "ats-jobs-feed", "title": "J", "stats": {"totalUsers30Days": 5}},
            {"username": "b", "name": "y", "title": "Y"},
            {"username": "factpipe", "name": "remote-jobs-feed", "title": "R", "stats": {}},
        ]
        s = store_rank.summarise("jobs api", items, "factpipe")
        self.assertEqual(s["ours"], {"ats-jobs-feed": 2, "remote-jobs-feed": 4})
        self.assertEqual(s["top"][0], {"actor": "a/x", "users30": 9, "title": "X"})
        self.assertIsNone(s["top"][2]["users30"])

    def test_no_actor_of_ours_gives_an_empty_map(self):
        self.assertEqual(store_rank.summarise("q", [{"username": "a", "name": "x"}], "factpipe")["ours"], {})


if __name__ == "__main__":
    unittest.main()
