import { createHash, createHmac, createPrivateKey, randomBytes } from 'node:crypto';
import { mergeBalances, normalizeMarket } from './portfolio.mjs';
import { SOURCE, SYMBOL, UpstreamError } from './revolut.mjs';

const LABELS = Object.freeze({ revolut: SOURCE, kraken: 'Kraken', coinbase: 'Coinbase Advanced', binance: 'Binance Spot' });
const MARKET_REGION = null;
const NOW = Date.now;
const REQUEST = (url, options) => fetch(url, options);

export function exchangeConfig(env) {
  const id = (env.EXCHANGE || 'revolut').trim().toLowerCase() || 'revolut';
  if (!Object.hasOwn(LABELS, id)) throw new UpstreamError('invalid_exchange');
  const legacy = id === 'revolut' && !env.EXCHANGE_API_KEY?.trim() && !env.EXCHANGE_API_SECRET?.trim();
  const key = (legacy ? env.REVOLUT_API_KEY : env.EXCHANGE_API_KEY)?.trim();
  const secret = (legacy ? env.REVOLUT_PRIVATE_KEY : env.EXCHANGE_API_SECRET)?.trim();
  return { id, source: LABELS[id], key, secret, configured: Boolean(key && secret), legacy };
}

export function storeName(config) {
  if (config.legacy) return 'primary';
  const fingerprint = config.key ? createHash('sha256').update(config.key).digest('hex') : 'unconfigured';
  return `exchange:${config.id}:${fingerprint}`;
}

export function makeKrakenSignature(path, nonce, body, secret) {
  const decoded = Buffer.from(secret, 'base64');
  if (!decoded.length || decoded.toString('base64').replace(/=+$/, '') !== secret.replace(/=+$/, '')) {
    throw new UpstreamError('invalid_signing_key');
  }
  const digest = createHash('sha256').update(String(nonce) + body).digest();
  return createHmac('sha512', decoded).update(path).update(digest).digest('base64');
}

export async function makeCoinbaseJwt(config, url, now) {
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const nbf = Math.floor(now / 1000);
  const header = encode({ alg: 'ES256', kid: config.key, nonce: randomBytes(16).toString('hex') });
  const payload = encode({ iss: 'cdp', sub: config.key, uri: `GET ${url.host}${url.pathname}`, nbf, exp: nbf + 120 });
  const message = `${header}.${payload}`;
  try {
    const pem = config.secret.replace(/\\n/g, '\n');
    const pkcs8 = createPrivateKey(pem).export({ type: 'pkcs8', format: 'der' });
    const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(message));
    return `${message}.${Buffer.from(signature).toString('base64url')}`;
  } catch {
    throw new UpstreamError('invalid_signing_key');
  }
}

export function signBinanceQuery(params, secret) {
  const query = new URLSearchParams(params).toString();
  return `${query}&signature=${createHmac('sha256', secret).update(query).digest('hex')}`;
}

