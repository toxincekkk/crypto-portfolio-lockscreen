import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const script = fs.readFileSync(new URL('../examples/android-portfolio-dialog.js', import.meta.url), 'utf8');

test('Android shortcut formats a portfolio and identifies stale and missing values', () => {
  const render = portfolio => {
    let result;
    vm.runInNewContext(script, {
      response: { body: JSON.stringify(portfolio) },
      showDialog: (body, title) => { result = { body, title }; },
    });
    return result;
  };
  const priced = render({ totalValue: 125, profitLoss: -4.25, profitLossPercent: -3.2, stale: true, assets: [{ symbol: 'BTC', currentValue: 125 }] });
  assert.equal(priced.title, 'Crypto Portfolio');
  assert.match(priced.body, /€125\.00/);
  assert.match(priced.body, /−€4\.25 \(-3\.2%\)/);
  assert.match(priced.body, /Last known data/);
  assert.match(priced.body, /BTC  €125\.00/);
  const missing = render({ totalValue: null, profitLoss: null, assets: [] });
  assert.match(missing.body, /Unrealized P&L unavailable/);
  assert.doesNotMatch(missing.body, /€0\.00/);
});
