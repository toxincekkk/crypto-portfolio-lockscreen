// Paste into the "Run on Success" section of HTTP Shortcuts on Android.
const portfolio = JSON.parse(response.body);
const numeric = value => typeof value === 'number' && Number.isFinite(value);
const money = value => numeric(value) ? `${value < 0 ? '−' : ''}€${Math.abs(value).toFixed(2)}` : 'Unavailable';
const signedMoney = value => (numeric(value) && value > 0 ? '+' : '') + money(value);

const lines = [money(portfolio.totalValue)];
if (numeric(portfolio.profitLoss)) {
  const percent = numeric(portfolio.profitLossPercent) ? ` (${portfolio.profitLossPercent.toFixed(1)}%)` : '';
  lines.push(`Unrealized P&L: ${signedMoney(portfolio.profitLoss)}${percent}`);
} else if (!portfolio.empty) {
  lines.push('Unrealized P&L unavailable');
}
if (portfolio.stale) lines.push('Last known data');
if (portfolio.assets.length) {
  lines.push('');
  for (const asset of portfolio.assets.slice(0, 8)) lines.push(`${asset.symbol}  ${money(asset.currentValue)}`);
  if (portfolio.assets.length > 8) lines.push(`+${portfolio.assets.length - 8} more holdings`);
}
showDialog(lines.join('\n'), 'Crypto Portfolio');
