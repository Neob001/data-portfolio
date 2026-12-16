"""Tests for the Oracle Recruiting Cloud part of validate_boards.py and discover_boards.py (no network)."""
import json
import os
import unittest

import discover_boards as d
import validate_boards as v

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, '..', '..', 'actors', 'ats-jobs-feed', 'golden', 'oracle_sites.json'), encoding='utf-8') as f:
    PAGE = json.load(f)['sites'][0]['site_page_head']


class OracleTest(unittest.TestCase):
    def setUp(self):
        self._get = v.get
        self.calls = []

    def tearDown(self):
        v.get = self._get

    def check(self, site, page=PAGE, total=129, status=200):
        def get(url, pacer, **kw):
            self.calls.append(url)
            if 'CandidateExperience' in url:
                return status, page
            return 200, {'items': [{'TotalJobsCount': total, 'requisitionList': [{'Id': '1'}]}]}
        v.get = get
        return v.check_oracle({'token': f'eglz.fa.us2/{site}'}, None)

    def test_site_alias_internal_unknown(self):
        r = self.check('cx')
        self.assertEqual((r['token'], r['status'], r['jobs'], r['name']), ('eglz.fa.us2/CX', 200, 129, 'Cottage Health'))
        for url in self.calls:
            self.assertNotRegex(url, r'(?i)contact|manager')
        self.calls.clear()
        # The page names another site number, no number, or an internal site: its job list is never asked for.
        r = self.check('cottage-careers')
        self.assertEqual((r['status'], r['alias_of']), ('alias', 'eglz.fa.us2/CX'))
        self.assertEqual(self.check('CX_9', page='<title>x</title>')['status'], 'no_site')
        self.assertEqual(self.check('CX', page=PAGE.replace('content="Cottage Health"', 'content="Acme Internal Site"'))['status'], 'internal')
        self.assertEqual(self.check('CX', status=403)['status'], 403)
        self.assertFalse([u for u in self.calls if 'hcmRestApi' in u])

    def test_names_as_in_core(self):  # same cases as actors/ats-jobs-feed/tests/oracle.test.mjs
        for site, name in {'Cottage Health': 'Cottage Health', 'Infoblox Careers': 'Infoblox', 'Careers at Heathrow': 'Heathrow',
                           'VMIA External Career Site': 'VMIA', 'Molina Talent Acquisition': 'Molina', 'Johnson &amp; Wales': 'Johnson & Wales',
                           'Howden Career Site 1': 'Howden', 'Careers | BXP': 'BXP', 'Candidate Experience Site - Campus': None, 'Students': None,
                           'Silver Fern Farms External Careers Site - 2022': 'Silver Fern Farms', 'Ria ORC': 'Ria',
                           'External Career Site': None, 'Careers': None, 'CX_1': None, '': None}.items():
            self.assertEqual(v.oracle_company_name(site), name, site)

    def test_unnamed_site_takes_the_customers_name(self):
        def rec(site, name, src):
            return {'ats': 'oracle', 'token': f'abcd.fa.us2/{site}', 'status': 200, 'name': name, 'name_src': src}
        recs = [rec('CX_2001', 'Acme Retail', 'page'), rec('CX_2', 'Acme', 'page'), rec('CX', 'abcd', 'token'),
                {'ats': 'oracle', 'token': 'zzzz.fa.us2/CX', 'status': 200, 'name': 'zzzz', 'name_src': 'token'}]
        v.oracle_sibling_names(recs)
        self.assertEqual([r['name'] for r in recs], ['Acme Retail', 'Acme', 'Acme', 'zzzz'])

    def test_discovery_tokens(self):
        ext = lambda u: d.extract_token('oracle', 'oracle', u)  # noqa: E731
        self.assertEqual(ext('https://eglz.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/15'), 'eglz.fa.us2/CX_1')
        self.assertEqual(ext('https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/requisitions'), 'jpmc.fa/CX_1001')
        for u in ['https://objectstorage.us-ashburn-1.oraclecloud.com/n/a/b/c', 'https://eglz.fa.us2.oraclecloud.com/hcmUI/faces/x',
                  'https://acme-test.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX']:
            self.assertIsNone(ext(u), u)
        # Block boundaries: pods with and without a region are tokens, everything else is one token.
        s = lambda k: d.surt_token(k, 'com,oraclecloud,', 'oracle')  # noqa: E731
        self.assertEqual(s('com,oraclecloud,fa,jpmc)/hcmui/candidateexperience/en/sites/cx_1001/job/1'), d.token_surt('oracle', 'jpmc.fa/CX_1001'))
        self.assertEqual(s('com,oraclecloud,us2,fa,eglz)/hcmui/candidateexperience/sites/cx'), d.token_surt('oracle', 'eglz.fa.us2/CX'))
        self.assertEqual(s('com,oraclecloud,us-ashburn-1,objectstorage)/n/a'), '-')


if __name__ == '__main__':
    unittest.main()
