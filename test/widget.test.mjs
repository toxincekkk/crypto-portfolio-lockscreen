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
  const lastSync = new Intl.DateTimeFormat('en-IE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(fixture.timestamp);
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
  assert.ok(widget.canvas.elements.some(item => /^\d{2}:\d{2}$/.test(item.text ?? '')));
});

test('large Home Screen widget shows a chart, allocations, and per-asset values inside its canvas', () => {
  const widget = runtime.makeWidget({ data: fixture }, 'large');
  assert.equal(widget.canvas.opaque, true);
  const labels = widget.canvas.elements.map(item => item.text).filter(Boolean);
  assert.ok(labels.includes('Holdings'));
  assert.ok(labels.includes('BTC'));
  assert.ok(labels.includes('ETH'));
  assert.ok(labels.some(label => label.startsWith('24h change')));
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
    { data: { ...fixture, stale: true, history: [] }, labels: ['Stale data', 'Collecting history'] },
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

