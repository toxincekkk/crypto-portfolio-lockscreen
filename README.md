# Crypto Portfolio Lock Screen

A read-only Revolut X portfolio widget for iPhone, with a transparent Lock Screen layout and a large Home Screen dashboard. Both show EUR value, unrealized P&L, and a 24-hour chart. The large widget also breaks down individual holdings, allocation, and 24-hour change. Android can use the same backend with a tap-to-view shortcut.

**Revolut X → Cloudflare Worker → Scriptable**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/toxincekkk/crypto-portfolio-lockscreen)

![Two iPhone widget layouts with demo data. The transparent Lock Screen widget shows €1,340.75, P&L and a sparkline. The large Home Screen dashboard adds 24-hour change, an expanded chart and illustrative BTC and ETH holdings.](assets/widget-previews.png)

[Quick start](#quick-start) · [Copy the iPhone script][iphone-script] · [Install Scriptable][scriptable] · [Android setup](docs/android.md) · [Other exchanges](docs/exchanges.md)

| Surface | Shown |
| --- | --- |
| iPhone Lock Screen | Total, unrealized P&L, 24-hour sparkline, and up to two allocation percentages |
| iPhone Home Screen, Large | Total, P&L, 24-hour change, chart, and detailed holdings |
| Android Home Screen | Tap-to-view EUR portfolio summary using HTTP Shortcuts |

## Quick start

### 1. Get your Revolut X key

Run these commands in a private folder outside the repository. You need [OpenSSL][openssl]. On Unix-like systems, run `umask 077` first.

```bash
openssl genpkey -algorithm ed25519 -out private.pem
openssl pkey -in private.pem -pubout -out public.pem
openssl rand -hex 32
```

The last command prints your **widget token**. Save it in your password manager. Then open [Revolut X → API keys][revolut-keys], create a key with **Account overview** only, and paste all of `public.pem`, including the `BEGIN` and `END` lines. Save the API key Revolut X gives you. [Revolut X key setup guide][revolut-guide]

### 2. Deploy the Worker

1. Click [Deploy to Cloudflare][deploy] and follow the setup in your own Cloudflare and GitHub accounts. Cloudflare creates a repository in your account, deploys the Worker, and provisions its SQLite storage. The project supports the [Workers Free plan][workers-free].
2. Enter these three values as **secrets**. If the deploy form skips the fields, open [Workers & Pages][workers-dashboard] → your Worker → **Settings → Variables and Secrets**. Select **Add**, choose the **Secret** type, enter the values, and select **Deploy**. Paste the PEM with its line breaks. [Cloudflare secrets guide][cloudflare-secrets]

   | Secret name | Value |
   | --- | --- |
   | `REVOLUT_API_KEY` | The API key issued by Revolut X |
   | `REVOLUT_PRIVATE_KEY` | The full contents of `private.pem` |
   | `WIDGET_ACCESS_TOKEN` | The 64-character widget token from step 1 |

3. Copy your Worker’s HTTPS address from its overview page. Open that address with `/health` appended to check that it responds with `{"status":"ok"}`.

<details>
<summary>Deploy from the terminal instead</summary>

With [Node.js 24][node] installed, clone the repository or [download the ZIP][repo-zip]. Open a terminal in the project folder and run:

```bash
npm ci
npx wrangler login
npm run deploy
```

Wrangler prints your Worker URL. If `crypto-portfolio-api` is already taken in your account, change the name in `wrangler.jsonc` before deploying. Add the secrets in the Cloudflare dashboard as described above, or set them with Wrangler:

```bash
npx wrangler secret put REVOLUT_API_KEY
npx wrangler secret put WIDGET_ACCESS_TOKEN
```

Enter your Revolut X API key at the first prompt. For the second, generate **32 random bytes encoded as 64 lowercase hexadecimal characters** and save the value in your password manager. It is the widget’s access token and goes into Scriptable. Add the private PEM directly from your private folder:

```bash
npx wrangler secret put REVOLUT_PRIVATE_KEY < /path/to/private.pem
```

In PowerShell, use `Get-Content -Raw -LiteralPath 'C:\path\to\private.pem' | npx wrangler secret put REVOLUT_PRIVATE_KEY` for the PEM. Run `npm test` when making local changes.

</details>

### 3. Add your widget

**iPhone**

1. [Install Scriptable][scriptable] and open the [copy-ready script][iphone-script]. Copy the code into a new Scriptable script and run it inside the app.
2. Enter your **Worker URL** and **widget token**. Scriptable stores the token in Keychain.
3. Add the **rectangular Scriptable widget** to the Lock Screen or the **large Scriptable widget** to the Home Screen, then select your script. Tap either widget to open the full overview and refresh manually.

**Android**

Install [HTTP Shortcuts from Google Play][android-play] or [F-Droid][android-fdroid], then follow the [Android guide](docs/android.md) to add a tap-to-view Home Screen shortcut.

<details>
<summary>How often does the widget refresh?</summary>

The script asks iOS to consider reloading after five minutes. WidgetKit controls the actual schedule. Apple says frequently viewed widgets typically reload every 15–60 minutes. The Worker records portfolio snapshots every 15 minutes. A full 24-hour chart needs a day of observations. [Scriptable widget documentation][scriptable-widgets] · [Apple WidgetKit update behavior][widgetkit]

</details>

<details>
<summary>Add optional entry prices for unrealized P&amp;L</summary>

The Worker returns `null` for unrealized P&L when it cannot verify an entry price. Add a secret named `PORTFOLIO_REFERENCE` in the Cloudflare dashboard or run `npx wrangler secret put PORTFOLIO_REFERENCE`. Use your own confirmed quantities and entry prices. These numbers are examples.

```json
{"BTC":{"quantity":"0.01","price":"60000.00"},"ETH":{"quantity":"0.2","price":"2500.00"}}
```

If the balance changes, the Worker waits for a new confirmed cost basis. The exchange transaction endpoint reports net amounts, and reconstructing acquisition costs requires a complete account history.

</details>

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

[deploy]: https://deploy.workers.cloudflare.com/?url=https://github.com/toxincekkk/crypto-portfolio-lockscreen
[revolut-keys]: https://exchange.revolut.com/account/api-keys
[revolut-guide]: https://developer.revolut.com/docs/guides/crypto-exchange/get-started/create-an-api-key
[openssl]: https://github.com/openssl/openssl/wiki/Binaries
[workers-dashboard]: https://dash.cloudflare.com/?to=/:account/workers-and-pages
[workers-free]: https://developers.cloudflare.com/workers/platform/pricing/
[cloudflare-secrets]: https://developers.cloudflare.com/workers/configuration/secrets/
[node]: https://nodejs.org/en/download
[repo-zip]: https://github.com/toxincekkk/crypto-portfolio-lockscreen/archive/refs/heads/main.zip
[iphone-script]: https://raw.githubusercontent.com/toxincekkk/crypto-portfolio-lockscreen/main/Crypto_Portfolio_V16.js
[scriptable]: https://apps.apple.com/app/scriptable/id1405459188
[android-play]: https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts
[android-fdroid]: https://f-droid.org/packages/ch.rmy.android.http_shortcuts/
[scriptable-widgets]: https://scriptable.app/docs/reference/listwidget/
[widgetkit]: https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date/
