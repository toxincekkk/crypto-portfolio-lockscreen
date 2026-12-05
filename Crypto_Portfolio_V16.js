// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: chart-line;

const DEFAULT_ORIGIN = '';
const SETTINGS_KEY = 'crypto-portfolio-pro.v16.connection';
const SETUP_DEVICE_KEY = 'crypto-portfolio-pro.v16.setup-device';
const SETUP_TICKET = '';
const REFRESH_MS = 5 * 60 * 1000;
const TITLE = 'CRYPTO PORTFOLIO';
const INK = '#FFFFFF';
const SECONDARY = '#C9D8E9';
const SURFACE = '#0D1829';
const DIVIDER = '#2A3B54';
const POSITIVE = '#79E3BA';
const NEGATIVE = '#FF9EA8';
const COLORS = { BTC: '#FFC58D', ETH: '#9BAAFF' };
const WIDTH = 158;
const HEIGHT = 70;

const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percentage = new Intl.NumberFormat('en-IE', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const share = new Intl.NumberFormat('en-IE', { style: 'percent', maximumFractionDigits: 0 });
const syncTime = new Intl.DateTimeFormat('en-IE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const money = value => isNumber(value) ? eur.format(value) : '—';
const relative = value => isNumber(value) ? percentage.format(value / 100) : '—';
const signed = (value, formatter) => `${isNumber(value) && value > 0 ? '+' : ''}${formatter(value)}`;

function validPortfolio(data) {
  return typeof data?.source === 'string' && data.source.length > 0 && data.currency === 'EUR' && Number.isSafeInteger(data.timestamp) &&
    Number.isFinite(new Date(data.timestamp).getTime()) &&
    (data.totalValue === null || isNumber(data.totalValue)) && typeof data.stale === 'boolean' &&
    typeof data.costBasisComplete === 'boolean' && Array.isArray(data.history) && Array.isArray(data.assets) &&
    data.assets.every(asset => /^[A-Z0-9_]{1,16}(?:\.[A-Z0-9]{1,5})?$/.test(asset?.symbol ?? '') && isNumber(asset.quantity));
}

function settings() {
  if (!Keychain.contains(SETTINGS_KEY)) return null;
  try { return JSON.parse(Keychain.get(SETTINGS_KEY)); } catch { return null; }
}

async function activateConnection() {
  if (!Keychain.contains(SETUP_DEVICE_KEY)) Keychain.set(SETUP_DEVICE_KEY, UUID.string().toLowerCase());
  const request = new Request(`${DEFAULT_ORIGIN}/widget-setup`);
  request.method = 'POST';
  request.headers = { Accept: 'application/json', Authorization: `Bearer ${SETUP_TICKET}`, 'X-Widget-Device': Keychain.get(SETUP_DEVICE_KEY) };
  request.timeoutInterval = 10;
  request.onRedirect = () => null;
  const { token } = await request.loadJSON();
  const status = request.response?.statusCode;
  if (status === 409 || status === 410 || status === 401) throw new Error('setup_invalid');
  if (status !== 200 || !/^[0-9a-f]{64}$/.test(token ?? '')) throw new Error('setup_unavailable');
  const connection = { origin: DEFAULT_ORIGIN, token };
  Keychain.set(SETTINGS_KEY, JSON.stringify(connection));
  Keychain.remove(SETUP_DEVICE_KEY);
  return connection;
}

function normalizeOrigin(text) {
  const url = text.trim().toLowerCase().replace(/\/$/, '');
  return /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url) ? url : null;
}

function cachedFile() {
  const file = FileManager.local();
  return { file, path: file.joinPath(file.cacheDirectory(), 'crypto-portfolio-v16.json') };
}

function clearCache() {
  try {
    const { file, path } = cachedFile();
    if (file.fileExists(path)) file.remove(path);
  } catch { /* The widget can run without local caching. */ }
}

async function requestPortfolio(connection) {
  const request = new Request(`${connection.origin}/portfolio`);
  request.headers = { Accept: 'application/json', Authorization: `Bearer ${connection.token}` };
  request.timeoutInterval = 10;
  request.onRedirect = () => null;
  let data;
  try { data = await request.loadJSON(); }
  catch { throw new Error('unavailable'); }
  const status = request.response?.statusCode;
  if (status === 401 || status === 403) throw new Error('unauthorized');
  if (data?.error === 'revolut_not_configured') throw new Error('revolut_not_configured');
  if (data?.error === 'exchange_not_configured' || data?.error === 'invalid_exchange') throw new Error('exchange_not_configured');
  if (status !== 200 || !validPortfolio(data)) throw new Error('unavailable');
  return data;
}

async function loadPortfolio(connection) {
  if (!connection) return { notice: 'Set up a connection' };
  try {
    const data = await requestPortfolio(connection);
    if (!data.stale) {
      try {
        const { file, path } = cachedFile();
        file.writeString(path, JSON.stringify({ origin: connection.origin, data }));
      } catch { /* Caching is optional. */ }
    }
    return { data };
  } catch (error) {
    if (error.message === 'unauthorized') {
      clearCache();
      return { notice: 'Check the widget token' };
    }
    if (error.message === 'revolut_not_configured') return { notice: 'Waiting for Revolut X' };
    if (error.message === 'exchange_not_configured') return { notice: 'Check the Worker exchange settings' };
    try {
      const { file, path } = cachedFile();
      const saved = file.fileExists(path) ? JSON.parse(file.readString(path)) : null;
      if (saved?.origin === connection.origin && validPortfolio(saved.data)) return { data: { ...saved.data, stale: true } };
    } catch { /* A damaged cache is discarded. */ }
    return { notice: 'Portfolio unavailable' };
  }
}

async function configureConnection() {
  const previous = settings();
  const alert = new Alert();
  alert.title = 'Connect your portfolio';
  alert.message = 'Enter your Worker URL and its separate widget token.';
  alert.addTextField('https://…workers.dev', previous?.origin ?? DEFAULT_ORIGIN);
  alert.addSecureTextField('Widget access token');
  alert.addAction('Save');
  alert.addCancelAction('Cancel');
  if (await alert.presentAlert() !== 0) return previous;

  const origin = normalizeOrigin(alert.textFieldValue(0));
  const token = alert.textFieldValue(1).trim();
  if (!origin || !/^[0-9a-f]{64}$/.test(token)) {
    await message('Check the URL and token', 'Enter an HTTPS origin and the full widget access token.');
    return previous;
  }
  const connection = { origin, token };
  try { await requestPortfolio(connection); }
  catch (error) {
    if (error.message === 'unauthorized') {
      await message('Token rejected', 'Use the widget access token configured in this Worker.');
      return previous;
    }
  }
  clearCache();
  Keychain.set(SETTINGS_KEY, JSON.stringify(connection));
  return connection;
}

async function message(title, body) {
  const alert = new Alert();
  alert.title = title;
  alert.message = body;
  alert.addAction('OK');
  await alert.presentAlert();
}

function text(ctx, value, x, y, w, h, size, tint, weight = 'regular', align = 'left') {
  const label = String(value);
  const fitted = Math.min(size, w / Math.max(1, label.length * 0.59));
  ctx.setFont(weight === 'bold' ? Font.boldSystemFont(fitted) : weight === 'medium' ? Font.mediumSystemFont(fitted) : Font.systemFont(fitted));
  ctx.setTextColor(new Color(tint));
  if (align === 'right') ctx.setTextAlignedRight();
  else ctx.setTextAlignedLeft();
  ctx.drawTextInRect(label, new Rect(x, y, w, h));
}

function pathFor(points) {
  const path = new Path();
  path.move(new Point(...points[0]));
  for (const point of points.slice(1)) path.addLine(new Point(...point));
  return path;
}

function chart(ctx, data, x, y, w, h, theme = { line: INK, width: 1.15 }) {
  const since = data.timestamp - 24 * 3600000;
  const rows = data.history.filter(p => p.timestamp >= since && p.timestamp <= data.timestamp && isNumber(p.totalValue)).sort((a, b) => a.timestamp - b.timestamp);
  if (rows.length < 2) {
    text(ctx, 'Collecting history', x, y, w, 13, 8.5, SECONDARY);
    return;
  }
  const values = rows.map(row => row.totalValue);
  const low = Math.min(...values), high = Math.max(...values);
  const margin = Math.max((high - low) * 0.12, high * 0.0002, 0.001);
  const baseline = y + h - 2;
  const start = Math.max(since, rows[0].timestamp);
  const span = Math.max(1, data.timestamp - start);
  const points = rows.map(row => [x + 1 + (row.timestamp - start) / span * (w - 4),
    baseline - (row.totalValue - low + margin) / (high - low + 2 * margin) * (h - 4)]);
  const [lastX, lastY] = points.at(-1);
  const area = pathFor([...points, [lastX, baseline], [points[0][0], baseline]]);
  area.closeSubpath();
  ctx.addPath(area);
  ctx.setFillColor(new Color(theme.line, 0.18));
  ctx.fillPath();
  ctx.addPath(pathFor(points));
  ctx.setStrokeColor(new Color(theme.line));
  ctx.setLineWidth(theme.width);
  ctx.strokePath();
  ctx.setFillColor(new Color(theme.line));
  ctx.fillEllipse(new Rect(lastX - 1.55, lastY - 1.55, 3.1, 3.1));
}

function pnlText(data) {
  return isNumber(data.profitLoss) ? `${signed(data.profitLoss, money)}  ·  ${signed(data.profitLossPercent, relative)}` :
    data.empty ? 'No crypto holdings' : !data.valuationComplete ? 'EUR price unavailable' : 'Cost basis incomplete';
}

function renderCanvas({ data, notice }, width = WIDTH) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, HEIGHT);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const content = width - 10;
  text(ctx, data?.stale ? 'Stale data' : TITLE, 5, 2, data ? width - 44 : content, 12, 8.7, INK, 'bold');
  if (!data) {
    text(ctx, notice, 5, 23, content, 30, 13.5, INK, 'medium');
    return ctx.getImage();
  }
  text(ctx, syncTime.format(data.timestamp), width - 39, 2, 34, 12, 8.7, SECONDARY, 'medium', 'right');
  const amount = money(data.totalValue);
  const amountSize = Math.min(25.5, content / (amount.length * 0.6));
  text(ctx, amount, 5, 12, content, 30, amountSize, INK, 'bold');
  text(ctx, pnlText(data), 5, 40, content, 13, 9.7, INK, 'medium');
  const assets = data.assets;
  const showShare = assets.length > 0 && assets.length <= 2 && assets.every(asset => asset.symbol.length <= 4 && isNumber(asset.allocationPercent));
  chart(ctx, data, 5, 52, showShare ? content - 46 : content, 16);
  if (showShare) {
    assets.forEach((asset, index) => {
      text(ctx, `${asset.symbol} ${share.format(asset.allocationPercent / 100)}`, width - 49, 49 + index * 9.5, 44, 11, 7.4, SECONDARY, 'medium', 'right');
    });
  }
  return ctx.getImage();
}