async function exchangeJson(request, url, options = {}) {
  try {
    const response = await request(url, {
      ...options, headers: { Accept: 'application/json', ...options.headers }, redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const status = response.status;
      const retryMs = Math.min(900_000, Math.max(1000, (Number(response.headers.get('Retry-After')) || 60) * 1000));
      if ([418, 429].includes(status)) throw new UpstreamError('exchange_rate_limited', status, retryMs);
      if (status === 451) throw new UpstreamError('exchange_unavailable_in_region', status);
      if ([401, 403].includes(status)) throw new UpstreamError('exchange_access_denied', status);
      throw new UpstreamError('exchange_http_error', status);
    }
    try { return await response.json(); }
    catch { throw new UpstreamError('malformed_exchange_data'); }
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError(['TimeoutError', 'AbortError'].includes(error?.name) ? 'exchange_timeout' : 'exchange_unreachable');
  }
}

function fromTickers(data, now) {
  return normalizeMarket({ data, metadata: { timestamp: now } }, now, MARKET_REGION);
}

function quote(symbol, bid, ask) {
  return { symbol, bid, ask, region: MARKET_REGION };
}

function requireCredentials(config) {
  if (!config.configured) throw new UpstreamError('exchange_not_configured');
}

function krakenResult(payload) {
  if (!Array.isArray(payload?.error)) throw new UpstreamError('malformed_exchange_data');
  if (payload.error.length) {
    const errors = payload.error.join(' ');
    if (/rate limit|throttled/i.test(errors)) throw new UpstreamError('exchange_rate_limited', 429, 60_000);
    if (/key|permission|signature|nonce/i.test(errors)) throw new UpstreamError('exchange_access_denied', 403);
    throw new UpstreamError('exchange_http_error');
  }
  if (!payload.result || typeof payload.result !== 'object' || Array.isArray(payload.result)) throw new UpstreamError('malformed_exchange_data');
  return payload.result;
}

function krakenSymbol(symbol) {
  const base = symbol.replace(/\.(B|F|M|S)$/, '');
  const aliases = { XBT: 'BTC', XXBT: 'BTC', XDG: 'DOGE', XXDG: 'DOGE', XETH: 'ETH', XLTC: 'LTC', XXRP: 'XRP', ZUSD: 'USD', ZEUR: 'EUR', ZGBP: 'GBP', ZJPY: 'JPY', ZCAD: 'CAD', ZCHF: 'CHF', ZAUD: 'AUD' };
  return aliases[base] ?? base;
}

class Kraken {
  constructor(config, { cache, nonce, request, now }) {
    Object.assign(this, { config, cache, nonce, request, now });
  }

  async #pairs() {
    return this.cache('kraken-pairs', async () => {
      const raw = krakenResult(await exchangeJson(this.request, 'https://api.kraken.com/0/public/AssetPairs'));
      const pairs = Object.entries(raw).flatMap(([code, value]) => {
        if (typeof value?.wsname !== 'string' || (value.status && value.status !== 'online')) return [];
        const [base, counter, extra] = value.wsname.split('/');
        if (!base || !counter || extra !== undefined) return [];
        const baseSymbol = krakenSymbol(base), quoteSymbol = krakenSymbol(counter);
        if (!SYMBOL.test(baseSymbol) || !SYMBOL.test(quoteSymbol)) return [];
        return [[code, { pair: `${baseSymbol}-${quoteSymbol}`, base: value.base, baseSymbol, quote: value.quote, quoteSymbol }]];
      });
      if (!pairs.length) throw new UpstreamError('malformed_market_catalog');
      return Object.fromEntries(pairs);
    });
  }

  async balances() {
    requireCredentials(this.config);
    const path = '/0/private/Balance';
    const nonce = this.nonce();
    const body = JSON.stringify({ nonce });
    const signature = makeKrakenSignature(path, nonce, body, this.config.secret);
    const balances = krakenResult(await exchangeJson(this.request, `https://api.kraken.com${path}`, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'API-Key': this.config.key, 'API-Sign': signature },
    }));
    const aliases = new Map();
    for (const pair of Object.values(await this.#pairs())) {
      aliases.set(pair.base, pair.baseSymbol);
      aliases.set(pair.quote, pair.quoteSymbol);
    }
    return mergeBalances(Object.entries(balances).map(([code, value]) => {
      const base = code.replace(/\.(B|F|M|S)$/, '');
      return [aliases.get(base) ?? krakenSymbol(code), value];
    }));
  }

  async market() {
    const [pairs, raw] = await Promise.all([
      this.#pairs(), exchangeJson(this.request, 'https://api.kraken.com/0/public/Ticker'),
    ]);
    const rows = Object.entries(krakenResult(raw)).flatMap(([key, data]) =>
      Object.hasOwn(pairs, key) ? [quote(pairs[key].pair, data?.b?.[0], data?.a?.[0])] : []);
    return fromTickers(rows, this.now());
  }
}

class Coinbase {
  constructor(config, { request, now }) { Object.assign(this, { config, request, now }); }

