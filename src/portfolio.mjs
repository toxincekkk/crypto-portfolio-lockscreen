import { REGION, SOURCE, SYMBOL, UpstreamError } from './revolut.mjs';

const SCALE = 10n ** 18n;
const ONE_CENT = SCALE / 100n;
const KNOWN_FIAT = new Set(['EUR', 'USD', 'GBP', 'CHF', 'PLN', 'CZK', 'HUF', 'RON', 'SEK', 'NOK', 'DKK', 'AUD', 'CAD', 'JPY', 'SGD', 'NZD', 'HKD', 'AED', 'BRL', 'MXN', 'BGN', 'ISK', 'TRY', 'ZAR', 'ILS']);
const BRIDGES = ['USD', 'USDC', 'USDT', 'GBP'];

export function marketAssetTypes(pairs) {
  return Object.fromEntries([...new Set(Object.keys(pairs).flatMap(pair => pair.split('-')))]
    .map(symbol => [symbol, KNOWN_FIAT.has(symbol) ? 'fiat' : 'crypto']));
}

export function decimal(value) {
  if (typeof value !== 'string' || value.length > 50 || !/^-?\d+(?:\.\d{1,18})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const magnitude = BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, '0'));
  return value.startsWith('-') ? -magnitude : magnitude;
}

const number = value => value === null ? null : Number(value) / Number(SCALE);
export const multiply = (a, b) => a * b / SCALE;
export const divide = (a, b) => a * SCALE / b;
const percent = (part, total) => total > 0n ? number(divide(part * 100n, total)) : null;

export function normalizeBalances(raw) {
  if (!Array.isArray(raw)) throw new UpstreamError('malformed_balances');
  const symbols = new Set();
  return raw.map(row => {
    const quantity = decimal(row?.total);
    if (!SYMBOL.test(row?.currency ?? '') || symbols.has(row.currency) || quantity === null || quantity < 0n) {
      throw new UpstreamError('malformed_balances');
    }
    symbols.add(row.currency);
    return { symbol: row.currency, quantity, quantityExact: row.total };
  });
}

export function mergeBalances(rows) {
  const amounts = new Map();
  for (const [symbol, ...values] of rows) {
    if (!SYMBOL.test(symbol) || !values.length) throw new UpstreamError('malformed_balances');
    let sum = amounts.get(symbol) ?? 0n;
    for (const value of values) {
      const text = Number.isFinite(value) ? value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 18 }) : value;
      const amount = decimal(text);
      if (amount === null || amount < 0n) throw new UpstreamError('malformed_balances');
      sum += amount;
    }
    amounts.set(symbol, sum);
  }
  return [...amounts].map(([currency, amount]) => {
    const digits = amount.toString().padStart(19, '0');
    const total = `${digits.slice(0, -18)}.${digits.slice(-18)}`.replace(/\.?0+$/, '');
    return { currency, total };
  });
}

export function normalizeCurrencies(raw) {
  const data = raw?.data ?? raw;
  if (!data || Array.isArray(data) || typeof data !== 'object') throw new UpstreamError('malformed_currency_catalog');
  const entries = Object.entries(data).flatMap(([code, value]) => {
    const kind = value?.asset_type?.toLowerCase?.();
    return SYMBOL.test(code) && ['crypto', 'fiat'].includes(kind) ? [[code, kind]] : [];
  });
  if (!entries.length) throw new UpstreamError('malformed_currency_catalog');
  return Object.fromEntries(entries);
}

export function normalizeMarket(raw, now, region = REGION) {
  const timestamp = raw?.metadata?.timestamp;
  if (!Array.isArray(raw?.data) || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > now + 60_000) {
    throw new UpstreamError('malformed_tickers');
  }
  if (now - timestamp > 5 * 60_000) throw new UpstreamError('stale_upstream_prices');
  const entries = raw.data.flatMap(ticker => {
    if (ticker?.region !== region || typeof ticker.symbol !== 'string') return [];
    const [base, quote, extra] = ticker.symbol.split(/[/-]/);
    const bid = decimal(ticker.bid), ask = decimal(ticker.ask);
    if (!SYMBOL.test(base) || !SYMBOL.test(quote ?? '') || extra !== undefined || bid === null || ask === null || bid <= 0n || ask < bid) return [];
    return [[`${base}-${quote}`, { bid: ticker.bid, ask: ticker.ask }]];
  });
  if (!entries.length) throw new UpstreamError('no_usable_tickers');
  return { timestamp, pairs: Object.fromEntries(entries), region };
}

