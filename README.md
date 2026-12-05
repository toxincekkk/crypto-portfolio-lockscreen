# Crypto Portfolio Lock Screen

A read-only crypto portfolio widget for iPhone that works with **Revolut X, Kraken Spot, Coinbase Advanced Trade, and Binance Spot**. It has a transparent Lock Screen layout and a large Home Screen dashboard. Both show EUR value, unrealized P&L when you provide entry prices, and a 24-hour chart. The large widget adds individual holdings, allocation, and 24-hour change. Android can use the same backend with a tap-to-view shortcut.

**Your exchange → Cloudflare Worker → Scriptable**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/toxincekkk/crypto-portfolio-lockscreen)

> [!TIP]
> **Install with AI.** [Copy the setup prompt](#set-up-with-an-ai-assistant) into an assistant that can use your computer. It can help you deploy the Worker, connect your exchange, and set up your phone.

![Two iPhone widget layouts with demo data. The transparent Lock Screen widget shows €1,340.75, P&L and a sparkline. The large Home Screen dashboard adds 24-hour change, an expanded chart and illustrative BTC and ETH holdings.](assets/widget-previews.png)

[Quick start](#quick-start) · [Set up with an AI assistant](#set-up-with-an-ai-assistant) · [Exchange setup](docs/exchanges.md) · [Copy the iPhone script][iphone-script] · [Install Scriptable][scriptable] · [Android setup](docs/android.md)

| Surface | Shown |
| --- | --- |
| iPhone Lock Screen | Total, unrealized P&L, 24-hour sparkline, last update time, and tap-to-refresh on supported versions |
| iPhone Home Screen, Large | Total, P&L, 24-hour change, chart, and detailed holdings |
| Android Home Screen | Tap-to-view EUR portfolio summary using HTTP Shortcuts |

## Quick start

### 1. Choose your exchange

Choose one exchange per Worker. Use its guide to create a read-only API key and save the two credentials for step 2.

| Exchange | Set `EXCHANGE` to | API key setup |
| --- | --- | --- |
| Revolut X | `revolut` | [Account overview key and Ed25519 PEM](docs/exchanges.md#revolut-x) |
| Kraken Spot | `kraken` | [API key with Query Funds access](docs/exchanges.md#kraken-spot) |
| Coinbase Advanced Trade | `coinbase` | [CDP key with View access and ECDSA](docs/exchanges.md#coinbase-advanced-trade) |
| Binance Spot | `binance` | [System-generated HMAC key with Enable Reading](docs/exchanges.md#binance-spot) |

Generate a separate **widget token** with [OpenSSL][openssl], or use a password manager that can generate 64 random lowercase hexadecimal characters. Save it alongside your API credentials.

```bash
openssl rand -hex 32
```

### 2. Deploy the Worker

1. Click [Deploy to Cloudflare][deploy] and follow the setup in your own Cloudflare and GitHub accounts. Cloudflare creates a repository in your account, deploys the Worker, and provisions its SQLite storage. The project supports the [Workers Free plan][workers-free].
2. Set these four values. If the deploy form skips the fields, open [Workers & Pages][workers-dashboard] → your Worker → **Settings → Variables and Secrets**. Select **Add** for each value and then **Deploy**. Paste private PEMs with their line breaks and `BEGIN` and `END` lines. [Cloudflare secrets guide][cloudflare-secrets]

   | Name | Type | Value |
   | --- | --- | --- |
   | `EXCHANGE` | Text or Secret | Your exchange ID from step 1. Replace the `revolut` default with `kraken`, `coinbase`, or `binance` if you chose that exchange. |
   | `EXCHANGE_API_KEY` | Secret | The API key or key name issued by your exchange |
   | `EXCHANGE_API_SECRET` | Secret | The private PEM or API secret from your exchange guide |
   | `WIDGET_ACCESS_TOKEN` | Secret | The 64-character widget token from step 1 |

3. Copy your Worker’s HTTPS address from its overview page. Open that address with `/health` appended to check the deployment. Open the widget in step 3 to verify exchange access.

Existing Revolut X deployments can keep `REVOLUT_API_KEY` and `REVOLUT_PRIVATE_KEY`. The Worker uses them when both `EXCHANGE_API_*` fields are empty and the selected exchange is Revolut X.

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
npx wrangler secret put EXCHANGE
npx wrangler secret put EXCHANGE_API_KEY
npx wrangler secret put WIDGET_ACCESS_TOKEN
```

Enter the exchange ID, API key and widget token in order. With Kraken or Binance, run `npx wrangler secret put EXCHANGE_API_SECRET` and paste the secret key at the prompt. With Revolut X or Coinbase, import the private PEM from your private folder.

```bash
npx wrangler secret put EXCHANGE_API_SECRET < /path/to/private.pem
```

In PowerShell, use `Get-Content -Raw -LiteralPath 'C:\path\to\private.pem' | npx wrangler secret put EXCHANGE_API_SECRET` for the PEM. Run `npm test` when making local changes.

</details>

### 3. Add your widget

**iPhone**

1. [Install Scriptable][scriptable] and open the [copy-ready script][iphone-script]. Copy the code into a new Scriptable script and run it inside the app.
2. Enter your **Worker URL** and **widget token**. Scriptable stores the token in Keychain.
3. Add the **rectangular Scriptable widget** to the Lock Screen or the **large Scriptable widget** to the Home Screen, then select your script. The Lock Screen shows the last portfolio update in your device’s local time. If you already have the widget, replace the code in the existing Scriptable script to keep its connection.
4. On iOS 17 or later with Scriptable 1.8 or later, the rectangular widget adds a **↻** button. Authenticate with Face ID or your passcode if iOS asks. The button reloads the widget in place. The overview also has a manual refresh. [Scriptable widget actions][scriptable-actions] · [Apple interactive widgets][widgetkit-actions]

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

If the balance changes, the Worker waits for a new confirmed cost basis. Reconstructing acquisition costs requires a complete account history.

</details>

## Set up with an AI assistant

Paste this prompt into an assistant that can use your computer or terminal. Keep the GitHub link in the prompt so it can read the current instructions.

```text
Set up this crypto portfolio widget for me on my computer.
https://github.com/toxincekkk/crypto-portfolio-lockscreen

Read the current README and exchange setup guide from the repository. Ask which supported exchange I use, whether I already have a read-only key, and whether I use iPhone or Android if you do not already know.

Check my OS and prerequisites. Perform the setup steps you can on this computer using my own GitHub and Cloudflare accounts. Use Deploy to Cloudflare if available, or clone the repository and follow the documented Wrangler setup. On Windows, use npm.cmd and npx.cmd if PowerShell blocks the script launchers.

Guide me through any sign-in or approval that needs my interaction. Use only a read-only exchange key. Let me enter exchange credentials and the widget token directly into the relevant Cloudflare Secrets and phone fields. Keep API keys, private PEMs, and tokens out of chat, URLs, Git, and command output.

Verify the Worker responds at /health, then walk me through connecting my phone and confirming that its portfolio loads. Tell me which steps still need my input if you cannot access the phone or complete sign-in.
```

## What the backend does

- Reads balances using each exchange’s spot or account balance API. Excludes fiat and positions worth less than €0.01. Set the optional `EXCLUDED_ASSETS` Worker variable to a comma-separated list to omit additional assets.
- Prices positions at the exchange’s bid/ask midpoint. Uses a direct EUR pair or an available conversion path. Missing prices and incomplete cost basis are visible in the API output.
- Signs read-only requests using the selected exchange’s authentication scheme. Portfolio responses require a bearer token and use `Cache-Control: private, no-store`.
- Stores private snapshots and serves the last successful response as stale during an upstream outage. A verified empty portfolio can show zero. A failed request never does.
- Reads portfolio and market data. The implementation contains no routes for placing orders or moving assets.

| Route | Result |
| --- | --- |
| `GET /health` | Public health check |
| `GET /portfolio` | Authenticated balances and EUR valuation |
| `GET /history?hours=24` | Authenticated portfolio snapshots, with 168- and 720-hour windows also supported |
| `GET /market?symbol=BTC` | Authenticated EUR quote. Add `hours=24` for Revolut X candlesticks. |
| `GET /history?trades=BTC&quote=EUR&days=30` | Authenticated exchange trades for Revolut X |
| `GET /history?transactions=BTC&days=30` | Authenticated account transaction summaries for Revolut X |
| `GET /diagnostics` | Authenticated sync status |

To revoke widget access, rotate or remove `WIDGET_ACCESS_TOKEN` in Cloudflare. When disconnecting the integration, revoke the API key in your exchange account and remove its credentials from the Worker. The Lock Screen widget displays financial information on your device.

[deploy]: https://deploy.workers.cloudflare.com/?url=https://github.com/toxincekkk/crypto-portfolio-lockscreen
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
[scriptable-actions]: https://scriptable.app/docs/reference/widgetstack/#setactiontitle-options
[widgetkit]: https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date/
[widgetkit-actions]: https://developer.apple.com/documentation/widgetkit/adding-interactivity-to-widgets-and-live-activities
