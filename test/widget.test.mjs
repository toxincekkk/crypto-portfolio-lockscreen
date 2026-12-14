import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, runtime, widgetRuntime } from './widget-fixture.mjs';

test('one transparent lock screen canvas fits its labels, chart and optional allocation', () => {
  const now = Date.now();
  const widget = runtime.makeWidget({ data: fixture });
  const requestedDelay = widget.refreshAfterDate.getTime() - now;
  assert.ok(requestedDelay >= 300_000 && requestedDelay < 301_000);
  assert.equal(widget.url, 'scriptable:///run/Sample');
  assert.equal(widget.canvas.opaque, false);
  assert.equal(widget.addAccessoryWidgetBackground, false);
  assert.equal(widget.refreshButton.label, '↻');
  assert.equal(widget.refreshButton.action.id, 'refresh-portfolio');
  assert.equal(widget.canvas.size.width + widget.refreshButton.size.width + 2, 158);
  const lastSync = new Intl.DateTimeFormat('sk-SK', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(fixture.timestamp);
  assert.ok(widget.canvas.elements.some(item => item.text === lastSync));
  assert.ok(widget.canvas.elements.some(item => item.type === 'area'));
  assert.ok(widget.canvas.elements.some(item => item.text?.startsWith('BTC ')));
  assert.ok(widget.canvas.elements.some(item => item.text?.startsWith('ETH ')));
  assertCanvasBounds(widget.canvas);
});

test('iOS 16 shows the last sync time and keeps the full-width tap-to-open layout', () => {
  const widget = widgetRuntime('16.7').makeWidget({ data: fixture });
  assert.equal(widget.refreshButton, undefined);
  assert.equal(widget.canvas.size.width, 158);
  assert.ok(widget.canvas.elements.some(item => /^\d{1,2}:\d{2}$/.test(item.text ?? '')));
});

test('large Home Screen widget shows a chart, allocations, and per-asset values inside its canvas', () => {
  const widget = runtime.makeWidget({ data: fixture }, 'large');
  assert.equal(widget.canvas.opaque, true);
  const labels = widget.canvas.elements.map(item => item.text).filter(Boolean);
  assert.ok(labels.includes('POZÍCIE'));
  assert.ok(labels.includes('BTC'));
  assert.ok(labels.includes('ETH'));
  assert.ok(labels.some(label => label.startsWith('Zmena za 24 h')));
  assert.ok(widget.canvas.elements.some(item => item.type === 'area'));
  assertCanvasBounds(widget.canvas);
});

function assertCanvasBounds(canvas) {
  const { width, height } = canvas.size;
  for (const element of canvas.elements) {
    const box = element.rect;
    if (box) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, element.text ?? element.type);
    for (const point of element.points ?? []) assert.ok(point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height);
  }
}

test('widget distinguishes old data, no history and unavailable data', () => {
  const states = [
    { data: { ...fixture, stale: true, history: [] }, labels: ['STARÉ DÁTA', 'Zbieram históriu'] },
    { notice: 'Portfolio unavailable', labels: ['Portfolio unavailable'] },
  ];
  for (const state of states) {
    const labels = runtime.makeWidget(state).canvas.elements.map(item => item.text);
    for (const label of state.labels) assert.ok(labels.includes(label), label);
  }
});

test('widget refuses unsecured origins and malformed responses', () => {
  for (const url of ['http://example.com', 'https://example.com@attacker.test', 'https://example.com/path', 'https://example.com?token=foo']) {
    assert.equal(runtime.normalizeOrigin(url), null);
  }
  assert.equal(runtime.normalizeOrigin('https://crypto-portfolio-api.example.workers.dev/'), 'https://crypto-portfolio-api.example.workers.dev');
  assert.equal(runtime.validPortfolio(fixture), true);
  assert.equal(runtime.validPortfolio({ ...fixture, source: 'Another exchange' }), true);
  assert.equal(runtime.validPortfolio({ ...fixture, assets: null }), false);
});


test('allocation keys match arc colors and group only portfolios with more than four holdings', () => {
  const symbols = ['HBAR', 'BTC', 'ETH', 'SOL', 'DOT', 'BCH'];
  for (const count of [1, 2, 3, 4, 5, 6]) {
    const assets = symbols.slice(0, count).map(symbol => ({
      symbol, quantity: 1, currentValue: 100, allocationPercent: 100 / count,
    }));
    for (const family of ['medium', 'large']) {
      const { canvas } = runtime.makeWidget({ data: { ...fixture, assets } }, family);
      assertCanvasBounds(canvas);
      const ring = canvas.elements.filter(e => e.rect?.x > 250 && e.rect.y < 90);
      const names = ring.filter(e => e.type === 'label').map(e => e.text);
      const expected = count <= 4 ? symbols.slice(0, count) : [...symbols.slice(0, 3), '+' + (count - 3)];
      assert.deepEqual(names, expected);
      const keys = ring.filter(e => e.type === 'ellipse').map(e => e.color.hex);
      const arcs = canvas.elements.filter(e => e.type === 'line' && e.width === 4).slice(1);
      assert.deepEqual(keys, arcs.map(e => e.color.hex));
    }
  }
});

test('private mode hides amounts but preserves percentages on each chart layout', () => {
  const privateRuntime = widgetRuntime('18.0', 'private');
  for (const family of ['accessoryRectangular', 'small', 'medium', 'large']) {
    const { canvas } = privateRuntime.makeWidget({ data: fixture }, family);
    assertCanvasBounds(canvas);
    const labels = canvas.elements.map(e => e.text).filter(Boolean);
    assert.ok(labels.includes('•••• €'));
    assert.ok(labels.some(label => label.includes('%')));
    assert.ok(!labels.some(label => /\d\s*€/.test(label)));
  }
});
