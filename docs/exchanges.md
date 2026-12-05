# Connect another exchange

This repository ships a Revolut X adapter. The iPhone layouts and Android shortcut can display another exchange if its adapter returns the same authenticated EUR portfolio response. Each exchange uses its own key format, permissions, signing, balance schema, and market endpoints.

## Exchanges with read-only balance access

| Exchange | Minimum access to look for | Balance endpoint |
| --- | --- | --- |
| Kraken Spot | **Query Funds** on an API key. Leave orders and withdrawals disabled. | [`POST /0/private/Balance`](https://docs.kraken.com/api-reference/account-data/get-account-balance) |
| Coinbase Advanced Trade | CDP key scoped to your portfolio with **view** access. Leave trade and transfer access disabled. | [`GET /api/v3/brokerage/accounts`](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/accounts/list-accounts) |
| Binance Spot | An API Management key with read access to **USER_DATA**. Keep trading and withdrawals disabled. | [`GET /api/v3/account`](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/account-endpoints#account-information-user_data) |

Availability may differ by country, account type, and provider. Verify the permissions for the particular account before generating a key. [Kraken API key permissions](https://support.kraken.com/articles/how-to-create-an-api-key-on-kraken-pro) · [Coinbase Advanced Trade endpoints](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/rest-api) · [Binance Spot request security](https://developers.binance.com/en/docs/products/spot/rest-api)

## Adapter checklist

1. Implement the exchange’s documented signing and balance read in your Worker, using the [Revolut X client](../src/revolut.mjs) as a structural example. Kraken uses a signed `POST` to read balances. Match the intent and permissions of the endpoint, even when the exchange’s read method uses `POST`.
2. Read all balance pages. Normalize symbols and available, reserved, and staked amounts according to that exchange’s meaning of each field. Include each unit only once.
3. Use public market quotes to calculate EUR values. Supply a clearly labeled conversion path when necessary. Return `null` for valuation and cost basis when you cannot determine them reliably.
4. Preserve the Widget API’s HTTPS bearer-token interface, `/portfolio` response fields, timestamps, stale behavior, and EUR currency. Identify the exchange in the `source` field. Keep exchange credentials in Worker Secrets.
5. Test authentication, fresh and stale data, and an empty account before pointing a widget at the new Worker. Disable trade, transfer, and withdrawal permissions on the key.

The three alternatives above are documented starting points for adapters. The repository’s ready-to-deploy backend authenticates to Revolut X.