export function priceInEur(pairs, symbol) {
  const rate = (base, quote) => {
    const pair = `${base}-${quote}`;
    const direct = pairs[pair];
    if (direct) {
      const bid = decimal(direct.bid), ask = decimal(direct.ask);
      return { price: (bid + ask) / 2n, bid, ask, pair, method: 'direct_mid' };
    }
    const reverse = pairs[`${quote}-${base}`];
    if (!reverse) return null;
    const bid = divide(SCALE, decimal(reverse.ask)), ask = divide(SCALE, decimal(reverse.bid));
    return { price: (bid + ask) / 2n, bid, ask, pair: `${quote}-${base}`, method: 'inverse_mid' };
  };
  const direct = rate(symbol, 'EUR');
  if (direct) return direct;
  for (const bridge of BRIDGES) {
    if (bridge === symbol) continue;
    const first = rate(symbol, bridge), second = rate(bridge, 'EUR');
    if (first && second) return {
      price: multiply(first.price, second.price), bid: multiply(first.bid, second.bid),
      ask: multiply(first.ask, second.ask), pair: `${first.pair} · ${second.pair}`, method: 'cross_mid',
    };
  }
  return null;
}

export function publicPrice(pairs, symbol) {
  const quote = priceInEur(pairs, symbol);
  return quote && { symbol, currentPrice: number(quote.price), bestBid: number(quote.bid), bestAsk: number(quote.ask), pair: quote.pair, priceMethod: quote.method };
}

export function referencePrices(secret) {
  try {
    const raw = JSON.parse(secret || '{}');
    return Object.fromEntries(Object.entries(raw).flatMap(([symbol, entry]) => {
      const quantity = decimal(entry?.quantity), price = decimal(entry?.price);
      return SYMBOL.test(symbol) && quantity > 0n && price > 0n ? [[symbol, { quantity, price }]] : [];
    }));
  } catch { return {}; }
}

export function buildPortfolio(balances, market, currencies, references, timestamp, excluded = new Set(), source = SOURCE, transactionCosts = null) {
  const assets = [];
  let valueSum = 0n, costSum = 0n, positionCount = 0;
  let valuationComplete = true, costBasisComplete = true;
  const unresolvedSymbols = [];

  for (const row of balances) {
    const { symbol, quantity, quantityExact } = row;
    const kind = currencies[symbol];
    if (excluded.has(symbol) || quantity === 0n || kind === 'fiat' || (!kind && KNOWN_FIAT.has(symbol))) continue;
    const price = priceInEur(market.pairs, symbol);
    const value = price ? multiply(quantity, price.price) : null;
    if (value !== null && value < ONE_CENT) continue;
    positionCount++;
    if (kind !== 'crypto' || value === null) {
      valuationComplete = false;
      unresolvedSymbols.push(symbol);
    }
    const reference = Object.hasOwn(references, symbol) ? references[symbol] : null;
    const tracked = transactionCosts && Object.hasOwn(transactionCosts, symbol) ? transactionCosts[symbol] : null;
    const manual = transactionCosts === null && reference?.quantity === quantity;
    const average = tracked ? (tracked.price ?? divide(tracked.cost, quantity)) : manual ? reference.price : null;
    const cost = tracked ? tracked.cost : manual ? multiply(quantity, reference.price) : null;
    const costBasisSource = tracked?.source ?? (manual ? 'confirmed_reference' :
      reference && reference.quantity !== quantity ? 'reference_quantity_changed' : 'unavailable');
    const pnl = value === null || cost === null ? null : value - cost;
    if (cost === null) costBasisComplete = false;
    if (cost !== null) costSum += cost;
    if (value !== null && kind === 'crypto') valueSum += value;
    assets.push({
      symbol, quantity: number(quantity), quantityExact, assetType: kind ?? 'unknown',
      averageEntryPrice: number(average), referenceEntryPrice: number(reference?.price ?? null),
      costBasisSource,
      currentPrice: number(price?.price ?? null), currentValue: number(value),
      priceMethod: price?.method ?? null, pricePair: price?.pair ?? null,
      profitLoss: number(pnl), profitLossPercent: pnl === null ? null : percent(pnl, cost),
      allocationPercent: null, value,
    });
  }

  const totalPnl = valuationComplete && costBasisComplete ? valueSum - costSum : null;
  assets.sort((a, b) => (b.currentValue ?? -1) - (a.currentValue ?? -1) || a.symbol.localeCompare(b.symbol));
  return {
    totalValue: valuationComplete ? number(valueSum) : null, pricedValue: number(valueSum),
    totalCost: costBasisComplete ? number(costSum) : null,
    profitLoss: number(totalPnl), profitLossPercent: totalPnl === null ? null : percent(totalPnl, costSum),
    change24h: null, change24hPercent: null,
    assets: assets.map(({ value, ...asset }) => ({ ...asset, allocationPercent: valuationComplete && value !== null ? percent(value, valueSum) : null })),
    history: [], timestamp, pricesTimestamp: market.timestamp, source, currency: 'EUR', region: market.region,
    stale: false, valuationComplete, costBasisComplete, unresolvedSymbols, empty: positionCount === 0,
  };
}
