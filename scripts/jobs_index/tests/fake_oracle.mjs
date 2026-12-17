// Preloaded by oracle_gate.test.mjs (node --import): every request of the builder is answered here, nothing reaches the
// network. FAKE_ORACLE=ok: pods serve the golden list, all with made-up contact fields; FAKE_ORACLE=403: every pod refuses.
import { appendFileSync, readFileSync } from 'node:fs';

const golden = JSON.parse(readFileSync(new URL('../../../actors/ats-jobs-feed/golden/oracle_sites.json', import.meta.url), 'utf8')).sites[0];
const PERSON = { ExternalContactName: 'Zyxwina Testperson', ExternalContactEmail: 'zyxwina.testperson@example.com', HiringManager: 'Quortlan Madeupname' };
const search = golden.list.items[0];
const body = JSON.stringify({ items: [{ TotalJobsCount: 3, ...PERSON, requisitionList: search.requisitionList.map((j) => ({ ...j, ...PERSON })) }] });

globalThis.fetch = async (url) => {
  appendFileSync(process.env.FAKE_ORACLE_LOG, `${url}\n`);
  if (process.env.FAKE_ORACLE === '403') return new Response('denied', { status: 403 });
  if (String(url).endsWith('/robots.txt')) return new Response('', { status: 404 });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};
