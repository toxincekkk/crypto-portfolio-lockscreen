import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker, { PortfolioStore } from '../src/worker.mjs';
import { buildPortfolio, normalizeBalances, normalizeCurrencies, normalizeMarket, referencePrices } from '../src/portfolio.mjs';
import { makeSignedHeaders, Revolut } from '../src/revolut.mjs';
import { prepareIphoneScript } from '../scripts/prepare-iphone.mjs';

const now = Date.now();
const widgetToken = 'a'.repeat(64);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { REVOLUT_API_KEY: 'test', REVOLUT_PRIVATE_KEY: pem, WIDGET_ACCESS_TOKEN: widgetToken };
const btc = { currency: 'BTC', available: '0.002', reserved: '0.001', staked: '0.002', total: '0.005' };
const ticker = (symbol, bid, ask, region = 'EEA') => ({ symbol, bid, ask, region });
const marketPayload = timestamp => ({ data: [ticker('BTC/EUR', '66990', '67010'), ticker('ETH/EUR', '1999', '2001'), ticker('DEMO/EUR', '0.001', '0.001'), ticker('BTC/EUR', '1', '1', 'UK')], metadata: { timestamp } });
const currencies = { BTC: 'crypto', ETH: 'crypto', DEMO: 'crypto', EUR: 'fiat' };
const catalogPayload = Object.fromEntries(Object.entries(currencies).map(([code, asset_type]) => [code, { asset_type }]));
const references = referencePrices('{"BTC":{"quantity":"0.005","price":"60000"}}');
const calculate = (rows, excluded) => buildPortfolio(normalizeBalances(rows), normalizeMarket(marketPayload(now), now), currencies, references, now, excluded);

test('raw Ed25519 signature uses the documented method, path and encoded query', async () => {
  const url = new URL('https://revx.revolut.com/api/1.0/trades/private/BTC-EUR?limit=100&cursor=x%3D%3D');
  const timestamp = 1783616701644;
  const result = await makeSignedHeaders(url, timestamp, 'fixture', pem);
  const bytes = Buffer.from(result['X-Revx-Signature'], 'base64');
  assert.equal(bytes.length, 64);
  assert.equal(result['X-Revx-Timestamp'], String(timestamp));
  assert.equal(result['X-Revx-API-Key'], 'fixture');
  assert.ok(verify(null, Buffer.from(`${timestamp}GET/api/1.0/trades/private/BTC-EURlimit=100&cursor=x%3D%3D`), publicKey, bytes));
  assert.equal(verify(null, Buffer.from(`${timestamp}GET/api/1.0/trades/private/BTC-EUR?limit=100&cursor=x==`), publicKey, bytes), false);
});

test('Revolut client signs only fixed read routes and rejects redirects', async () => {
  const calls = [];
  const client = new Revolut(env, async (url, options) => {
    calls.push({ url, options });
    return Response.json([]);
  }, () => now);
  await client.balances();
  await client.tickers();
  await client.trades('BTC', 'EUR', 7, 'a==');
  await client.transactions('BTC', 7, null);
  assert.deepEqual(calls.map(call => call.url.pathname), ['/api/1.0/balances', '/api/1.0/public/tickers', '/api/1.0/trades/private/BTC-EUR', '/api/1.0/transactions']);
  assert.ok(calls.every(call => call.options.method === 'GET' && call.options.redirect === 'error' && call.options.cache === 'no-store'));
  assert.equal(calls[1].options.headers['X-Revx-API-Key'], undefined);
  assert.match(calls[2].url.search, /cursor=a%3D%3D$/);
  assert.throws(() => client.trades('../orders', 'EUR', 7, null), /invalid_symbol/);
});

test('staked and reserved units count once; fiat, excluded symbols, and sub-cent value are omitted', () => {
  const p = calculate([btc, { currency: 'EUR', total: '800' }, { currency: 'DEMO', total: '20000' }, { currency: 'ETH', total: '0.000004' }], new Set(['DEMO']));
  assert.deepEqual(p.assets.map(a => a.symbol), ['BTC']);
  assert.equal(p.assets[0].quantity, 0.005);
  assert.equal(p.totalValue, 335);
  assert.equal(p.totalCost, 300);
  assert.equal(p.profitLoss, 35);
  assert.ok(Math.abs(p.profitLossPercent - (35 / 300 * 100)) < 1e-12);
  assert.equal(p.assets[0].allocationPercent, 100);
});

