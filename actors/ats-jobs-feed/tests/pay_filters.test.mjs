// Pay, hybrid and exclude-company filters (filters.js): pure, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeInput, compileSearch, filterIdentity, yearlyPay, REMOTE_MODES, PERIODS_PER_YEAR } from '../src/core/filters.js';

const job = (o = {}) => ({
  job_id: 'greenhouse:acme:1', ats: 'greenhouse', company_board: 'acme', company_name: 'Acme', title: 'Data Engineer',
  department: null, team: null, employment_type: 'full_time', workplace_type: 'unknown', remote: null, locations: ['Berlin'],
  country_codes: ['DE'], posted_at: '2026-12-28T10:00:00.000Z', salary_min: null, salary_max: null, salary_currency: null,
  salary_period: null, ...o,
});
const matches = (input, j) => compileSearch(normalizeInput(input))(job(j), Date.parse('2026-12-29T00:00:00Z')) !== null;

test('yearlyPay: top of the range, bottom when there is no top, converted to a year; null without pay', () => {
  assert.equal(yearlyPay(job()), null);
  assert.equal(yearlyPay(job({ salary_min: 90000, salary_max: 120000, salary_period: 'year' })), 120000);
  assert.equal(yearlyPay(job({ salary_min: 90000, salary_period: 'year' })), 90000);
  assert.equal(yearlyPay(job({ salary_max: 70000 })), 70000, 'no period reads as yearly');
  assert.equal(yearlyPay(job({ salary_min: 24, salary_max: 27, salary_period: 'hour' })), 27 * 2080);
  assert.equal(yearlyPay(job({ salary_max: 5000, salary_period: 'month' })), 60000);
  assert.equal(yearlyPay(job({ salary_max: 1000, salary_period: 'week' })), 52000);
  assert.equal(yearlyPay(job({ salary_max: 300, salary_period: 'day' })), 78000);
  assert.deepEqual(PERIODS_PER_YEAR, { year: 1, month: 12, week: 52, day: 260, hour: 2080 });
});

test('hasSalary: only jobs with pay published as data; off by default', () => {
  assert.ok(matches({}, {}), 'no filter: a job without pay stays');
  assert.ok(!matches({ hasSalary: true }, {}));
  assert.ok(matches({ hasSalary: true }, { salary_min: 50000, salary_period: 'year', salary_currency: 'EUR' }));
  assert.ok(matches({ hasSalary: true }, { salary_max: 30, salary_period: 'hour', salary_currency: 'USD' }));
  assert.ok(matches({ hasSalary: false }, {}));
});

test('minSalary: yearly amount in the job\'s own currency, top of range compared; implies published pay', () => {
  const usd = { salary_min: 90000, salary_max: 120000, salary_period: 'year', salary_currency: 'USD' };
  assert.ok(matches({ minSalary: 100000 }, usd), 'top of the range reaches it');
  assert.ok(matches({ minSalary: 120000 }, usd), 'equal counts');
  assert.ok(!matches({ minSalary: 120001 }, usd));
  assert.ok(!matches({ minSalary: 1 }, {}), 'a job without pay is left out');
  assert.ok(matches({ minSalary: 50000 }, { salary_min: 24, salary_max: 27, salary_period: 'hour', salary_currency: 'USD' }), '27 an hour is 56,160 a year');
  assert.ok(!matches({ minSalary: 60000 }, { salary_min: 24, salary_max: 27, salary_period: 'hour', salary_currency: 'USD' }));
  assert.ok(matches({ minSalary: '100000' }, usd), 'a numeric string is accepted');
  assert.throws(() => normalizeInput({ minSalary: 0 }), /"minSalary" must be a positive number/);
  assert.throws(() => normalizeInput({ minSalary: 'lots' }), /"minSalary" must be a positive number/);
  assert.equal(normalizeInput({ minSalary: '' }).minSalary, null);
  assert.equal(normalizeInput({ minSalary: 5 }).hasSalary, true);
});

