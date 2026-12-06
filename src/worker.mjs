import { Revolut, UpstreamError, HOUR, REGION, SYMBOL } from './revolut.mjs';
import { exchangeConfig, extraExchange, storeName } from './exchanges.mjs';
import { buildPortfolio, decimal, marketAssetTypes, normalizeBalances, normalizeCurrencies, normalizeMarket, publicPrice, referencePrices } from './portfolio.mjs';
import { syncRevolutCost } from './revolut-cost.mjs';

const MINUTE = 60_000;
const DAY = 24 * HOUR;
const SAMPLE = 15 * MINUTE;
const QUOTE_TTL = 2 * MINUTE;
const BACKOFF = 45_000;
const PRIVATE_ROUTES = new Set(['/portfolio', '/history', '/market', '/diagnostics']);
const TOKEN = /^[0-9a-f]{64}$/;
const SETUP_TICKET = /^Bearer setup1\.(\d{10})\.([0-9a-f]{32})\.([0-9a-f]{64})$/;
const SETUP_DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SETUP_MAX_MS = 2 * DAY;
const encoder = new TextEncoder();

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Authorization',
    'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', ...headers,
  } });
}

function failure(error, status, headers) { return json({ error }, status, headers); }

export async function authorizedClient(header, env) {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(header || '')?.[1];
  if (!token || !TOKEN.test(env.WIDGET_ACCESS_TOKEN ?? '')) return false;
  const digest = value => crypto.subtle.digest('SHA-256', encoder.encode(value));
  const [presented, widget] = await Promise.all([
    digest(token), digest(env.WIDGET_ACCESS_TOKEN),
  ]);
  const equal = (a, b) => {
    if (typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(a, b);
    const x = new Uint8Array(a), y = new Uint8Array(b);
    let delta = 0;
    for (let i = 0; i < x.length; i++) delta |= x[i] ^ y[i];
    return delta === 0;
  };
  return equal(presented, widget);
}

async function setupWidget(request, env) {
  if (request.method !== 'POST') return failure('method_not_allowed', 405, { Allow: 'POST' });
  const ticket = SETUP_TICKET.exec(request.headers.get('Authorization') ?? '');
  const device = request.headers.get('X-Widget-Device') ?? '';
  if (!ticket || !SETUP_DEVICE.test(device) || !TOKEN.test(env.WIDGET_ACCESS_TOKEN ?? '')) return failure('invalid_setup', 401);
  const [, expires, nonce, tag] = ticket;
  const expiry = Number(expires) * 1000;
  const now = Date.now();
  if (expiry <= now || expiry - now > SETUP_MAX_MS) return failure('setup_expired', 410);

  const key = await crypto.subtle.importKey('raw', encoder.encode(env.WIDGET_ACCESS_TOKEN), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const mac = Uint8Array.from(tag.match(/../g), byte => Number.parseInt(byte, 16));
  const valid = await crypto.subtle.verify('HMAC', key, mac, encoder.encode(`setup1.${expires}.${nonce}`));
  if (!valid) return failure('invalid_setup', 401);

  const claim = await env.PORTFOLIO.getByName('primary').fetch('https://portfolio.internal/activate-widget', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce, device, expiry }),
  });
  if (claim.status === 409) return failure('setup_already_used', 409);
  if (claim.status === 410) return failure('setup_expired', 410);
  if (!claim.ok) return failure('temporarily_unavailable', 503);
  return json({ token: env.WIDGET_ACCESS_TOKEN });
}

