// Preloaded by paylocity_gate.test.mjs (node --import): every request of the builder is answered here, nothing reaches
// the network. Each request is logged as "<ms> <redirect mode> <url>". Every company GUID serves the golden list page of
// one company (five jobs); job pages are a copy of a real golden page with made-up contact fields and a long text. FAKE_PAYLOCITY:
// ok | 403 (every answer) | list429 | pages403 | pages429 | signin (lists answer 302 to a sign-in page) | gone (lists
// answer 302 to the "job not found" page) | closed (job pages do) | list503 | challenge (lists answer 200 with a page
// that is not a list) | disallow (robots.txt disallows the lists).
import { appendFileSync, readFileSync } from 'node:fs';

const G = JSON.parse(readFileSync(new URL('../../../actors/ats-jobs-feed/golden/paylocity_boards.json', import.meta.url), 'utf8'));
const MODE = process.env.FAKE_PAYLOCITY;
const PERSON = '"applicationContact":{"@type":"ContactPoint","name":"Zyxwina Testperson","email":"zyxwina.testperson@example.com","telephone":"+1 202 555 0147"},'
  + '"author":{"@type":"Person","name":"Quortlan Madeupname"},';
// Every job page: the golden one, with a long paragraph and the job's own marker more than 1,500 characters into the
// text (a description cut at 1,500 characters loses the marker).
const jobPage = (id) => G.hca.job_pages['4099768'].replace('"@type":"JobPosting",', `"@type":"JobPosting",${PERSON}`)
  .replace('"description":"', `"description":"<p>Recruiter: Zyxwina Testperson, zyxwina.testperson@example.com, (202) 555-0147.</p><p>${'Long opening text. '.repeat(120)}</p><p>ENDMARK${id}.</p>`);
// The list page with a recruiter added to the page and to every job.
const listPage = () => G.hca.page.replace('"Jobs":[', '"RecruiterName":"Zyxwina Testperson","Jobs":[').replaceAll('"JobTitle":', '"HiringManager":{"Name":"Quortlan Madeupname","Email":"zyxwina.testperson@example.com"},"JobTitle":');
const html = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const moved = (location) => new Response(null, { status: 302, headers: { location } });

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  appendFileSync(process.env.FAKE_PAYLOCITY_LOG, `${Date.now()} ${init.redirect || 'follow'} ${url}\n`);
  if (u.hostname !== 'recruiting.paylocity.com') return new Response('', { status: 404 });
  if (MODE === '403') return new Response('denied', { status: 403 });
  if (u.pathname === '/robots.txt') {
    return MODE === 'disallow' ? new Response('User-agent: *\nDisallow: /recruiting/jobs/\n', { status: 200, headers: { 'content-type': 'text/plain' } }) : new Response('not found', { status: G.robots_status });
  }
  if (/^\/recruiting\/jobs\/All\/[0-9a-f-]{36}$/.test(u.pathname)) {
    if (MODE === 'list429') return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
    if (MODE === 'list503') return new Response('down', { status: 503 });
    if (MODE === 'signin') return moved('https://access.paylocity.com/SignIn');
    if (MODE === 'gone') return moved(G.gone.location);
    if (MODE === 'challenge') return html('<html><body>Checking your browser before accessing the site.</body></html>');
    return html(listPage());
  }
  if (!/^\/Recruiting\/Jobs\/Details\/\d+$/.test(u.pathname)) return new Response('not found', { status: 404 });
  if (MODE === 'pages403' || MODE === 'pages429') return new Response('denied', { status: Number(MODE.slice(5)) });
  if (MODE === 'closed') return moved(G.gone.location);
  return html(jobPage(u.pathname.split('/').pop()));
};