test('a change without a reconciled cost still leaves unverified entry cost blank', () => {
  const p = calculate([{ ...btc, total: '0.006' }, { currency: 'ETH', total: '0.01' }]);
  assert.equal(p.totalValue, 422);
  assert.deepEqual(p.assets.map(a => a.symbol), ['BTC', 'ETH']);
  assert.equal(p.assets[0].averageEntryPrice, null);
  assert.equal(p.assets[0].referenceEntryPrice, 60000);
  assert.equal(p.totalCost, null);
  assert.equal(p.profitLoss, null);
  assert.equal(p.costBasisComplete, false);
});

test('unpriced crypto makes the total incomplete instead of misleadingly zero', () => {
  const p = calculate([btc, { currency: 'NEW', total: '2' }]);
  assert.equal(p.totalValue, null);
  assert.equal(p.pricedValue, 335);
  assert.deepEqual(p.unresolvedSymbols, ['NEW']);
  assert.equal(p.empty, false);
});

test('an actual empty portfolio returns zero while damaged or stale payloads are rejected', () => {
  assert.equal(calculate([]).totalValue, 0);
  assert.equal(calculate([]).empty, true);
  assert.throws(() => normalizeBalances({ data: [] }), /malformed_balances/);
  assert.throws(() => normalizeBalances([btc, btc]), /malformed_balances/);
  assert.throws(() => normalizeBalances([{ currency: 'BTC', total: 'not decimal' }]), /malformed_balances/);
  assert.throws(() => normalizeMarket(marketPayload(now - 360000), now), /stale_upstream_prices/);
  assert.throws(() => normalizeCurrencies({ foo: 'bar' }), /malformed_currency_catalog/);
});

test('private routes fail closed, history filters are bounded, and only GET is allowed', async () => {
  let called = 0;
  const bindings = { ...env, PORTFOLIO: { getByName: () => ({ fetch() { called++; return new Response('ok'); } }) } };
  const invoke = (path, token, method = 'GET') => worker.fetch(new Request(`https://test.workers.dev${path}`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} }), bindings);
  assert.equal((await invoke('/health')).status, 200);
  for (const route of ['/portfolio', '/history', '/market', '/diagnostics']) {
    const response = await invoke(route);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
  }
  assert.equal((await invoke('/portfolio', 'c'.repeat(64))).status, 401);
  assert.equal((await invoke('/portfolio', widgetToken, 'POST')).status, 405);
  assert.equal((await invoke('/refresh', widgetToken)).status, 404);
  assert.equal((await invoke('/history?transactions=BTC&trades=BTC', widgetToken)).status, 400);
  assert.equal((await invoke('/history?hours=1', widgetToken)).status, 400);
  assert.equal((await invoke('/portfolio?token=forbidden', widgetToken)).status, 400);
  assert.equal((await invoke('/portfolio?symbol=BTC', widgetToken)).status, 200);
  assert.equal(called, 1);
});