function box(ctx, x, y, w, h, tint) {
  ctx.setFillColor(new Color(tint));
  ctx.fillRect(new Rect(x, y, w, h));
}

function renderLargeCanvas({ data, notice }) {
  const ctx = new DrawContext();
  const width = 326, height = 330, x = 17, content = width - 2 * x;
  ctx.size = new Size(width, height);
  ctx.opaque = true;
  ctx.respectScreenScale = true;
  box(ctx, 0, 0, width, height, SURFACE);
  text(ctx, TITLE, x, 15, 168, 18, 11, SECONDARY, 'bold');
  if (!data) {
    text(ctx, notice, x, 53, content, 45, 21, INK, 'bold');
    return ctx.getImage();
  }
  const status = data.stale ? 'Stale data' : isNumber(data.change24h) ? 'Last 24h' : 'Since setup';
  text(ctx, status, 220, 15, 89, 18, 10.5, SECONDARY, 'medium', 'right');
  text(ctx, money(data.totalValue), x, 35, content, 57, 42, INK, 'bold');
  const pnlColor = isNumber(data.profitLoss) ? data.profitLoss < 0 ? NEGATIVE : POSITIVE : SECONDARY;
  text(ctx, pnlText(data), x, 93, content, 20, 13, pnlColor, 'medium');
  if (isNumber(data.change24h)) {
    text(ctx, `24h change  ${signed(data.change24h, money)}  ·  ${signed(data.change24hPercent, relative)}`, x, 117, content, 16, 10.5, SECONDARY);
  }
  for (const y of [145, 169, 193]) box(ctx, x, y, content, 0.75, DIVIDER);
  chart(ctx, data, x, 137, content, 66, { line: data.change24h < 0 ? NEGATIVE : POSITIVE, width: 1.65 });

  const assets = data.assets;
  let left = x;
  for (const asset of assets) {
    const value = asset.allocationPercent;
    if (!(value > 0)) continue;
    const span = Math.min(content * value / 100, width - x - left);
    if (span > 1) box(ctx, left, 214, span - 0.8, 3.5, COLORS[asset.symbol] ?? SECONDARY);
    left += span;
  }
  text(ctx, 'Holdings', x, 226, 115, 18, 12, SECONDARY, 'medium');
  if (assets.length > 2) text(ctx, `+${assets.length - 2} in overview`, 184, 226, 125, 18, 10, SECONDARY, 'regular', 'right');
  if (!assets.length) text(ctx, 'No crypto holdings', x, 250, content, 20, 12, SECONDARY);
  assets.slice(0, 2).forEach((asset, index) => {
    const y = 247 + index * 36;
    box(ctx, x, y + 3, 3, 24, COLORS[asset.symbol] ?? SECONDARY);
    text(ctx, asset.symbol, x + 10, y, 81, 16, 12, INK, 'bold');
    text(ctx, isNumber(asset.allocationPercent) ? share.format(asset.allocationPercent / 100) : '—', x + 10, y + 15, 81, 15, 10, SECONDARY);
    text(ctx, money(asset.currentValue), 132, y, 177, 16, 12, INK, 'medium', 'right');
    const known = isNumber(asset.profitLoss);
    const details = known ? `${signed(asset.profitLoss, money)}  ·  ${signed(asset.profitLossPercent, relative)}` : 'Cost unavailable';
    text(ctx, details, 132, y + 15, 177, 15, 10, known ? asset.profitLoss < 0 ? NEGATIVE : POSITIVE : SECONDARY, 'regular', 'right');
    if (index === 0 && assets.length > 1) box(ctx, x + 10, y + 32, content - 10, 0.75, DIVIDER);
  });
  return ctx.getImage();
}

