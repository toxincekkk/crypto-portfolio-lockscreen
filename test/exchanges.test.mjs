import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { exchangeConfig, extraExchange, storeName } from '../src/exchanges.mjs';
import { buildPortfolio, marketAssetTypes, normalizeBalances } from '../src/portfolio.mjs';

const now = Date.UTC(2026, 11, 5, 12);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const ecPem = privateKey.export({ type: 'sec1', format: 'pem' });
const credentials = (exchange, secret) => exchangeConfig({ EXCHANGE: exchange, EXCHANGE_API_KEY: `${exchange}-test-key`, EXCHANGE_API_SECRET: secret });

function valueFor(adapter, raw, market) {
  return buildPortfolio(normalizeBalances(raw), market, marketAssetTypes(market.pairs), {}, now, new Set(), adapter.config.source);
}

test('exchange setup isolates account stores and preserves legacy Revolut credentials', () => {
  const config = exchangeConfig({ REVOLUT_API_KEY: 'legacy', REVOLUT_PRIVATE_KEY: 'test' });
  assert.equal(config.source, 'Revolut X');
  assert.equal(config.configured, true);
  assert.equal(storeName(config), 'primary');
  assert.match(storeName(credentials('kraken', 'test')), /^exchange:kraken:[0-9a-f]{64}$/);
  assert.notEqual(storeName(credentials('kraken', 'test')), storeName(credentials('coinbase', 'test')));
  const otherAccount = exchangeConfig({ EXCHANGE: 'kraken', EXCHANGE_API_KEY: 'another', EXCHANGE_API_SECRET: 'test' });
  assert.notEqual(storeName(credentials('kraken', 'test')), storeName(otherAccount));
  assert.throws(() => exchangeConfig({ EXCHANGE: 'unsupported' }), /invalid_exchange/);
});

test('Kraken signs only its balance read and merges base and Earn balances without a second count', async () => {
  const secret = Buffer.from('local fixture key').toString('base64');
  const config = credentials('kraken', secret);
  const adapter = extraExchange(config, {
    now: () => now, nonce: () => now * 1000,
    request: async (target, options) => {
      const url = new URL(target);
      assert.equal(url.host, 'api.kraken.com');
      if (url.pathname === '/0/private/Balance') {
        assert.equal(options.method, 'POST');
        const nonce = JSON.parse(options.body).nonce;
        assert.equal(nonce, now * 1000);
        const hash = createHash('sha256').update(`${nonce}${options.body}`).digest();
        const expected = createHmac('sha512', Buffer.from(secret, 'base64')).update(Buffer.concat([Buffer.from(url.pathname), hash])).digest('base64');
        assert.equal(options.headers['API-Key'], config.key);
        assert.equal(options.headers['API-Sign'], expected);
        return Response.json({ error: [], result: { XXBT: '0.003', 'XXBT.F': '0.002', ZEUR: '100' } });
      }
      assert.equal(options.method, undefined);
      if (url.pathname === '/0/public/AssetPairs') return Response.json({ error: [], result: { XXBTZEUR: { base: 'XXBT', quote: 'ZEUR', wsname: 'XBT/EUR', status: 'online' } } });
      assert.equal(url.pathname, '/0/public/Ticker');
      return Response.json({ error: [], result: { XXBTZEUR: { b: ['39990'], a: ['40010'] } } });
    },
  });
  const portfolio = valueFor(adapter, await adapter.balances(), await adapter.market());
  assert.equal(portfolio.source, 'Kraken');
  assert.equal(portfolio.assets[0].quantity, 0.005);
  assert.equal(portfolio.totalValue, 200);
});

