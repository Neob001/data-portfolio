// Preloaded by icims_gate.test.mjs (node --import): every request of the builder is answered here, nothing reaches the
// network. Each request is logged as "<redirect mode> <url>". Portals are careers-<name>.icims.com and serve the golden
// pages of careers-hhsys (two list pages, four jobs) under their own host; every job page carries made-up contact
// fields. FAKE_ICIMS: ok | 403 (every answer) | pages403 (job pages only) | list503 | redirect (lists answer 302 to the
// sign-in page) | closed (every job page 410).
import { appendFileSync, readFileSync } from 'node:fs';

const G = JSON.parse(readFileSync(new URL('../../../actors/ats-jobs-feed/golden/icims_portals.json', import.meta.url), 'utf8'));
const MODE = process.env.FAKE_ICIMS;
const PERSON = { applicationContact: { '@type': 'ContactPoint', name: 'Zyxwina Testperson', email: 'zyxwina.testperson@example.com', telephone: '+1 555 010 0199' },
  author: { '@type': 'Person', name: 'Quortlan Madeupname' } };

function jobPage(host, id) {
  const ld = JSON.parse(G.hcisystems.job_pages['3157'].match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  Object.assign(ld, PERSON, { url: `https://${host}/jobs/${id}/x/job` });
  ld.description += '<p>Recruiter: Zyxwina Testperson, zyxwina.testperson@example.com, (555) 010-0199.</p>';
  return `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><div class="iCIMS_MainWrapper iCIMS_JobPage"></div></body></html>`;
}

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  appendFileSync(process.env.FAKE_ICIMS_LOG, `${init.redirect || 'follow'} ${url}\n`);
  if (!u.hostname.endsWith('.icims.com')) return new Response('', { status: 404 });
  if (MODE === '403') return new Response('denied', { status: 403 });
  if (u.pathname === '/robots.txt') return new Response(G.robots_txt, { status: 200, headers: { 'content-type': 'text/plain' } });
  const html = (body, status = 200) => new Response(body.replaceAll('careers-hhsys.icims.com', u.hostname), { status, headers: { 'content-type': 'text/html;charset=UTF-8' } });
  if (u.pathname === '/jobs/search') {
    if (MODE === 'list503') return new Response('down', { status: 503 });
    if (MODE === 'redirect') return new Response('', { status: 302, headers: { location: `https://${u.hostname}/jobs/login` } });
    return html(G.hhsys.pages[Number(u.searchParams.get('pr'))] ?? G.empty_page);
  }
  const id = u.pathname.match(/^\/jobs\/(\d+)\/[^/]+\/job$/)?.[1];
  if (!id) return new Response('not found', { status: 404 });
  if (MODE === 'pages403') return new Response('denied', { status: 403 });
  if (MODE === 'closed') return new Response('gone', { status: 410 });
  return html(jobPage(u.hostname, id));
};