function storageFixture() {
  const db = new DatabaseSync(':memory:');
  const kv = new Map();
  return {
    kv,
    transactionSync(callback) {
      db.exec('BEGIN');
      try { const result = callback(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    sql: { exec(statement, ...params) {
      const stmt = db.prepare(statement);
      const rows = stmt.columns().length ? stmt.all(...params) : (stmt.run(...params), []);
      return { toArray: () => rows, one: () => rows[0] };
    } },
    get: async key => kv.get(key), put: async (key, value) => kv.set(key, value),
  };
}

test('Revolut refresh reconciles sales and EUR buys across pages and advances the stored cost', async () => {
  const storage = storageFixture();
  const anchor = Date.now() - 3_600_000;
  const config = { ...env, PORTFOLIO_REFERENCE: '{"BTC":{"quantity":"10","price":"100"}}',
    PORTFOLIO_REFERENCE_AT: new Date(anchor).toISOString() };
  const store = new PortfolioStore({ storage }, config);
  let quantity = '8', ethQuantity = '1';
  const leg = (currency, amount) => ({ currency, amount, account: { type: 'revolut_x' } });
  const transaction = (id, type, time, source, destination) => ({
    id, type, created_date: time, processed_date: time, status: 'completed', source, destination,
  });
  const sell = transaction('sale', 'sell', anchor + 100, leg('BTC', '4'), leg('EUR', '600'));
  const buy = transaction('buy', 'buy', anchor + 200, leg('EUR', '400'), leg('BTC', '2'));
  const firstEth = transaction('new', 'buy', anchor + 300, leg('EUR', '900'), leg('ETH', '1'));
  let movements = [firstEth, buy];
  let historyStatus = 200, historyCalls = 0;
  store.revolut = new Revolut(config, async url => {
    if (url.pathname.endsWith('/balances')) {
      return Response.json([{ currency: 'BTC', total: quantity }, { currency: 'ETH', total: ethQuantity }]);
    }
    if (url.pathname.endsWith('/transactions')) {
      historyCalls++;
      if (historyStatus !== 200) return new Response('', { status: historyStatus, headers: { 'Retry-After': '750000' } });
      if (url.searchParams.has('cursor')) return Response.json({ data: [buy, sell], metadata: {} });
      return Response.json({ data: movements, metadata: { next_cursor: 'page2' } });
    }
    return Response.json(url.pathname.endsWith('/tickers') ? marketPayload(Date.now()) : catalogPayload);
  });
  const refresh = async () => {
    const cached = storage.kv.get('portfolio');
    if (cached) storage.kv.set('portfolio', { ...cached, expires: 0 });
    return (await store.fetch(new Request('https://portfolio.internal/portfolio'))).json();
  };
  const first = await refresh();
  assert.equal(first.costBasisComplete, true);
  assert.equal(first.totalCost, 1900);
  assert.equal(first.assets.find(a => a.symbol === 'BTC').averageEntryPrice, 125);
  assert.equal(first.assets.find(a => a.symbol === 'ETH').averageEntryPrice, 900);
  assert.equal(first.assets[0].costBasisSource, 'revolut_transactions');
  assert.equal('basis' in first, false);
  assert.equal(historyCalls, 2);

  const firstSync = storage.kv.get('portfolio').value.basis.BTC.asOf;
  movements = [
    transaction('second-buy', 'buy', firstSync + 2, leg('EUR', '200'), leg('BTC', '1')),
    transaction('second-sale', 'sell', firstSync + 1, leg('BTC', '1'), leg('EUR', '300')),
    ...movements,
  ];
  await new Promise(resolve => setTimeout(resolve, 10));
  const sameQuantity = await refresh();
  assert.equal(sameQuantity.assets[0].quantity, 8);
  assert.equal(sameQuantity.assets[0].averageEntryPrice, 134.375);
  assert.equal(sameQuantity.totalCost, 1975);
  assert.equal((await refresh()).totalCost, 1975);

  historyStatus = 429;
  quantity = '9';
  const afterError = await refresh();
  assert.equal(afterError.totalValue, 605000);
  assert.equal(afterError.stale, false);
  assert.equal(afterError.costBasisComplete, false);
  assert.equal(storage.kv.get('portfolio').value.basis.BTC.cost, 1075n * 10n ** 18n);
  const callsAtError = historyCalls;
  await refresh();
  assert.equal(historyCalls, callsAtError);
});

test('Revolut entry cost stays unavailable after an unexplained deposit until the position is closed and reopened', async () => {
  const storage = storageFixture();
  const store = new PortfolioStore({ storage }, env);
  const time = Date.now() - 500;
  const leg = (currency, amount) => ({ currency, amount, account: { type: 'revolut_x' } });
  const deposit = { id: 'deposit', type: 'receive', status: 'completed', created_date: time,
    destination: leg('ETH', '2') };
  let rows = [deposit], quantity = '2';
  store.revolut = new Revolut(env, async url => {
    if (url.pathname.endsWith('/balances')) return Response.json([{ currency: 'ETH', total: quantity }]);
    if (url.pathname.endsWith('/transactions')) return Response.json({ data: rows, metadata: {} });
    return Response.json(url.pathname.endsWith('/tickers') ? marketPayload(Date.now()) : catalogPayload);
  });
  const endpoint = () => store.fetch(new Request('https://portfolio.internal/portfolio'));
  const unknown = await (await endpoint()).json();
  assert.equal(unknown.totalValue, 4000);
  assert.equal(unknown.totalCost, null);
  assert.equal(unknown.costBasisComplete, false);
  rows = [
    { id: 'reopened', type: 'buy', status: 'completed', created_date: time + 2, source: leg('EUR', '700'), destination: leg('ETH', '1') },
    { id: 'closed', type: 'sell', status: 'completed', created_date: time + 1, source: leg('ETH', '2'), destination: leg('EUR', '1500') },
    deposit,
  ];
  quantity = '1';
  storage.kv.set('portfolio', { ...storage.kv.get('portfolio'), expires: 0 });
  const recovered = await (await endpoint()).json();
  assert.equal(recovered.totalCost, 700);
  assert.equal(recovered.costBasisComplete, true);
});

test('the prepared iPhone script enrolls one device with a two-hour ticket and permits a retry', async () => {
  const store = new PortfolioStore({ storage: storageFixture() }, env);
  const bindings = { ...env, PORTFOLIO: { getByName: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) } };
  const template = await readFile(new URL('../Crypto_Portfolio_V16.js', import.meta.url), 'utf8');
  const issuedAt = Date.now();
  const origin = 'https://test.workers.dev';
  const prepared = prepareIphoneScript(template, `${origin}/`, widgetToken, issuedAt);
  const ticketFrom = script => /^const SETUP_TICKET = '([^']+)';$/m.exec(script)[1];
  assert.ok(prepared.script.includes(`const DEFAULT_ORIGIN = "${origin}";`));
  assert.ok(!prepared.script.includes(widgetToken));
  assert.equal(prepared.expiresAt.getTime(), Math.floor(issuedAt / 1000) * 1000 + 7_200_000);
  assert.throws(() => prepareIphoneScript(template, `${origin}/portfolio`, widgetToken), /Worker origin/);
  assert.throws(() => prepareIphoneScript(template, origin, 'short'), /64 lowercase/);
  const call = (ticket, device, method = 'POST') => worker.fetch(new Request('https://test.workers.dev/widget-setup', {
    method, headers: { Authorization: `Bearer ${ticket}`, 'X-Widget-Device': device },
  }), bindings);
  const ticket = ticketFrom(prepared.script), device = randomUUID();
  assert.equal((await call(ticket, device, 'GET')).status, 405);
  assert.equal((await call(widgetToken, device)).status, 401);
  const expired = prepareIphoneScript(template, origin, widgetToken, issuedAt - 7_220_000);
  assert.equal((await call(ticketFrom(expired.script), device)).status, 410);
  const forged = ticket.slice(0, -1) + (ticket.endsWith('0') ? '1' : '0');
  assert.equal((await call(forged, device)).status, 401);
  const accepted = await call(ticket, device);
  assert.deepEqual(await accepted.json(), { token: widgetToken });
  assert.match(accepted.headers.get('Cache-Control'), /no-store/);
  assert.equal((await call(ticket, device)).status, 200);
  assert.equal((await call(ticket, randomUUID())).status, 409);
});

