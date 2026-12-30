import json
import os
import tempfile
import unittest

from check_index_size import main, verdict

LIVE = {'jobs': 770594, 'ats_counts': {'oracle': 210506, 'greenhouse': 140940, 'workday': 92923, 'personio': 29387}}


class CheckIndexSize(unittest.TestCase):
    def test_same_or_larger_index_is_published(self):
        self.assertEqual(verdict(LIVE, LIVE), (True, []))
        new = {'jobs': 775000, 'ats_counts': {**LIVE['ats_counts'], 'greenhouse': 145346, 'pinpoint': 5000}}
        self.assertEqual(verdict(new, LIVE), (True, []))

    def test_a_missing_platform_keeps_the_live_index(self):
        counts = {k: v for k, v in LIVE['ats_counts'].items() if k != 'personio'}
        ok, why = verdict({'jobs': 741207, 'ats_counts': counts}, LIVE)
        self.assertFalse(ok)
        self.assertEqual(why, ['personio: 0 jobs is under 70% of the live index (29387)'])

    def test_a_shrunk_total_keeps_the_live_index(self):
        ok, why = verdict({'jobs': 560088, 'ats_counts': {**LIVE['ats_counts'], 'oracle': 0}}, LIVE)
        self.assertFalse(ok)
        self.assertEqual(len(why), 2)
        self.assertIn('under 90%', why[0])

    def test_normal_daily_movement_passes(self):
        new = {'jobs': 730000, 'ats_counts': {k: int(v * 0.93) for k, v in LIVE['ats_counts'].items()}}
        self.assertTrue(verdict(new, LIVE)[0])

    def test_exit_codes(self):
        d = tempfile.mkdtemp()
        paths = {}
        for name, m in (('live', LIVE), ('small', {'jobs': 10, 'ats_counts': {}})):
            paths[name] = os.path.join(d, name + '.json')
            json.dump(m, open(paths[name], 'w'))
        self.assertEqual(main([paths['live'], paths['live']]), 0)
        self.assertEqual(main([paths['small'], paths['live']]), 1)
        self.assertEqual(main([paths['live'], os.path.join(d, 'absent.json')]), 2)
        self.assertEqual(main([paths['live']]), 2)


if __name__ == '__main__':
    unittest.main()
