import unittest

from store_usage import usage_row


class UsageRow(unittest.TestCase):
    def test_figures_and_ratios(self):
        row = usage_row({"username": "factpipe", "name": "ats-jobs-feed", "stats": {
            "totalUsers7Days": 91, "totalUsers30Days": 268, "totalUsers90Days": 392, "totalUsers": 495,
            "totalRuns": 5076, "publicActorRunStats30Days": {"TOTAL": 1991, "FAILED": 3}}})
        self.assertEqual(row["actor"], "factpipe/ats-jobs-feed")
        self.assertEqual((row["users_7d"], row["users_30d"], row["users_90d"], row["users_total"]), (91, 268, 392, 495))
        self.assertEqual((row["runs_30d"], row["runs_total"]), (1991, 5076))
        self.assertEqual(row["runs_per_user_30d"], 7.4)
        self.assertEqual(row["week_share_of_month"], 0.34)

    def test_missing_figures_stay_none(self):
        row = usage_row({"username": "a", "name": "b", "stats": {"totalUsers30Days": 0}})
        self.assertIsNone(row["runs_per_user_30d"])
        self.assertIsNone(row["week_share_of_month"])
        self.assertIsNone(row["runs_30d"])
        row = usage_row({"username": "a", "name": "b"})
        self.assertIsNone(row["users_30d"])

    def test_zero_runs_is_zero_not_none(self):
        row = usage_row({"username": "a", "name": "b", "stats": {
            "totalUsers7Days": 0, "totalUsers30Days": 10, "publicActorRunStats30Days": {"TOTAL": 0}}})
        self.assertEqual(row["runs_per_user_30d"], 0.0)
        self.assertEqual(row["week_share_of_month"], 0.0)


if __name__ == "__main__":
    unittest.main()
