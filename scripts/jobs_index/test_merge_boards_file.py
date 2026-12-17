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


class PerBoardTest(unittest.TestCase):
    """--per-board workday: every site keeps its newest read; sites not read today are carried while young enough."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = os.path.join(self.d, 'old.gz')
        with gzip.open(self.old, 'wt') as f:
            # wd0..wd3 read with the old part (12-01 05:00), wd4 carried since 11-24 (too old on 12-02 12:00 at 168 h),
            # wd5 compact JSON as Node writes it, read 11-30.
            for i in range(4):
                f.write(json.dumps({'board': {'ats': 'workday', 'token': f'wd{i}'}, 'name': f'wd{i}', 'jobs': [{'job_id': f'old{i}'}]}) + '\n')
            f.write(json.dumps({'read_at': '2026-11-24T05:00:00Z', 'board': {'ats': 'workday', 'token': 'wd4'}, 'name': 'wd4', 'jobs': [{'job_id': 'old4'}]}) + '\n')
            f.write('{"read_at":"2026-11-30T05:00:00.000Z","board":{"ats":"workday","token":"wd5.wd1/Careers"},"name":"wd5","jobs":[{"job_id":"old5","title":"a \\"token\\": \\"x\\""}]}\n')
            f.write(json.dumps({'board': {'ats': 'workable', 'token': 'wlold'}, 'name': 'wlold', 'jobs': [{'job_id': 'w'}]}) + '\n')
            f.write(json.dumps({'_end': True, 'built_at': '2026-12-01T05:00:00Z', 'by_ats': {}}) + '\n')
        self.new = os.path.join(self.d, 'new.gz')
        with gzip.open(self.new, 'wt') as f:
            f.write('{"read_at":"2026-12-02T09:30:00.000Z","board":{"ats":"workday","token":"wd1"},"name":"wd1","jobs":[{"job_id":"new1"}]}\n')
            f.write(json.dumps({'board': {'ats': 'workday', 'token': 'wd9'}, 'name': 'wd9', 'jobs': [{'job_id': 'new9'}]}) + '\n')
            for i in range(3):
                f.write(json.dumps({'board': {'ats': 'workable', 'token': f'w{i}'}, 'name': 'w', 'jobs': [{'job_id': f'w{i}'}]}) + '\n')
            f.write(json.dumps({'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'empty': ['workday:wd2', 'workable:wlold'], 'by_ats': {}}) + '\n')

    def test_line_info_and_stamp(self):
        raw = '{"board":{"ats":"workday","token":"acme.wd1/Jobs"},"name":"Acme","jobs":[{"token":"no"}]}'
        self.assertEqual(m.line_info(raw), ('acme.wd1/Jobs', None))
        st = m.stamp(raw, '2026-12-02T10:00:00Z')
        self.assertEqual(m.line_info(st), ('acme.wd1/Jobs', '2026-12-02T10:00:00Z'))
        self.assertEqual(json.loads(st)['jobs'], [{'token': 'no'}])
        self.assertEqual(m.stamp(st, 'other'), st)

    def test_fresh_replaces_old_and_the_rest_is_carried(self):
        parts, fresh, kept, refused = m.merge(m.read(self.new), m.read(self.old), min_boards=3, last_workday=1000, now=NOW,
                                              per_board=('workday',), max_board_age_h=168)
        self.assertEqual((fresh, kept, refused), (['workable', 'workday'], [], {}))  # 2 fresh sites are not "a shrunken read"
        lines, newest, info = parts['workday']
        got = {json.loads(l)['board']['token']: json.loads(l) for l in lines}
        self.assertEqual(sorted(got), ['wd0', 'wd1', 'wd3', 'wd5.wd1/Careers', 'wd9'])  # wd2: no open job today; wd4: too old
        self.assertEqual(got['wd1']['jobs'], [{'job_id': 'new1'}])
        self.assertEqual(got['wd1']['read_at'], '2026-12-02T09:30:00.000Z')
        self.assertEqual(got['wd9']['read_at'], '2026-12-02T10:00:00Z')
        self.assertEqual(got['wd0']['read_at'], '2026-12-01T05:00:00Z')
        self.assertEqual(got['wd5.wd1/Careers']['read_at'], '2026-11-30T05:00:00.000Z')
        self.assertEqual(newest, '2026-12-02T10:00:00Z')
        self.assertEqual({k: info[k] for k in ('fresh', 'carried', 'dropped_too_old', 'dropped_no_jobs')},
                         {'fresh': 2, 'carried': 3, 'dropped_too_old': 1, 'dropped_no_jobs': 1})
        self.assertEqual(info['oldest_h'], 55.0)
        # Workable is still merged as a whole.
        self.assertEqual(len(parts['workable'][0]), 3)

    def test_a_run_without_any_workday_site_keeps_the_young_ones(self):
        new = os.path.join(self.d, 'n2.gz')
        write(new, [('workable', f'w{i}') for i in range(3)], {'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'by_ats': {}})
        parts, fresh, kept, _ = m.merge(m.read(new), m.read(self.old), min_boards=3, now=NOW, per_board=('workday',), max_board_age_h=60)
        self.assertEqual((fresh, kept), (['workable'], ['workday']))
        self.assertEqual(len(parts['workday'][0]), 5)  # wd0..wd3 (31 h) + wd5 (55 h); wd4 too old
        self.assertEqual(parts['workday'][1], '2026-12-01T05:00:00Z')

    def test_main_writes_the_file_summary_and_last_read(self):
        out = os.path.join(self.d, 'out.gz')
        last = os.path.join(self.d, 'last.json')
        import contextlib, io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = m.main(['--new', self.new, '--old', self.old, '--out', out, '--min-boards', '3', '--per-board', 'workday',
                         '--max-board-age-h', '100000', '--last-read-out', last])
        self.assertEqual(rc, 0)
        summary = json.loads(buf.getvalue())
        self.assertEqual(summary['per_board']['workday']['fresh'], 2)
        self.assertEqual(summary['by_ats']['workday']['boards'], 6)
        by, end = m.read(out)
        self.assertEqual(len(by['workday']), 6)
        self.assertEqual(end['built_at_by_ats']['workday'], '2026-12-02T10:00:00Z')
        lr = json.load(open(last))
        self.assertEqual(lr['workday:wd1'], '2026-12-02T09:30:00.000Z')
        self.assertEqual(lr['workday:wd4'], '2026-11-24T05:00:00Z')
        self.assertNotIn('workable:w0', lr)


class DepthTest(unittest.TestCase):
    """No shallower overwrite (2026-12-14): a cut-short read does not replace a deeper stored copy."""

    @staticmethod
    def line(tok, n, read_at, full=None, tag='j'):
        o = {'read_at': read_at}
        if full is not None:
            o['full'] = full
        o.update({'board': {'ats': 'workday', 'token': tok}, 'name': tok, 'jobs': [{'job_id': f'{tag}{i}'} for i in range(n)]})
        return json.dumps(o)

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.old = os.path.join(self.d, 'old.gz')
        self.new = os.path.join(self.d, 'new.gz')
        L = self.line
        with gzip.open(self.old, 'wt') as f:
            f.write(L('deep', 5, '2026-12-01T05:00:00Z', True, 'old') + '\n')      # stored full read, 31 h old
            f.write(L('shallow', 2, '2026-12-01T05:00:00Z', False, 'old') + '\n')  # stored cut short
            f.write(L('shrunk', 5, '2026-12-01T05:00:00Z', True, 'old') + '\n')    # the site really got smaller
            f.write(L('unmarked', 5, '2026-12-01T05:00:00Z', None, 'old') + '\n')  # fresh line from older code
            f.write(L('expired', 5, '2026-11-20T05:00:00Z', True, 'old') + '\n')   # deeper, but too old to keep
            f.write(L('other', 1, '2026-12-01T05:00:00Z', True, 'old') + '\n')     # not read today
            f.write(json.dumps({'_end': True, 'built_at': '2026-12-01T05:00:00Z', 'by_ats': {}}) + '\n')
        with gzip.open(self.new, 'wt') as f:
            f.write(L('deep', 3, '2026-12-02T09:00:00Z', False, 'new') + '\n')     # cut short and shallower -> old copy stays
            f.write(L('shallow', 4, '2026-12-02T09:00:00Z', False, 'new') + '\n')  # cut short but deeper -> replaces
            f.write(L('shrunk', 3, '2026-12-02T09:00:00Z', True, 'new') + '\n')    # full read, fewer jobs -> replaces
            f.write(L('unmarked', 3, '2026-12-02T09:00:00Z', None, 'new') + '\n')  # no mark -> replaces, as before
            f.write(L('expired', 3, '2026-12-02T09:00:00Z', False, 'new') + '\n')  # stored copy too old -> replaces
            f.write(L('first', 2, '2026-12-02T09:00:00Z', False, 'new') + '\n')    # no stored copy -> taken
            f.write(json.dumps({'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'by_ats': {}}) + '\n')

    def test_full_mark(self):
        self.assertIs(m.full_mark(self.line('a', 1, '2026-12-02T09:00:00Z', True)), True)
        self.assertIs(m.full_mark(self.line('a', 1, '2026-12-02T09:00:00Z', False)), False)
        self.assertIsNone(m.full_mark(self.line('a', 1, '2026-12-02T09:00:00Z')))
        self.assertIsNone(m.full_mark('{"board":{"ats":"workday","token":"a"},"name":"\\"full\\": false","jobs":[]}'))
        # the same key order as build_index.mjs writes (JSON.stringify, no spaces)
        self.assertIs(m.full_mark('{"read_at":"2026-12-02T09:00:00.000Z","full":false,"board":{"ats":"workday","token":"a"},"name":"a","jobs":[]}'), False)

    def test_a_cut_short_read_does_not_replace_a_deeper_stored_copy(self):
        parts, fresh, _, _ = m.merge(m.read(self.new), m.read(self.old), min_boards=3, now=NOW, per_board=('workday',), max_board_age_h=168)
        lines, _, info = parts['workday']
        got = {}
        for raw in lines:
            o = json.loads(raw)
            got[o['board']['token']] = (o['read_at'], len(o['jobs']), o['jobs'][0]['job_id'][:3])
        self.assertEqual(got['deep'], ('2026-12-01T05:00:00Z', 5, 'old'))     # the deeper copy, with its own read time
        self.assertEqual(got['shallow'], ('2026-12-02T09:00:00Z', 4, 'new'))
        self.assertEqual(got['shrunk'], ('2026-12-02T09:00:00Z', 3, 'new'))
        self.assertEqual(got['unmarked'], ('2026-12-02T09:00:00Z', 3, 'new'))
        self.assertEqual(got['expired'], ('2026-12-02T09:00:00Z', 3, 'new'))
        self.assertEqual(got['first'], ('2026-12-02T09:00:00Z', 2, 'new'))
        self.assertEqual(got['other'], ('2026-12-01T05:00:00Z', 1, 'old'))
        self.assertEqual(len(lines), 7)                                         # no site twice
        self.assertEqual((info['fresh'], info['kept_deeper'], info['carried']), (5, 1, 1))
        self.assertEqual(info['attempts'], {'deep': '2026-12-02T09:00:00Z'})
        self.assertEqual(fresh, ['workday'])

    def run_main(self, last_in, tried):
        import contextlib, io
        with gzip.open(self.new, 'rt') as f:
            rows = f.read().splitlines()
        end = {'_end': True, 'built_at': '2026-12-02T10:00:00Z', 'by_ats': {'workday': {'refused_answers': 7}}, 'tried': tried}
        with gzip.open(self.new, 'wt') as f:
            f.write('\n'.join(rows[:-1] + [json.dumps(end)]) + '\n')
        out, last = os.path.join(self.d, 'out.gz'), os.path.join(self.d, 'last.json')
        if last_in is not None:
            with open(last, 'w') as f:
                json.dump(last_in, f)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = m.main(['--new', self.new, '--old', self.old, '--out', out, '--min-boards', '3', '--per-board', 'workday',
                         '--max-board-age-h', '100000', '--last-read-in', last, '--last-read-out', last])
        self.assertEqual(rc, 0)
        with open(last) as f:
            return json.loads(buf.getvalue()), json.load(f), m.read(out)[0]

    def test_last_read_out_names_todays_attempt_and_keeps_the_deeper_copy(self):
        summary, lr, by = self.run_main(None, {})
        self.assertEqual(summary['per_board']['workday']['kept_deeper'], 2)   # deep + expired (no age limit in this call)
        self.assertEqual(summary['new_refused_answers'], 7)
        self.assertNotIn('attempts', summary['per_board']['workday'])
        self.assertEqual(lr['workday:deep'], '2026-12-02T09:00:00Z')            # today's attempt: not first in line again
        deep = [json.loads(r) for r in by['workday'] if '"deep"' in r][0]       # the kept line is written unchanged
        self.assertEqual((deep['full'], len(deep['jobs']), deep['read_at']), (True, 5, '2026-12-01T05:00:00Z'))

    def test_tried_sites_are_carried_until_they_are_stored(self):
        before = {'workday:other': '2026-12-01T05:00:00Z', '_tried': {
            'workday:blocked': '2026-12-01T09:00:00Z', 'workday:first': '2026-12-01T09:00:00Z', 'workday:again': '2026-12-01T09:00:00Z'}}
        _, lr, _ = self.run_main(before, {'workday:again': '2026-12-02T09:30:00.000Z', 'workday:other': '2026-12-02T09:31:00.000Z'})
        self.assertEqual(lr['_tried'], {
            'workday:blocked': '2026-12-01T09:00:00Z',      # refused yesterday, not reached today
            'workday:again': '2026-12-02T09:30:00.000Z',    # refused again today
            'workday:other': '2026-12-02T09:31:00.000Z'})   # stored copy kept, but refused today: to the back of the line
        self.assertEqual(lr['workday:other'], '2026-12-01T05:00:00Z')  # 'first' was stored today and left the list


if __name__ == '__main__':
    unittest.main()