test('salaryCurrency: 3-letter code, case-insensitive; implies published pay', () => {
  const eur = { salary_max: 80000, salary_period: 'year', salary_currency: 'EUR' };
  assert.ok(matches({ salaryCurrency: 'eur' }, eur));
  assert.ok(!matches({ salaryCurrency: 'USD' }, eur));
  assert.ok(!matches({ salaryCurrency: 'USD' }, {}), 'no pay: left out');
  assert.ok(!matches({ salaryCurrency: 'USD' }, { salary_max: 80000, salary_period: 'year' }), 'pay without a currency does not pass a currency filter');
  assert.ok(matches({ minSalary: 70000, salaryCurrency: 'EUR' }, eur));
  assert.ok(!matches({ minSalary: 90000, salaryCurrency: 'EUR' }, eur));
  assert.throws(() => normalizeInput({ salaryCurrency: 'dollars' }), /3-letter currency code/);
  assert.equal(normalizeInput({ salaryCurrency: ' ' }).salaryCurrency, null);
});

test('remote: hybrid_only keeps jobs marked hybrid; the other modes are unchanged', () => {
  assert.deepEqual(REMOTE_MODES, ['any', 'remote_only', 'hybrid_only', 'onsite_only']);
  assert.ok(matches({ remote: 'hybrid_only' }, { workplace_type: 'hybrid' }));
  for (const wt of ['remote', 'onsite', 'unknown']) assert.ok(!matches({ remote: 'hybrid_only' }, { workplace_type: wt }), wt);
  assert.ok(matches({ remote: 'remote_only' }, { workplace_type: 'remote' }));
  assert.ok(!matches({ remote: 'remote_only' }, { workplace_type: 'hybrid' }));
  assert.ok(matches({ remote: 'onsite_only' }, { workplace_type: 'hybrid' }), 'onsite_only still only drops remote jobs');
  assert.ok(!matches({ remote: 'onsite_only' }, { workplace_type: 'remote' }));
  assert.throws(() => normalizeInput({ remote: 'sometimes' }), /"remote" must be any, remote_only, hybrid_only or onsite_only \(got sometimes\)/);
});

test('excludeCompanies: matched like companies (name or board token); wins over an include', () => {
  assert.ok(!matches({ excludeCompanies: ['Acme'] }, {}));
  assert.ok(!matches({ excludeCompanies: ['acme'] }, { company_name: 'Acme GmbH' }), 'board token');
  assert.ok(matches({ excludeCompanies: ['Globex'] }, {}));
  assert.ok(!matches({ companies: ['Acme'], excludeCompanies: ['Acme'] }, {}));
  assert.ok(matches({ excludeCompanies: [] }, {}));
  assert.deepEqual(normalizeInput({ excludeCompanies: 'Acme, Globex' }).excludeCompanies, ['Acme', 'Globex']);
});

test('new-since-last-run key: unchanged for inputs that do not use the new filters', () => {
  const base = filterIdentity(normalizeInput({ keywords: ['nurse'], remote: 'remote_only' }));
  for (const k of ['hasSalary', 'minSalary', 'salaryCurrency', 'excludeCompanies']) assert.ok(!(k in base), `${k} absent`);
  assert.deepEqual(Object.keys(base), ['mode', 'boards', 'keywords', 'keywordMatch', 'keywordScope', 'excludeKeywords', 'locations', 'remote', 'companies', 'ats', 'departments', 'employmentTypes', 'postedWithinDays']);
  const used = filterIdentity(normalizeInput({ minSalary: 100000, salaryCurrency: 'usd', excludeCompanies: ['B', 'a'] }));
  assert.equal(used.hasSalary, true);
  assert.equal(used.minSalary, 100000);
  assert.equal(used.salaryCurrency, 'USD');
  assert.deepEqual(used.excludeCompanies, ['a', 'b']);
  assert.notDeepEqual(filterIdentity(normalizeInput({ hasSalary: true })), filterIdentity(normalizeInput({})), 'a pay filter is its own feed');
});

test('input form: the new filters are declared and match the code', () => {
  const props = JSON.parse(readFileSync(new URL('../INPUT_SCHEMA.json', import.meta.url), 'utf8')).properties;
  assert.deepEqual(props.remote.enum, REMOTE_MODES);
  assert.equal(props.remote.enumTitles.length, REMOTE_MODES.length);
  assert.equal(props.hasSalary.type, 'boolean');
  assert.equal(props.hasSalary.default, false);
  assert.equal(props.minSalary.type, 'integer');
  assert.equal(props.salaryCurrency.type, 'string');
  assert.equal(props.excludeCompanies.type, 'array');
  for (const k of ['hasSalary', 'minSalary', 'salaryCurrency', 'excludeCompanies']) assert.ok(!('prefill' in props[k]), `${k} has no prefill: the example run stays as it is`);
});
