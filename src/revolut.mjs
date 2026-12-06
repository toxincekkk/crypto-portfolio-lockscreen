const ORIGIN = 'https://revx.revolut.com';
const PREFIX = '/api/1.0';
const encoder = new TextEncoder();
export const SOURCE = 'Revolut X';
export const REGION = 'EEA';
export const SYMBOL = /^[A-Z0-9_]{1,16}(?:\.[A-Z0-9]{1,5})?$/;
export const HOUR = 3_600_000;

export class UpstreamError extends Error {
  constructor(code, status = 0, retryMs = 0) {
    super(code);
    this.code = code;
    this.status = status;
    this.retryMs = retryMs;
  }
}

export function credentialsConfigured(env) {
  return Boolean(env.REVOLUT_API_KEY?.trim() && env.REVOLUT_PRIVATE_KEY?.trim());
}

export async function makeSignedHeaders(url, timestamp, apiKey, pem) {
  const match = /^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----$/.exec(pem.trim());
  if (!match) throw new UpstreamError('invalid_signing_key');
  let signature;
  try {
    const bytes = Uint8Array.from(atob(match[1].replace(/\s/g, '')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', bytes, 'Ed25519', false, ['sign']);
    const message = encoder.encode(`${timestamp}GET${url.pathname}${url.search.slice(1)}`);
    signature = await crypto.subtle.sign('Ed25519', key, message);
  } catch {
    throw new UpstreamError('invalid_signing_key');
  }
  return {
    'X-Revx-API-Key': apiKey.trim(),
    'X-Revx-Timestamp': String(timestamp),
    'X-Revx-Signature': btoa(String.fromCharCode(...new Uint8Array(signature))),
  };
}

export class Revolut {
  constructor(env, request = (url, options) => fetch(url, options), now = Date.now) {
    this.env = env;
    this.request = request;
    this.now = now;
  }

  balances() { return this.#get('/balances', {}, true); }
  tickers() { return this.#get('/public/tickers', { region: REGION }); }
  currencies() { return this.#get('/public/configuration/currencies', { region: REGION }); }

  candles(symbol, hours) {
    requireSymbol(symbol);
    const until = this.now();
    return this.#get(`/public/candles/${symbol}-EUR`, {
      interval: hours <= 24 ? 60 : 1440, since: until - hours * HOUR, until, region: REGION,
    });
  }

  trades(symbol, currency, days, cursor) {
    requireSymbol(symbol);
    if (!['EUR', 'USD', 'GBP', 'USDC', 'USDT'].includes(currency)) throw new UpstreamError('invalid_quote');
    const end_date = this.now();
    return this.#get(`/trades/private/${symbol}-${currency}`, {
      start_date: end_date - days * 24 * HOUR, end_date, limit: 100, ...(cursor && { cursor }),
    }, true);
  }

  transactions(symbol, days, cursor) {
    requireSymbol(symbol);
    const end = this.now();
    return this.transactionPage(end - days * 24 * HOUR, end, cursor, symbol);
  }

  transactionPage(start, end, cursor, symbol) {
    return this.#get('/transactions', {
      start_date: start, end_date: end, ...(symbol && { currencies: symbol }),
      limit: symbol ? 100 : 1000, ...(cursor && { cursor }),
    }, true);
  }

  async #get(path, params, signed = false) {
    const url = new URL(PREFIX + path, ORIGIN);
    url.search = new URLSearchParams(params).toString();
    const headers = { Accept: 'application/json' };
    if (signed) {
      if (!credentialsConfigured(this.env)) throw new UpstreamError('revolut_not_configured');
      Object.assign(headers, await makeSignedHeaders(url, this.now(), this.env.REVOLUT_API_KEY, this.env.REVOLUT_PRIVATE_KEY));
    }
    try {
      const response = await this.request(url, { method: 'GET', headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        const status = response.status;
        const retryMs = status === 429 ? Math.min(Number(response.headers.get('Retry-After')) || 60_000, 900_000) : 0;
        const code = status === 429 ? 'revolut_rate_limited' : [401, 403].includes(status) ? 'revolut_access_denied' : 'revolut_http_error';
        throw new UpstreamError(code, status, retryMs);
      }
      try { return await response.json(); }
      catch { throw new UpstreamError('malformed_revolut_data'); }
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError(['TimeoutError', 'AbortError'].includes(error?.name) ? 'revolut_timeout' : 'revolut_unreachable');
    }
  }
}

function requireSymbol(value) {
  if (!SYMBOL.test(value)) throw new UpstreamError('invalid_symbol');
}