function makeWidget(result, family = 'accessoryRectangular') {
  const widget = new ListWidget();
  widget.setPadding(0, 0, 0, 0);
  widget.url = URLScheme.forRunningScript();
  widget.refreshAfterDate = new Date(Date.now() + REFRESH_MS);
  if (family === 'large') {
    widget.backgroundColor = new Color(SURFACE);
    const image = widget.addImage(renderLargeCanvas(result));
    image.centerAlignImage();
    image.applyFittingContentMode();
    return widget;
  }

  widget.addAccessoryWidgetBackground = false;
  const row = widget.addStack();
  row.centerAlignContent();
  const canRefresh = family === 'accessoryRectangular' && typeof row.setAction === 'function' && parseInt(Device.systemVersion(), 10) >= 17;
  const buttonWidth = 30;
  const gap = 2;
  const contentWidth = canRefresh ? WIDTH - buttonWidth - gap : WIDTH;
  const image = row.addImage(renderCanvas(result, contentWidth));
  image.imageSize = new Size(contentWidth, HEIGHT);
  image.centerAlignImage();
  image.applyFittingContentMode();
  if (canRefresh) {
    row.spacing = gap;
    const refresh = row.addStack();
    refresh.size = new Size(buttonWidth, 42);
    refresh.centerAlignContent();
    refresh.cornerRadius = 9;
    refresh.backgroundColor = new Color(SECONDARY, 0.14);
    refresh.addSpacer();
    const icon = refresh.addText('↻');
    icon.font = Font.mediumSystemFont(18);
    icon.textColor = new Color(INK);
    refresh.addSpacer();
    refresh.setAction('Refresh portfolio', { id: 'refresh-portfolio' });
  }
  return widget;
}