  async #get(path, params) {
    requireCredentials(this.config);
    const url = new URL(`/api/v3/brokerage/${path}`, 'https://api.coinbase.com');
    if (params) url.search = new URLSearchParams(params).toString();
    const jwt = await makeCoinbaseJwt(this.config, url, this.now());
    return exchangeJson(this.request, url, { headers: { Authorization: `Bearer ${jwt}` } });
  }

  async balances() {
    const rows = [], accounts = new Set(), cursors = new Set();
    let cursor = '';
    for (let page = 0; page < 25; page++) {
      const raw = await this.#get('accounts', { limit: '250', ...(cursor && { cursor }) });
      if (!Array.isArray(raw?.accounts) || typeof raw.has_next !== 'boolean') throw new UpstreamError('malformed_balances');
      for (const account of raw.accounts) {
        if (!account?.uuid || accounts.has(account.uuid) || account.available_balance?.currency !== account.currency ||
            (account.hold && account.hold.currency !== account.currency)) throw new UpstreamError('malformed_balances');
        accounts.add(account.uuid);
        rows.push([account.currency, account.available_balance.value, account.hold?.value ?? '0']);
      }
      if (!raw.has_next) return mergeBalances(rows);
      if (typeof raw.cursor !== 'string' || !raw.cursor || cursors.has(raw.cursor)) throw new UpstreamError('malformed_balances');
      cursor = raw.cursor;
      cursors.add(cursor);
    }
    throw new UpstreamError('incomplete_balances');
  }

  async market() {
    const raw = await this.#get('best_bid_ask');
    const now = this.now();
    if (!Array.isArray(raw?.pricebooks)) throw new UpstreamError('malformed_tickers');
    const rows = raw.pricebooks.flatMap(book => {
      const time = Date.parse(book?.time);
      if (!Number.isFinite(time) || time > now + 60_000 || now - time > 5 * 60_000) return [];
      return [quote(book.product_id, book.bids?.[0]?.price, book.asks?.[0]?.price)];
    });
    if (raw.pricebooks.length && !rows.length) throw new UpstreamError('stale_upstream_prices');
    return fromTickers(rows, now);
  }
}

class Binance {
  constructor(config, { cache, request, now }) { Object.assign(this, { config, cache, request, now }); }

  async balances() {
    requireCredentials(this.config);
    const url = new URL('/api/v3/account', 'https://api.binance.com');
    url.search = signBinanceQuery({ omitZeroBalances: 'true', timestamp: this.now() }, this.config.secret);
    const data = await exchangeJson(this.request, url, { headers: { 'X-MBX-APIKEY': this.config.key } });
    if (!Array.isArray(data?.balances)) throw new UpstreamError('malformed_balances');
    return mergeBalances(data.balances.map(row => [row?.asset, row?.free, row?.locked]));
  }

  async market() {
    const origin = 'https://data-api.binance.vision';
    const [catalog, raw] = await Promise.all([
      this.cache('binance-pairs', async () => {
        const info = await exchangeJson(this.request, `${origin}/api/v3/exchangeInfo?showPermissionSets=false&permissions=SPOT&symbolStatus=TRADING`);
        if (!Array.isArray(info?.symbols)) throw new UpstreamError('malformed_market_catalog');
        const pairs = info.symbols.flatMap(row => typeof row?.symbol === 'string' && SYMBOL.test(row.baseAsset ?? '') && SYMBOL.test(row.quoteAsset ?? '')
          ? [[row.symbol, `${row.baseAsset}-${row.quoteAsset}`]] : []);
        if (!pairs.length) throw new UpstreamError('malformed_market_catalog');
        return Object.fromEntries(pairs);
      }),
      exchangeJson(this.request, `${origin}/api/v3/ticker/bookTicker`),
    ]);
    if (!Array.isArray(raw)) throw new UpstreamError('malformed_tickers');
    const rows = raw.flatMap(data => Object.hasOwn(catalog, data?.symbol)
      ? [quote(catalog[data.symbol], data.bidPrice, data.askPrice)] : []);
    return fromTickers(rows, this.now());
  }
}

export function extraExchange(config, options = {}) {
  const dependencies = { request: REQUEST, now: NOW, cache: (_key, task) => task(), nonce: NOW, ...options };
  switch (config.id) {
    case 'kraken': return new Kraken(config, dependencies);
    case 'coinbase': return new Coinbase(config, dependencies);
    case 'binance': return new Binance(config, dependencies);
    default: return null;
  }
}