test('outage, malformed data and rate limits keep the last valid portfolio and do not write zero', async () => {
  const storage = storageFixture();
  const store = new PortfolioStore({ storage }, env);
  let outcome = 'ok', balanceCalls = 0;
  store.revolut = new Revolut(env, async url => {
    if (url.pathname.endsWith('/balances')) {
      balanceCalls++;
      if (outcome === 'outage') throw new TypeError('network failure');
      if (outcome === 'malformed') return Response.json({ data: [] });
      if (outcome === 'rate') return new Response('', { status: 429, headers: { 'Retry-After': '75000' } });
      return Response.json([btc]);
    }
    return Response.json(url.pathname.endsWith('/tickers') ? marketPayload(Date.now()) : catalogPayload);
  });
  const endpoint = () => store.fetch(new Request('https://portfolio.internal/portfolio'));
  const fresh = await (await endpoint()).json();
  assert.equal(fresh.totalValue, 335);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.history.length, 1);
  for (const [mode, reason] of [['outage', 'revolut_unreachable'], ['malformed', 'malformed_balances'], ['rate', 'revolut_rate_limited']]) {
    storage.kv.set('portfolio', { ...storage.kv.get('portfolio'), expires: 0, retryAt: 0 });
    outcome = mode;
    const p = await (await endpoint()).json();
    assert.equal(p.totalValue, 335);
    assert.equal(p.stale, true);
    assert.equal(p.staleReason, reason);
    assert.equal(p.history.length, 1);
  }
  assert.equal(balanceCalls, 4);
  assert.equal((await (await endpoint()).json()).stale, true);
  assert.equal(balanceCalls, 4, 'rate-limit backoff suppresses repeated upstream reads');
});

test('no prior snapshot and missing Revolut credentials return a 503 without balances', async () => {
  const store = new PortfolioStore({ storage: storageFixture() }, {});
  const response = await store.fetch(new Request('https://portfolio.internal/portfolio'));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'revolut_not_configured' });
});