async function showOverview(connection, result) {
  const table = new UITable();
  function populate(state) {
    table.removeAllRows();
    const header = new UITableRow();
    header.isHeader = true;
    header.height = 63;
    header.addText(state.data ? money(state.data.totalValue) : 'Crypto Portfolio', state.data ? pnlText(state.data) : state.notice);
    table.addRow(header);
    if (state.data) {
      const row = new UITableRow();
      row.addText(state.data.stale ? 'Stale data' : 'Last updated', new Date(state.data.timestamp).toLocaleString('en-IE'));
      table.addRow(row);
    }
    for (const asset of state.data?.assets ?? []) {
      const row = new UITableRow();
      row.height = 53;
      row.addText(asset.symbol, asset.quantityExact ?? String(asset.quantity));
      const amount = row.addText(money(asset.currentValue), isNumber(asset.profitLoss) ? `${signed(asset.profitLoss, money)} · ${signed(asset.profitLossPercent, relative)}` : 'Cost basis unavailable');
      amount.rightAligned();
      table.addRow(row);
    }
    const actions = [
      ['Refresh', async () => { result = await loadPortfolio(connection); populate(result); table.reload(); }],
      ['Connection settings', async () => { connection = await configureConnection(); result = await loadPortfolio(connection); populate(result); table.reload(); }],
      ['Preview Lock Screen widget', async () => {
        const widget = makeWidget(result);
        if (typeof widget.presentAccessoryRectangular === 'function') await widget.presentAccessoryRectangular();
      }],
      ['Preview large Home Screen widget', async () => {
        const widget = makeWidget(result, 'large');
        if (typeof widget.presentLarge === 'function') await widget.presentLarge();
      }],
    ];
    if (connection) actions.push(['Disconnect widget', async () => {
      const alert = new Alert();
      alert.title = 'Disconnect this iPhone?';
      alert.message = 'This removes the local token and cached portfolio.';
      alert.addDestructiveAction('Disconnect');
      alert.addCancelAction('Cancel');
      if (await alert.presentAlert() !== 0) return;
      if (Keychain.contains(SETTINGS_KEY)) Keychain.remove(SETTINGS_KEY);
      clearCache();
      connection = null;
      result = { notice: 'Set up a connection' };
      populate(result);
      table.reload();
    }]);
    for (const [label, action] of actions) {
      const row = new UITableRow();
      row.dismissOnSelect = false;
      row.addText(label);
      row.onSelect = action;
      table.addRow(row);
    }
  }
  populate(result);
  await table.present();
}

async function main() {
  let connection = settings();
  let notice;
  if (config.runsInApp && !connection) {
    if (SETUP_TICKET) {
      try { connection = await activateConnection(); }
      catch (error) {
        notice = error.message === 'setup_invalid' ? 'Activation code expired or used' : 'Connection failed. Run the script again.';
      }
    } else connection = await configureConnection();
  }
  const result = notice ? { notice } : await loadPortfolio(connection);
  if (config.runsInWidget) Script.setWidget(makeWidget(result, config.widgetFamily));
  else if (config.runsInApp) await showOverview(connection, result);
  Script.complete();
}

await main();
