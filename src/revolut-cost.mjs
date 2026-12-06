import { decimal, multiply } from './portfolio.mjs';
import { HOUR, SYMBOL, UpstreamError } from './revolut.mjs';

const DAY = 24 * HOUR;
const HISTORY_WINDOW = 30 * DAY;
const MAX_PAGES = 10;

function transactionLeg(raw) {
  if (raw == null) return null;
  const amount = decimal(raw.amount);
  if (!SYMBOL.test(raw.currency ?? '') || amount === null || amount < 0n) {
    throw new UpstreamError('malformed_transactions');
  }
  return { symbol: raw.currency, amount, currentAccount: (raw.account?.type ?? 'revolut_x') === 'revolut_x' };
}

async function movementsBySymbol(client, start, end) {
  const bySymbol = new Map();
  const seenIds = new Set(), seenCursors = new Set();
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const raw = await client.transactionPage(start, end, cursor);
    if (!Array.isArray(raw?.data) || !raw.metadata) throw new UpstreamError('malformed_transactions');
    for (const row of raw.data) {
      if (row?.status !== 'completed') continue;
      const timestamp = row.processed_date ?? row.created_date;
      if (typeof row.id !== 'string' || !row.id || !Number.isSafeInteger(timestamp) || typeof row.type !== 'string') {
        throw new UpstreamError('malformed_transactions');
      }
      if (timestamp <= start || timestamp > end || seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      // Staked units are already included in the exchange's total balance.
      if (row.type === 'stake' || row.type === 'un_stake') continue;
      const source = transactionLeg(row.source), destination = transactionLeg(row.destination);
      for (const symbol of new Set([source?.symbol, destination?.symbol])) {
        if (!symbol) continue;
        const out = source?.symbol === symbol && source.currentAccount ? source.amount : 0n;
        const incoming = destination?.symbol === symbol && destination.currentAccount ? destination.amount : 0n;
        if (incoming === out) continue;
        const amount = incoming - out;
        const eurCost = row.type === 'buy' && amount > 0n && source?.symbol === 'EUR' && source.amount > 0n
          ? source.amount : null;
        const movements = bySymbol.get(symbol) ?? [];
        movements.push({ timestamp, amount, eurCost });
        bySymbol.set(symbol, movements);
      }
    }
    cursor = raw.metadata.next_cursor;
    if (cursor === undefined || cursor === null || cursor === '') return bySymbol;
    if (typeof cursor !== 'string' || seenCursors.has(cursor)) throw new UpstreamError('malformed_transactions');
    seenCursors.add(cursor);
  }
  throw new UpstreamError('transaction_history_page_limit');
}

function reconstruct(movements, balance, opening, asOf) {
  let quantity, cost, start, source, price;
  if (opening) {
    ({ quantity, cost, source, price } = opening);
    start = movements.findIndex(movement => movement.timestamp > opening.asOf);
    if (start === -1) start = movements.length;
  } else {
    // Work back from the verified balance to the most recent point with no holding.
    let before = balance;
    start = movements.length;
    while (start > 0 && before > 0n) {
      const timestamp = movements[start - 1].timestamp;
      do { before -= movements[--start].amount; }
      while (start > 0 && movements[start - 1].timestamp === timestamp);
    }
    if (before !== 0n) return null;
    quantity = 0n;
    cost = 0n;
  }

  for (let i = start; i < movements.length;) {
    const timestamp = movements[i].timestamp;
    let bought = 0n, sold = 0n, buyCost = 0n;
    do {
      const { amount, eurCost } = movements[i++];
      if (amount < 0n) sold -= amount;
      else {
        bought += amount;
        buyCost = buyCost === null || eurCost === null ? null : buyCost + eurCost;
      }
    } while (i < movements.length && movements[i].timestamp === timestamp);

    const next = quantity + bought - sold;
    if (next < 0n) return null;
    if (next === 0n) cost = 0n;
    else if (cost === null || buyCost === null || (bought > 0n && sold > 0n)) cost = null;
    else if (sold > 0n) cost = cost * next / quantity;
    else cost += buyCost;
    quantity = next;
    source = 'revolut_transactions';
    price = undefined;
  }
  return quantity === balance && cost !== null ? { quantity, cost, asOf, source, ...(price != null && { price }) } : null;
}

export async function syncRevolutCost(client, balances, references, previous, referenceAt, now) {
  const earliest = now - HISTORY_WINDOW;
  const checkpoints = new Map();
  for (const { symbol, quantity } of balances) {
    const reference = Object.hasOwn(references, symbol) ? references[symbol] : null;
    const tracked = previous?.basis && Object.hasOwn(previous.basis, symbol) ? previous.basis[symbol] : null;
    const legacy = previous && !previous.basis && previous.assets.find(asset =>
      asset.symbol === symbol && asset.costBasisSource === 'confirmed_reference' &&
      decimal(asset.quantityExact) === reference?.quantity && asset.referenceEntryPrice === asset.averageEntryPrice);
    const observed = referenceAt || (legacy ? previous.timestamp : null);
    if (reference && observed > earliest && observed <= now && (!tracked || observed > tracked.asOf)) {
      checkpoints.set(symbol, { quantity: reference.quantity, price: reference.price,
        cost: multiply(reference.quantity, reference.price), asOf: observed, source: 'confirmed_reference' });
    } else if (tracked?.asOf > earliest && tracked.asOf <= now) checkpoints.set(symbol, tracked);
    else if (reference && !previous && !referenceAt && reference.quantity === quantity) {
      checkpoints.set(symbol, { quantity, price: reference.price,
        cost: multiply(quantity, reference.price), asOf: now, source: 'confirmed_reference' });
    }
  }

  const costs = new Map();
  if (!balances.length) return { costs: {}, basis: {} };
  const oldest = Math.min(...balances.map(({ symbol }) => checkpoints.get(symbol)?.asOf ?? earliest));
  const start = Math.max(earliest, oldest - DAY);
  try {
    const bySymbol = await movementsBySymbol(client, start, now);
    for (const { symbol, quantity } of balances) {
      const movements = (bySymbol.get(symbol) ?? []).sort((a, b) => a.timestamp - b.timestamp);
      const checkpoint = checkpoints.get(symbol);
      const cost = reconstruct(movements, quantity, checkpoint, now)
        ?? (checkpoint && reconstruct(movements, quantity, null, now));
      if (cost) {
        costs.set(symbol, cost);
        checkpoints.set(symbol, cost);
      }
    }
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return { costs: {}, basis: Object.fromEntries(checkpoints), error };
  }
  return { costs: Object.fromEntries(costs), basis: Object.fromEntries(checkpoints) };
}