test('Coinbase uses a verified ES256 JWT per endpoint, follows cursors and includes holds', async () => {
  const config = credentials('coinbase', ecPem);
  const tokens = [];
  const adapter = extraExchange(config, {
    now: () => now,
    request: async (url, options) => {
      assert.equal(url.host, 'api.coinbase.com');
      const token = options.headers.Authorization.slice('Bearer '.length);
      const [encodedHeader, encodedPayload, signature] = token.split('.');
      const header = JSON.parse(Buffer.from(encodedHeader, 'base64url'));
      const claims = JSON.parse(Buffer.from(encodedPayload, 'base64url'));
      assert.equal(header.alg, 'ES256');
      assert.equal(header.kid, config.key);
      assert.match(header.nonce, /^[0-9a-f]{32}$/);
      assert.equal(claims.sub, config.key);
      assert.equal(claims.iss, 'cdp');
      assert.equal(claims.uri, `GET ${url.host}${url.pathname}`);
      assert.equal(claims.exp - claims.nbf, 120);
      assert.ok(verify('sha256', Buffer.from(`${encodedHeader}.${encodedPayload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
      tokens.push(token);
      if (url.pathname.endsWith('/best_bid_ask')) return Response.json({ pricebooks: [{ product_id: 'BTC-EUR', time: new Date(now).toISOString(), bids: [{ price: '39990' }], asks: [{ price: '40010' }] }] });
      assert.equal(url.pathname, '/api/v3/brokerage/accounts');
      assert.equal(url.searchParams.get('limit'), '250');
      if (url.searchParams.get('cursor') === 'page2') {
        return Response.json({ has_next: false, accounts: [{ uuid: 'b', currency: 'BTC', available_balance: { currency: 'BTC', value: '0.001' } }] });
      }
      return Response.json({ has_next: true, cursor: 'page2', accounts: [{ uuid: 'a', currency: 'BTC', available_balance: { currency: 'BTC', value: '0.002' }, hold: { currency: 'BTC', value: '0.002' } }] });
    },
  });
  const portfolio = valueFor(adapter, await adapter.balances(), await adapter.market());
  assert.equal(new Set(tokens).size, 3);
  assert.equal(portfolio.source, 'Coinbase Advanced');
  assert.equal(portfolio.totalValue, 200);
});

test('Binance signs its Spot account query, includes locked balances, and converts an indirect EUR pair', async () => {
  const config = credentials('binance', 'local fixture secret');
  const adapter = extraExchange(config, {
    now: () => now,
    request: async (target, options) => {
      const url = new URL(target);
      if (url.host === 'api.binance.com') {
        assert.equal(url.pathname, '/api/v3/account');
        assert.equal(options.headers['X-MBX-APIKEY'], config.key);
        const query = `omitZeroBalances=true&timestamp=${now}`;
        const mac = createHmac('sha256', config.secret).update(query).digest('hex');
        assert.equal(url.search, `?${query}&signature=${mac}`);
        return Response.json({ balances: [{ asset: 'BTC', free: '0.003', locked: '0.002' }] });
      }
      assert.equal(url.host, 'data-api.binance.vision');
      if (url.pathname.endsWith('exchangeInfo')) return Response.json({ symbols: [
        { symbol: 'BTCUSDC', baseAsset: 'BTC', quoteAsset: 'USDC' }, { symbol: 'EURUSDC', baseAsset: 'EUR', quoteAsset: 'USDC' },
      ] });
      assert.equal(url.pathname, '/api/v3/ticker/bookTicker');
      return Response.json([{ symbol: 'BTCUSDC', bidPrice: '43990', askPrice: '44010' }, { symbol: 'EURUSDC', bidPrice: '1.1', askPrice: '1.1' }]);
    },
  });
  const portfolio = valueFor(adapter, await adapter.balances(), await adapter.market());
  assert.equal(portfolio.source, 'Binance Spot');
  assert.equal(portfolio.assets[0].priceMethod, 'cross_mid');
  assert.ok(Math.abs(portfolio.totalValue - 200) < 1e-10);
});

test('incomplete Coinbase pages, stale books, and geographic Binance errors fail explicitly', async () => {
  const coinbase = extraExchange(credentials('coinbase', ecPem), {
    now: () => now,
    request: async url => url.pathname.endsWith('/accounts')
      ? Response.json({ has_next: true, accounts: [] })
      : Response.json({ pricebooks: [{ time: new Date(now - 360_000).toISOString() }] }),
  });
  await assert.rejects(coinbase.balances(), /malformed_balances/);
  await assert.rejects(coinbase.market(), /stale_upstream_prices/);
  const binance = extraExchange(credentials('binance', 'test'), { request: async () => new Response(null, { status: 451 }) });
  await assert.rejects(binance.balances(), /exchange_unavailable_in_region/);
});
