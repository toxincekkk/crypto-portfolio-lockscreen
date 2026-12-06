# Connect your exchange

Choose one exchange per Worker. Use a dedicated API key with read access only and keep the API credentials in Cloudflare Worker secrets. Scriptable and the Android shortcut need only the Worker URL and your widget token.

## Revolut X

1. In a private folder outside the repository, generate a key pair with [OpenSSL](https://github.com/openssl/openssl/wiki/Binaries). On Unix-like systems, run `umask 077` first.

   ```bash
   openssl genpkey -algorithm ed25519 -out private.pem
   openssl pkey -in private.pem -pubout -out public.pem
   ```

2. Open [Revolut X API keys](https://exchange.revolut.com/account/api-keys). Create a key with **Account overview** access and paste all of `public.pem`, including the `BEGIN` and `END` lines. [Revolut X key setup guide](https://developer.revolut.com/docs/guides/crypto-exchange/get-started/create-an-api-key)
3. Use `EXCHANGE=revolut`. Set `EXCHANGE_API_KEY` to the API key issued by Revolut X and `EXCHANGE_API_SECRET` to the full contents of `private.pem`.

## Kraken Spot

1. In Kraken Pro, open **Settings → API → Create API key**. Under **Funds permissions**, select **Query** (also called **Query Funds**). Leave orders and withdrawals disabled. Use a key without an API-key-specific one-time password, which this integration does not send. [Kraken Pro API key guide](https://support.kraken.com/articles/how-to-create-an-api-key-on-kraken-pro) · [Balance API](https://docs.kraken.com/api-reference/account-data/get-account-balance)
2. Use `EXCHANGE=kraken`. Set `EXCHANGE_API_KEY` to the API key and `EXCHANGE_API_SECRET` to the Base64 private key issued by Kraken.

## Coinbase Advanced Trade

1. Create a **Secret API Key** in the [Coinbase Developer Platform](https://portal.cdp.coinbase.com/api-keys/secret). Select your portfolio and grant **View** access. Select **ECDSA** as the signature algorithm. [Coinbase key setup guide](https://docs.cdp.coinbase.com/coinbase-app/authentication-authorization/api-key-authentication) · [Advanced Trade account permissions](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/accounts/list-accounts)
2. Use `EXCHANGE=coinbase`. Set `EXCHANGE_API_KEY` to the full key name (`organizations/…/apiKeys/…`) and `EXCHANGE_API_SECRET` to the full ECDSA private PEM from Coinbase, including its `BEGIN` and `END` lines.

## Binance Spot

1. Open [Binance API Management](https://www.binance.com/en/my/settings/api-management) and choose **Create API → System generated** for an HMAC key. Use **Enable Reading** only. [Binance key setup guide](https://www.binance.com/en/support/faq/detail/360002502072) · [Spot account API](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/account-endpoints#account-information-user_data)
2. Use `EXCHANGE=binance`. Set `EXCHANGE_API_KEY` to the API Key and `EXCHANGE_API_SECRET` to the Secret Key.

This adapter covers the Spot wallet on Binance.com. Binance.US uses a separate API. Binance.com API access can vary by region and by the Worker’s outgoing network location.

## Finish setup

Return to [Deploy the Worker](../README.md#2-deploy-the-worker) with your exchange ID, the two exchange credentials, and your widget token.

Each adapter supplies balances and available EUR valuations to the same iPhone widgets and Android shortcut. The Worker records portfolio snapshots from your first successful sync. A full 24-hour chart needs a day of snapshots. Revolut X uses completed transactions to update the entry price for purchases in EUR and sales, and also supports detailed trades, transaction summaries, and candlestick endpoints. The other exchanges use the [optional entry prices](../README.md#quick-start) you supply for unrealized P&L.