function parameters(url) {
  const p = url.searchParams;
  const allowed = {
    '/portfolio': ['symbol'], '/history': ['hours', 'trades', 'transactions', 'quote', 'days', 'cursor'],
    '/market': ['symbol', 'hours'], '/diagnostics': [],
  }[url.pathname];
  if ([...p.keys()].some(key => !allowed.includes(key) || p.getAll(key).length !== 1)) return null;
  const bounded = (name, choices, fallback) => !p.has(name) ? fallback : choices.includes(p.get(name)) ? Number(p.get(name)) : NaN;
  const symbol = p.get('symbol'), trades = p.get('trades'), transactions = p.get('transactions'), quote = p.get('quote') ?? 'EUR';
  const hours = bounded('hours', ['24', '168', '720'], 24), days = bounded('days', ['1', '7', '30'], 30);
  const cursor = p.get('cursor');
  for (const code of [symbol, trades, transactions]) if (code !== null && !SYMBOL.test(code)) return null;
  if (!Number.isFinite(hours) || !Number.isFinite(days) || (p.has('cursor') && !/^[A-Za-z0-9+/=_-]{1,512}$/.test(cursor))) return null;
  if ((trades && transactions) || (!trades && p.has('quote')) ||
      (!(trades || transactions) && (p.has('days') || p.has('cursor'))) ||
      ((trades || transactions) && p.has('hours'))) return null;
  if (!['EUR', 'GBP', 'USD', 'USDC', 'USDT'].includes(quote) || (url.pathname === '/market' && p.has('hours') && !symbol)) return null;
  return { symbol, trades, transactions, quote, hours, days, cursor, candles: url.pathname === '/market' && p.has('hours') };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/widget-setup' && !url.search) {
      try { return await setupWidget(request, env); }
      catch { return failure('temporarily_unavailable', 503, { 'Retry-After': '60' }); }
    }
    if (request.method !== 'GET') return failure('method_not_allowed', 405, { Allow: 'GET' });
    if (url.pathname === '/health' && !url.search) return json({ status: 'ok' });
    if (!PRIVATE_ROUTES.has(url.pathname)) return failure('not_found', 404);
    if (!await authorizedClient(request.headers.get('Authorization'), env)) return failure('unauthorized', 401, { 'WWW-Authenticate': 'Bearer' });
    const params = parameters(url);
    if (!params) return failure('invalid_parameters', 400);
    try {
      const store = env.PORTFOLIO.getByName(storeName(exchangeConfig(env)));
      return await store.fetch(`https://portfolio.internal${url.pathname}${url.search}`);
    } catch (error) {
      if (error instanceof UpstreamError && error.code === 'invalid_exchange') return failure(error.code, 503);
      return failure('temporarily_unavailable', 503, { 'Retry-After': '60' });
    }
  },

  scheduled(_event, env, ctx) {
    if (!TOKEN.test(env.WIDGET_ACCESS_TOKEN ?? '')) return;
    let config;
    try { config = exchangeConfig(env); }
    catch { return; }
    if (config.configured) {
      ctx.waitUntil(env.PORTFOLIO.getByName(storeName(config)).fetch('https://portfolio.internal/refresh').then(() => {}));
    }
  },
};

export class PortfolioStore {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
    this.config = exchangeConfig(env);
    this.revolut = this.config.id === 'revolut' ? new Revolut({ REVOLUT_API_KEY: this.config.key, REVOLUT_PRIVATE_KEY: this.config.secret }) : null;
    this.exchange = extraExchange(this.config, {
      cache: async (key, task) => (await this.#cached(key, DAY, task)).value,
      nonce: () => this.#nextKrakenNonce(),
    });
    this.excluded = new Set((env.EXCLUDED_ASSETS ?? '').split(',').map(code => code.trim().toUpperCase()).filter(code => SYMBOL.test(code)));
    this.pending = new Map();
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS samples (bucket INTEGER PRIMARY KEY, timestamp INTEGER NOT NULL, total REAL NOT NULL)');
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS widget_claims (nonce TEXT PRIMARY KEY, device TEXT NOT NULL, expiry INTEGER NOT NULL)');
  }

