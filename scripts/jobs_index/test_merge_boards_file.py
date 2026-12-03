"""Tests for merge_boards_file.py (per-platform merge of the Mac's --emit-boards file)."""
import gzip
import json
import os
import tempfile
import unittest

import merge_boards_file as m

NOW = m.parse_ts('2026-12-02T12:00:00Z')


def write(path, rows, end):
    with gzip.open(path, 'wt') as f:
        for ats, tok in rows:
            f.write(json.dumps({'board': {'ats': ats, 'token': tok}, 'name': tok, 'jobs': [{'job_id': tok}]}) + '\n')
        if end:
            f.write(json.dumps(end) + '\n')


class MergeTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = os.path.join(self.d, 'old.gz')
        write(self.old, [('workday', f'wd{i}') for i in range(10)] + [('workable', 'wlold')],
              {'_end': True, 'built_at': '2026-12-01T05:00:00Z', 'by_ats': {}})

    def run_merge(self, new_rows, **kw):
        new = os.path.join(self.d, 'new.gz')
        write(new, new_rows, {'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'by_ats': {}})
        return m.merge(m.read(new), m.read(self.old), now=NOW, **kw)

    def test_blocked_workday_keeps_old_part_and_takes_fresh_workable(self):
        parts, fresh, kept, refused = self.run_merge([('workday', 'x')] + [('workable', f'w{i}') for i in range(5)],
                                                     min_boards=3, last_workday=10)
        self.assertEqual(fresh, ['workable'])
        self.assertEqual(kept, ['workday'])
        self.assertEqual(refused, {'workday': 1})
        self.assertEqual(len(parts['workday'][0]), 10)
        self.assertEqual(parts['workday'][1], '2026-12-01T05:00:00Z')

    def test_shrinking_workday_is_refused_even_above_minimum(self):
        _, fresh, kept, refused = self.run_merge([('workday', f'n{i}') for i in range(5)], min_boards=3, last_workday=10)
        self.assertEqual((fresh, kept, refused), ([], ['workable', 'workday'], {'workday': 5}))

    def test_old_part_older_than_max_age_is_dropped(self):
        parts, fresh, kept, _ = self.run_merge([('workable', f'w{i}') for i in range(5)], min_boards=3, max_old_age_h=12)
        self.assertEqual((fresh, kept), (['workable'], []))
        self.assertNotIn('workday', parts)

    def test_written_end_line_has_per_platform_times(self):
        parts, *_ = self.run_merge([('workable', f'w{i}') for i in range(5)], min_boards=3)
        out = os.path.join(self.d, 'out.gz')
        end = m.write(out, parts)
        self.assertEqual(end['built_at'], '2026-12-01T05:00:00Z')
        self.assertEqual(end['built_at_by_ats'], {'workable': '2026-12-02T10:00:00Z', 'workday': '2026-12-01T05:00:00Z'})
        self.assertEqual(m.read(out)[1]['boards'], 15)

    def test_main_exit_codes(self):
        new = os.path.join(self.d, 'n.gz')
        write(new, [('workday', 'x')], None)
        self.assertEqual(m.main(['--new', new, '--out', os.path.join(self.d, 'o.gz')]), 2)
        write(new, [('workday', 'x')], {'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'by_ats': {}})
        self.assertEqual(m.main(['--new', new, '--old', self.old, '--out', os.path.join(self.d, 'o.gz'), '--min-boards', '3']), 1)


if __name__ == '__main__':
    unittest.main()
