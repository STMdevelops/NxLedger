# NxLedger

NxLedger is a self-hosted portfolio dashboard, the "investment engine": one
place to see an entire portfolio across Trading 212, Revolut X and Base
wallets, without relying on any third-party portfolio reporting service.

## What it does

- **Dashboard**: total portfolio value in GBP, with a per-source breakdown
  (Trading 212, Revolut X, Base wallets), and holdings per source with
  quantity, current value, cost basis where the API supplies it, and gain or
  loss.
- **Transactions**: history pulled automatically per source: Trading 212
  orders and dividends, Revolut X historical orders, Base transfers with the
  gas fee shown per transaction.
- **Watchlist**: every asset found in holdings or transactions is added to
  a Watchlist tab automatically, with its current GBP price where one is
  known. Removing an asset keeps it removed on later refreshes.
- **Settings**: add Base wallet addresses, enter a Trading 212 API key and
  secret, and enter a Revolut X read-only API key with its Ed25519 private
  key. Refresh on open and pull to refresh. Loading, offline and API failure
  states are shown, and a failed refresh keeps the last loaded data with a
  warning.

## Local-first and read-only

There is no backend, no account and no third-party reporting service. All
credentials and wallet addresses are entered by the user on their own device
and stored on-device only: secrets in expo-secure-store (device keychain or
keystore) on iOS and Android, settings in AsyncStorage. On web, SecureStore
is unavailable, so secrets fall back to AsyncStorage and the Settings screen
says so.

**The app only ever calls read endpoints.** It never calls any
order-placement, trading, cancellation or withdrawal endpoint on any source.
No key, secret, wallet address or credential is ever in this repository, in
tests, or in logs.

## Data sources

- **Base wallets**: token balances, transfers and gas fees via the Etherscan
  API v2 (chain 8453). Verified 30 November 2026: the v2 endpoint without an
  API key answers "Free API access is not supported for this chain", and the
  legacy api.basescan.org v1 endpoint is deprecated, so a free Etherscan API
  key is required and is entered in Settings. Token holdings are derived from
  transfer history (received minus sent). Prices for low-cap tokens come from
  the Dexscreener public API, priced in USD and converted to GBP using the
  GBP price of USDT from CoinGecko.
- **Trading 212**: public REST API (beta, free, docs.trading212.com).
  Positions, account cash, order history and dividend history. Covers Invest
  and ISA accounts only, not CFD or SIPP. Auth is HTTP Basic with the API key
  as username and the API secret as password, generated in the Trading 212
  app under Settings, API. Note the same key is able to place orders on a
  live account; this app only calls the read endpoints.
- **Revolut X**: REST API at https://revx.revolut.com/api/
 (see: https://developer.revolut.com/docs/api/revolut-x-crypto-exchange.)
  Authenticated endpoints return balances, sub-accounts, orders, fills and trades.
  The API key is created in the Revolut X web app and should be scoped read-only.
  Requests are signed Ed25519 (X-Revx-API-Key, X-Revx-Timestamp,
  X-Revx-Signature): the signed message is timestamp + method + path +
  query + body with no separators, the path starts from `/api`, and the
  signature is Base64-encoded. The private key is entered as hex, base64 or
  a PEM block (32 bytes). Balances come from GET /1.0/balances, which
  returns a bare array of {currency, available, reserved, total, staked?}
  with all amounts as strings; holdings use the `total` balance.
  Transactions come from GET /1.0/orders/historical (cursor-paginated),
  mapping filled orders to buy/sell transactions; there is no
  GET /1.0/fills endpoint, fills only exist per order.
- **Prices**: CoinGecko public API for major coins in GBP (including AAVE),
  Dexscreener public API for Base tokens. No API keys are used for prices.
  Tokens Dexscreener lists no pairs for are priced via CoinGecko where the
  contract is known: Realio Network $RIO on Base
  (0x5e64c9049455b3bB6E9fbDC33565fa313BAe9B53, CoinGecko id
  'realio-network').

## Known limits

- Base cost basis is not shown: transfer history gives amounts, not what was
  paid. Cost basis is shown for Trading 212, where the API supplies an
  average price.
- Revolut X has no streaming API, so values are polled on refresh.
  Revolut X historical orders default to the last week per the API, so
  older trade history is not returned by a refresh.
- CoinGecko's free tier is rate limited; if it fails, prices show as
  unknown rather than guessed.
- Base token prices come from Dexscreener's most liquid pair, converted from
  USD with the USDT GBP price as the exchange rate, so low-cap values are
  approximate.

## Run it

```sh
npm install
npm start
```

Install Expo Go from the App Store, make sure the phone is on the same Wi-Fi
as the machine running the server, and scan the QR code. If the QR code loads
then times out, the machine is likely behind a virtual network (for example
WSL): stop the server and run `npx expo start --tunnel`, then scan the new
QR code.

On first launch, open Settings and add:

1. Base wallet address or addresses, one per line, plus a free Etherscan API
   key (create one at etherscan.io, it is free).
2. Trading 212 API key and secret from the Trading 212 app, Settings, API.
   Pick Live or Demo to match the account.
3. Revolut X API key from the Revolut X web app, scoped read-only, plus the
   Ed25519 private key for that key as hex or base64.

Then tap "Save and refresh". Keys are stored on the device only.

## Develop

```sh
npm test        # Jest unit tests
npm run typecheck
npx expo export --platform web
```

## Licence

MIT. See LICENSE.