  #nextKrakenNonce() {
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS exchange_nonce (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)');
    return this.storage.sql.exec('INSERT INTO exchange_nonce (id, value) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = MAX(exchange_nonce.value + 1, excluded.value) RETURNING value', Date.now() * 1000).one().value;
  }

  async #claimWidget(request) {
    const { nonce, device, expiry } = await request.json();
    const now = Date.now();
    if (expiry <= now) return failure('setup_expired', 410);
    const owner = this.storage.transactionSync(() => {
      this.storage.sql.exec('DELETE FROM widget_claims WHERE expiry <= ?', now);
      this.storage.sql.exec('INSERT OR IGNORE INTO widget_claims (nonce, device, expiry) VALUES (?, ?, ?)', nonce, device, expiry);
      return this.storage.sql.exec('SELECT device FROM widget_claims WHERE nonce = ?', nonce).one().device;
    });
    return owner === device ? json({ status: 'ok' }) : failure('setup_already_used', 409);
  }

  #single(name, task) {
    if (!this.pending.has(name)) {
      const promise = task().finally(() => this.pending.delete(name));
      this.pending.set(name, promise);
    }
    return this.pending.get(name);
  }

  async #cached(key, ttl, task) {
    return this.#single(key, async () => {
      const cached = await this.storage.get(key);
      if (cached?.expires > Date.now()) return { value: cached.value, stale: false };
      if (cached?.retryAt > Date.now()) {
        if (cached.value) return { value: cached.value, stale: true, reason: cached.error };
        throw new UpstreamError(cached.error, cached.status);
      }
      try {
        const value = await task(cached?.value);
        await this.storage.put(key, { value, expires: Date.now() + ttl });
        return { value, stale: false };
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        const delay = Math.max(error.retryMs || 0, BACKOFF);
        await this.storage.put(key, {
          value: cached?.value ?? null, expires: cached?.expires ?? 0, retryAt: Date.now() + delay,
          error: error.code, status: error.status,
        });
        if (cached?.value) return { value: cached.value, stale: true, reason: error.code };
        throw error;
      }
    });
  }

  #market() {
    return this.#cached('market', QUOTE_TTL, async () => this.exchange
      ? this.exchange.market()
      : normalizeMarket(await this.revolut.tickers(), Date.now()));
  }

  async #refresh() {
    if (!this.config.configured) throw new UpstreamError(this.exchange ? 'exchange_not_configured' : 'revolut_not_configured');
    return this.#cached('portfolio', QUOTE_TTL, async previous => {
      // Fetch authenticated balances first so a market failure cannot hide an auth failure.
      const observedAt = Date.now();
      const balances = normalizeBalances(await (this.exchange ?? this.revolut).balances());
      const market = await this.#market();
      if (market.stale) throw new UpstreamError(market.reason);
      const catalog = this.exchange ? { value: marketAssetTypes(market.value.pairs) }
        : await this.#cached('catalog', DAY, async () => normalizeCurrencies(await this.revolut.currencies()));
      const references = referencePrices(this.env.PORTFOLIO_REFERENCE);
      let costs = null, basis, basisError, basisRetryAt;
      if (this.revolut) {
        costs = {};
        if (previous?.basisRetryAt > observedAt) {
          ({ basis, basisError, basisRetryAt } = previous);
        } else {
          const held = balances.filter(row => row.quantity > 0n && catalog.value[row.symbol] === 'crypto' && !this.excluded.has(row.symbol));
          const referenceAt = Date.parse(this.env.PORTFOLIO_REFERENCE_AT ?? '');
          const result = await syncRevolutCost(this.revolut, held, references, previous, referenceAt, observedAt);
          ({ costs, basis } = result);
          if (result.error) {
            basisError = result.error.code;
            basisRetryAt = observedAt + Math.max(result.error.retryMs, BACKOFF);
          }
        }
      }
      const now = Date.now();
      const portfolio = buildPortfolio(balances, market.value, catalog.value, references, now, this.excluded, this.config.source, costs);
      if (catalog.stale) portfolio.catalogStale = true;
      if (portfolio.totalValue !== null) {
        this.storage.sql.exec('INSERT OR IGNORE INTO samples (bucket, timestamp, total) VALUES (?, ?, ?)', Math.floor(now / SAMPLE), now, portfolio.totalValue);
        this.storage.sql.exec('DELETE FROM samples WHERE bucket < ?', Math.floor((now - 31 * DAY) / SAMPLE));
      }
      return this.revolut ? { ...portfolio, basis, basisError, basisRetryAt } : portfolio;
    });
  }

  #history(timestamp, hours) {
    const from = timestamp - hours * HOUR;
    // At most ~720 points. Hourly sampling for windows longer than one day.
    if (hours === 24) return this.storage.sql.exec('SELECT timestamp, total AS totalValue FROM samples WHERE timestamp >= ? AND timestamp <= ? ORDER BY timestamp', from, timestamp).toArray();
    return this.storage.sql.exec('SELECT timestamp, total AS totalValue FROM samples WHERE timestamp >= ? AND timestamp <= ? AND bucket IN (SELECT MAX(bucket) FROM samples WHERE timestamp >= ? AND timestamp <= ? GROUP BY CAST(bucket / 4 AS INTEGER)) ORDER BY timestamp', from, timestamp, from, timestamp).toArray();
  }

  async #portfolio(hours) {
    const data = await this.#refresh();
    const { basis, basisError, basisRetryAt, ...p } = data.value;
    const history = this.#history(p.timestamp, hours);
    if (p.totalValue !== null && history.at(-1)?.timestamp !== p.timestamp) history.push({ timestamp: p.timestamp, totalValue: p.totalValue });
    const dayAgo = p.timestamp - DAY;
    const previous = this.storage.sql.exec('SELECT total FROM samples WHERE timestamp BETWEEN ? AND ? ORDER BY ABS(timestamp - ?) LIMIT 1', dayAgo - SAMPLE, dayAgo + SAMPLE, dayAgo).toArray()[0];
    const change24h = previous && p.totalValue !== null ? p.totalValue - previous.total : null;
    return {
      ...p, history, historyMethod: 'observed_snapshots', historyHours: hours,
      stale: data.stale || Boolean(p.catalogStale) || Date.now() - p.pricesTimestamp > 5 * MINUTE,
      ...(data.reason && { staleReason: data.reason }),
      change24h, change24hPercent: change24h !== null && previous.total > 0 ? 100 * change24h / previous.total : null,
    };
  }

  async #trades({ trades, quote, days, cursor }) {
    if (this.exchange) return failure('exchange_history_not_supported', 501);
    const market = await this.#market();
    if (!Object.hasOwn(market.value.pairs, `${trades}-${quote}`)) return failure('pair_not_available', 404);
    const payload = await this.revolut.trades(trades, quote, days, cursor);
    if (!Array.isArray(payload?.data) || !payload.metadata) throw new UpstreamError('malformed_trades');
    const entries = payload.data.map(row => {
      if (!Number.isSafeInteger(row?.tdt) || !['buy', 'sell'].includes(row.s) || decimal(row.p) === null || decimal(row.q) === null) throw new UpstreamError('malformed_trades');
      return { timestamp: row.tdt, side: row.s, price: row.p, quantity: row.q, priceCurrency: row.pc, quantityCurrency: row.qc };
    });
    return json({ source: this.config.source, symbol: trades, quote, entries, nextCursor: payload.metadata.next_cursor ?? null, coverage: 'exchange_trades_only', costBasisComplete: false });
  }

  async #transactions({ transactions, days, cursor }) {
    if (this.exchange) return failure('exchange_history_not_supported', 501);
    const payload = await this.revolut.transactions(transactions, days, cursor);
    if (!Array.isArray(payload?.data) || !payload.metadata) throw new UpstreamError('malformed_transactions');
    const leg = data => {
      if (!data) return null;
      if (!SYMBOL.test(data.currency ?? '') || decimal(data.amount) === null) throw new UpstreamError('malformed_transactions');
      return { amount: data.amount, currency: data.currency };
    };
    const entries = payload.data.map(row => {
      if (!Number.isSafeInteger(row?.created_date) || typeof row.type !== 'string' || typeof row.status !== 'string') throw new UpstreamError('malformed_transactions');
      return { timestamp: row.created_date, processedTimestamp: row.processed_date ?? null,
        type: row.type, status: row.status, source: leg(row.source), destination: leg(row.destination) };
    }).filter(row => row.source?.currency === transactions || row.destination?.currency === transactions);
    return json({ source: this.config.source, symbol: transactions, entries, nextCursor: payload.metadata.next_cursor ?? null, coverage: 'transactions_net_of_fees', costBasisComplete: false });
  }

  async #marketResponse({ symbol, hours, candles }) {
    if (this.exchange && candles) return failure('exchange_candles_not_supported', 501);
    const market = await this.#market();
    const value = market.value;
    const result = { source: this.config.source, region: value.region, currency: 'EUR', timestamp: value.timestamp, stale: market.stale };
    if (!symbol) {
      const symbols = [...new Set(Object.keys(value.pairs).map(pair => pair.split('-')[0]))];
      return json({ ...result, assets: symbols.map(code => publicPrice(value.pairs, code)).filter(Boolean) });
    }
    const asset = publicPrice(value.pairs, symbol);
    if (!asset) return failure('eur_price_unavailable', 404);
    if (!candles) return json({ ...result, asset });
    if (!value.pairs[`${symbol}-EUR`]) return failure('direct_eur_candles_unavailable', 404);
    const series = await this.#single(`candles:${symbol}:${hours}`, async () => {
      const raw = await this.revolut.candles(symbol, hours);
      if (!Array.isArray(raw?.data) || raw.metadata?.region !== REGION) throw new UpstreamError('malformed_candles');
      return raw.data.map(row => {
        if (!Number.isSafeInteger(row?.start) || [row.open, row.high, row.low, row.close, row.volume].some(item => decimal(item) === null)) throw new UpstreamError('malformed_candles');
        return { timestamp: row.start, open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close), volume: Number(row.volume) };
      }).sort((a, b) => a.timestamp - b.timestamp);
    });
    return json({ ...result, asset, history: series });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/activate-widget' && request.method === 'POST') return this.#claimWidget(request);
    const p = url.pathname === '/refresh' ? {} : parameters(url);
    try {
      switch (url.pathname) {
        case '/refresh': await this.#refresh(); return json({ status: 'ok' });
        case '/market': return await this.#marketResponse(p);
        case '/portfolio': {
          const portfolio = await this.#portfolio(24);
          if (!p.symbol) return json(portfolio);
          const asset = portfolio.assets.find(candidate => candidate.symbol === p.symbol);
          return asset ? json({ asset, timestamp: portfolio.timestamp, source: this.config.source, stale: portfolio.stale }) : failure('asset_not_held', 404);
        }
        case '/history': {
          if (p.trades) return await this.#trades(p);
          if (p.transactions) return await this.#transactions(p);
          return json(await this.#portfolio(p.hours));
        }
        case '/diagnostics': {
          const [portfolio, market] = await Promise.all([this.storage.get('portfolio'), this.storage.get('market')]);
          return json({ source: this.config.source, region: this.exchange ? null : REGION, exchangeConfigured: this.config.configured,
            ...(this.exchange ? {} : { revolutConfigured: this.config.configured }),
            lastPortfolioTimestamp: portfolio?.value?.timestamp ?? null, lastMarketTimestamp: market?.value?.timestamp ?? null,
            lastPortfolioError: portfolio?.error ?? null, lastUpstreamStatus: portfolio?.status || null,
            lastCostBasisError: portfolio?.value?.basisError ?? null,
            lastMarketError: market?.error ?? null, historyPoints: this.storage.sql.exec('SELECT COUNT(*) AS count FROM samples').one().count });
        }
        default: return failure('not_found', 404);
      }
    } catch (error) {
      const code = error instanceof UpstreamError ? error.code : 'temporarily_unavailable';
      return failure(code, code === 'invalid_symbol' ? 400 : 503, { 'Retry-After': String(Math.max(60, Math.ceil((error.retryMs || 0) / 1000))) });
    }
  }
}
