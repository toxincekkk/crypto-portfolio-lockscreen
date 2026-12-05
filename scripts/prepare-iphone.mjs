import { createHmac, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const TEMPLATE = new URL('../Crypto_Portfolio_V16.js', import.meta.url);
const OUTPUT = new URL('../Crypto_Portfolio_V16.txt', import.meta.url);
const TOKEN = /^[0-9a-f]{64}$/;
const ORIGIN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ORIGIN_SLOT = "const DEFAULT_ORIGIN = '';";
const TICKET_SLOT = "const SETUP_TICKET = '';";

function workerOrigin(url) {
  const origin = url?.trim().toLowerCase().replace(/\/$/, '');
  if (!ORIGIN.test(origin ?? '')) throw new Error('Use the HTTPS Worker origin from your Cloudflare dashboard, without a path.');
  return origin;
}

export function prepareIphoneScript(template, url, token, now = Date.now()) {
  const origin = workerOrigin(url);
  if (!TOKEN.test(token)) throw new Error('The widget token must be 64 lowercase hexadecimal characters.');
  if (!template.includes(ORIGIN_SLOT) || !template.includes(TICKET_SLOT)) throw new Error('Use the unconfigured iPhone script from this checkout.');

  const expires = Math.floor(now / 1000) + 2 * 60 * 60;
  const body = `setup1.${expires}.${randomBytes(16).toString('hex')}`;
  const signature = createHmac('sha256', token).update(body).digest('hex');
  return {
    script: template.replace(ORIGIN_SLOT, `const DEFAULT_ORIGIN = ${JSON.stringify(origin)};`)
      .replace(TICKET_SLOT, `const SETUP_TICKET = '${body}.${signature}';`),
    expiresAt: new Date(expires * 1000),
  };
}

async function readWidgetToken() {
  if (!process.stdin.isTTY) throw new Error('Run this command in an interactive terminal so you can enter the widget token privately.');
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
  const cancelled = new AbortController();
  terminal.once('SIGINT', () => cancelled.abort());
  terminal.once('close', () => cancelled.abort());
  process.stdout.write('Widget token (hidden). Paste it and press Enter: ');
  try {
    return (await terminal.question('', { signal: cancelled.signal })).trim();
  } finally {
    terminal.close();
    process.stdout.write('\n');
  }
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/prepare-iphone.mjs <your HTTPS Worker origin>');
  const origin = workerOrigin(process.argv[2]);
  const token = await readWidgetToken();
  if (!TOKEN.test(token)) throw new Error('The widget token must be 64 lowercase hexadecimal characters.');

  const response = await fetch(`${origin}/portfolio`, {
    headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new Error('Could not reach the Worker. Check its HTTPS URL and retry.');
  });
  if (!response.ok) throw new Error(`Portfolio verification returned HTTP ${response.status}. Check the Worker URL and its secrets.`);
  const portfolio = await response.json().catch(() => null);
  if (portfolio?.currency !== 'EUR' || portfolio.stale !== false || !Array.isArray(portfolio.assets)) {
    throw new Error('The Worker did not return a fresh portfolio. Check its exchange connection.');
  }

  const template = await readFile(TEMPLATE, 'utf8');
  const { script, expiresAt } = prepareIphoneScript(template, origin, token);
  await writeFile(OUTPUT, script, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  console.log(`Created ${fileURLToPath(OUTPUT)}. Pairing expires at ${expiresAt.toLocaleString()} (local time).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    if (error.code === 'EEXIST') console.error('Move or remove the previous Crypto_Portfolio_V16.txt before creating a new copy.');
    else console.error(error.name === 'AbortError' ? 'Setup cancelled.' : `Could not prepare the iPhone script. ${error.message}`);
    process.exitCode = 1;
  }
}
