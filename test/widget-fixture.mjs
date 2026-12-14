import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../Crypto_Portfolio_V16.js', import.meta.url), 'utf8');

class Color { constructor(hex, alpha = 1) { Object.assign(this, { hex, alpha }); } }
class Size { constructor(width, height) { Object.assign(this, { width, height }); } }
class Rect extends Size { constructor(x, y, width, height) { super(width, height); Object.assign(this, { x, y }); } }
class Point { constructor(x, y) { this.x = x; this.y = y; } }
class Path {
  points = [];
  move(point) { this.points = [point]; }
  addLine(point) { this.points.push(point); }
  closeSubpath() { this.closed = true; }
}
class DrawContext {
  elements = [];
  setFillColor(color) { this.fill = color; }
  setStrokeColor(color) { this.stroke = color; }
  setLineWidth(width) { this.lineWidth = width; }
  setFont(font) { this.font = font; }
  setTextColor(color) { this.textColor = color; }
  setTextAlignedLeft() { this.alignment = 'left'; }
  setTextAlignedRight() { this.alignment = 'right'; }
  addPath(path) { this.path = path; }
  fillRect(rect) { this.elements.push({ type: 'rect', rect, color: this.fill }); }
  fillEllipse(rect) { this.elements.push({ type: 'ellipse', rect, color: this.fill }); }
  drawTextInRect(text, rect) { this.elements.push({ type: 'label', rect, text, alignment: this.alignment, color: this.textColor, font: this.font }); }
  strokePath() { this.elements.push({ type: 'line', points: this.path.points, width: this.lineWidth, color: this.stroke }); }
  fillPath() { this.elements.push({ type: 'area', points: this.path.points, color: this.fill }); }
  getImage() { return { size: this.size, opaque: this.opaque, elements: this.elements }; }
}
class ListWidget {
  setPadding(...padding) { this.padding = padding; }
  addImage(canvas) { this.canvas = canvas; return { centerAlignImage() {}, applyFittingContentMode() {} }; }
  addStack() {
    return {
      centerAlignContent() {}, setAction() {}, addImage: canvas => this.addImage(canvas),
      addStack: () => {
        const button = {
          centerAlignContent() {}, addSpacer() {},
          addText(text) { this.label = text; return {}; },
          setAction(title, { id }) { this.action = { title, id }; },
        };
        this.refreshButton = button;
        return button;
      },
    };
  }
}
const Font = {
  boldSystemFont: size => ({ size, weight: 'bold' }),
  mediumSystemFont: size => ({ size, weight: 'medium' }),
  systemFont: size => ({ size, weight: 'regular' }),
};

export function widgetRuntime(version = '18.0', widgetParameter = '') {
  const mocks = { args: { widgetParameter }, Color, Size, Rect, Point, Path, Font, DrawContext, ListWidget,
    Device: { systemVersion: () => version }, URLScheme: { forRunningScript: () => 'scriptable:///run/Sample' } };
  return vm.runInNewContext(`${code.replace(/await main\(\);\s*$/, '')}\n({ makeWidget, validPortfolio, normalizeOrigin })`, mocks);
}
export const runtime = widgetRuntime();

const timestamp = Date.UTC(2026, 11, 5, 10, 0);
const totalValue = 1340.75;
const values = [1188, 1180, 1207, 1196, 1220, 1216, 1241, 1239, 1253, 1237, 1252, 1285, 1277, 1261, 1293, 1305, 1301, 1323, 1310, 1326, 1317, 1330, 1324, 1341, totalValue];
export const fixture = {
  source: 'Revolut X', currency: 'EUR', timestamp, totalValue, totalCost: 1224.45, profitLoss: 116.30, profitLossPercent: 9.5, change24h: 152.75, change24hPercent: 12.86, stale: false,
  valuationComplete: true, costBasisComplete: true, empty: false,
  history: values.map((value, i) => ({ totalValue: value, timestamp: timestamp - (24 - i) * 3600000 })),
  assets: [
    { symbol: 'BTC', quantity: 0.015, currentValue: 900.20, profitLoss: 128.3, profitLossPercent: 16.6, allocationPercent: 67.14 },
    { symbol: 'ETH', quantity: 0.25, currentValue: 440.55, profitLoss: -12, profitLossPercent: -2.7, allocationPercent: 32.86 },
  ],
};

