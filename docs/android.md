# Android setup

Use the same Worker with [HTTP Shortcuts](https://http-shortcuts.rmy.ch/), a free, open-source Android app. The Home Screen shortcut fetches your current portfolio when tapped and opens a formatted summary. Android uses this tap-to-view shortcut. The continuously displayed chart layouts in the README use Scriptable on iPhone.

## Set up the shortcut

1. Deploy your Worker and configure its secrets using the [main setup guide](../README.md#2-deploy-the-worker).
2. Install HTTP Shortcuts from [Google Play](https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts) or [F-Droid](https://f-droid.org/packages/ch.rmy.android.http_shortcuts/).
3. Create a regular HTTP shortcut named **Crypto Portfolio**. Set the method to `GET` and the URL to `https://YOUR-WORKER.workers.dev/portfolio`, using your own Worker URL.
4. Choose **Bearer Authentication** and enter your **widget access token**. If your version shows custom headers instead, add the header `Authorization` with value `Bearer YOUR_WIDGET_TOKEN`. Use one method. Keep the token out of the URL and do not export a configured shortcut with credentials.
5. In **Response Handling**, select **Silent** to suppress the raw JSON display. In the **Run on Success** scripting block, paste [the portfolio dialog script](../examples/android-portfolio-dialog.js). Run the shortcut once inside the app. It should open a dialog with your EUR total, P&L when available, and individual valuations.
6. Add the configured shortcut to your Android Home Screen through HTTP Shortcuts or your launcher's widget picker. Tap it to refresh and see the summary.

For `401` responses, check the Worker URL and widget access token. For a `503`, check your [exchange ID and credentials](exchanges.md), then retry. An exchange outage can also cause a `503`. [HTTP Shortcuts scripting](https://http-shortcuts.rmy.ch/scripting) · [HTTP Shortcuts troubleshooting](https://http-shortcuts.rmy.ch/faq)
