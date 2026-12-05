# Crypto Portfolio Lock Screen

A read-only Revolut X portfolio widget for iPhone, with a transparent Lock Screen layout and a large Home Screen dashboard. Both show EUR value, unrealized P&L, and a 24-hour chart. The large widget also breaks down individual holdings, allocation, and 24-hour change. Android can use the same backend with a tap-to-view shortcut.

**Revolut X → Cloudflare Worker → Scriptable**

![Two iPhone widget layouts with demo data. The transparent Lock Screen widget shows €1,340.75, P&L and a sparkline. The large Home Screen dashboard adds 24-hour change, an expanded chart and illustrative BTC and ETH holdings.](assets/widget-previews.png)

[Deploy the Worker](#2-deploy-your-worker) · [Add the iPhone widgets](#3-add-your-iphone-widgets) · [Set up Android](docs/android.md) · [Use another exchange](docs/exchanges.md)

| Surface | Shown |
| --- | --- |
| iPhone Lock Screen | Total, unrealized P&L, 24-hour sparkline, and up to two allocation percentages |
| iPhone Home Screen, Large | Total, P&L, 24-hour change, chart, and detailed holdings |
| Android Home Screen | Tap-to-view EUR portfolio summary using HTTP Shortcuts |

## 1. Create a read-only Revolut X key

With OpenSSL installed, generate an Ed25519 key pair in a private folder **outside this repository**. On Unix-like systems, set `umask 077` first.

```bash
openssl genpkey -algorithm ed25519 -out private.pem
openssl pkey -in private.pem -pubout -out public.pem
```

Open the Revolut X API keys page. Paste the complete contents of `public.pem`, including the `BEGIN` and `END` lines. Enable **Account overview** only and leave spot trading disabled. Keep the newly issued API key and `private.pem` private. [Revolut X API keys guide](https://developer.revolut.com/docs/guides/crypto-exchange/get-started/create-an-api-key)

## 2. Deploy your Worker

You need Node.js 24, a Cloudflare account with Workers, and Wrangler access. The project uses a SQLite-backed Durable Object, which is available on Workers Free. [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

```bash
npm ci
npm test
npx wrangler login
npm run deploy
```

Wrangler prints your Worker URL. If `crypto-portfolio-api` is already taken in your account, change the name in `wrangler.jsonc` before deploying. Run the following commands from the repository root:

```bash
npx wrangler secret put REVOLUT_API_KEY
npx wrangler secret put WIDGET_ACCESS_TOKEN
```

Enter your Revolut X API key at the first prompt. For the second, generate **32 random bytes encoded as 64 lowercase hexadecimal characters** and save the value in your password manager. It is the widget’s access token and goes into Scriptable. Add the private PEM directly from your private folder:

```bash
npx wrangler secret put REVOLUT_PRIVATE_KEY < /path/to/private.pem
```

In PowerShell, use `Get-Content -Raw -LiteralPath 'C:\path\to\private.pem' | npx wrangler secret put REVOLUT_PRIVATE_KEY` instead. Keep all three values in Worker Secrets. [Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

### Optional cost basis

The Worker returns `null` for unrealized P&L when it cannot verify an entry price. You can set confirmed quantities and entry prices using a fourth optional secret:

```bash
npx wrangler secret put PORTFOLIO_REFERENCE
```

Enter a JSON object in this format using your own confirmed values. The numbers below are examples.

```json
{"BTC":{"quantity":"0.01","price":"60000.00"},"ETH":{"quantity":"0.2","price":"2500.00"}}
```

If the balance changes, the Worker stops applying that reference until you confirm a matching cost basis. The exchange transaction endpoint reports net amounts, and a complete account history is required before reconstructing acquisition costs.

## 3. Add your iPhone widgets

1. Copy `Crypto_Portfolio_V16.js` into a new script in Scriptable and run it inside the app.
2. Enter the Worker’s HTTPS origin and the **widget access token**. Scriptable stores the token in Keychain.
3. **Lock Screen**. Edit your lock screen, add the rectangular **Scriptable** widget, and select the new script.
4. **Home Screen**. Edit your Home Screen, add a **Scriptable** widget in **Large** size, then edit that widget and select the same script. Scriptable chooses the layout from the widget size.
5. Tap either widget to open the full overview and refresh manually. Inside Scriptable, the overview also provides previews of both layouts.

The script asks iOS to consider reloading after five minutes. WidgetKit controls the actual schedule. Apple says frequently viewed widgets typically reload every 15–60 minutes. The Worker records portfolio snapshots every 15 minutes. A full 24-hour chart needs a day of observations. [Scriptable widget documentation](https://scriptable.app/docs/reference/listwidget/) · [Apple WidgetKit update behavior](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date/)

## 4. Set up Android

Deploy the same Worker, then follow the [Android guide](docs/android.md) to add a free HTTP Shortcuts Home Screen shortcut. A copy-ready script formats the API response as a portfolio dialog with the EUR value, available P&L, and individual holdings.

## What the backend does

- Uses the balance API’s `total` field to count staked and reserved units once. Excludes fiat and positions worth less than €0.01. Set the optional `EXCLUDED_ASSETS` Worker variable to a comma-separated list to omit additional assets.
- Prices positions at the Revolut X EEA bid/ask midpoint where an EUR market exists. An available EUR conversion path is used when possible. Missing prices and incomplete cost basis are visible in the API output.
- Signs an explicit set of Revolut X `GET` requests with Ed25519. Portfolio responses require a bearer token and use `Cache-Control: private, no-store`.
- Stores private snapshots and serves the last successful response as stale during an upstream outage. A verified empty portfolio can show zero. A failed request never does.
- Reads portfolio and market data. The implementation contains no routes for placing orders or moving assets.

| Route | Result |
| --- | --- |
| `GET /health` | Public health check |
| `GET /portfolio` | Authenticated balances and EUR valuation |
| `GET /history?hours=24` | Authenticated portfolio snapshots, with 168- and 720-hour windows also supported |
| `GET /market?symbol=BTC&hours=24` | Authenticated EUR quote and candlesticks |
| `GET /history?trades=BTC&quote=EUR&days=30` | Authenticated exchange trades |
| `GET /history?transactions=BTC&days=30` | Authenticated account transaction summaries |
| `GET /diagnostics` | Authenticated sync status |

To revoke access, rotate or remove `WIDGET_ACCESS_TOKEN` on Cloudflare. Revoke the Revolut X key and remove the Worker’s Revolut credentials when you stop using the integration. The widget shows financial information on the lock screen, so review what is visible on your device before enabling it. [Revolut X request authentication](https://developer.revolut.com/docs/guides/crypto-exchange/get-started/authenticate-requests)
