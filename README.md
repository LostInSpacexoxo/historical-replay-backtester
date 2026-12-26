# historical-replay-backtester

Replay a single market from saved hourly candles, a depth snapshot and perpetual funding events. Node.js 20+, TypeScript ESM, MIT. All three commands work without credentials in their default modes.

> **Hyperliquid disclosure** — `@siebly/hyperliquid-api` uses referral code **SIEBLY** and may automatically request **0.1% builder-fee approval** when signing with a main wallet. An approved builder fee can increase trading costs. Review this before using `--live`. Replay fee assumptions exclude builder charges unless you include them in your rates.

## Install and run

Use npm or npx after publication.

```sh
npm install historical-replay-backtester@0.1.0
npx historical-replay-backtester --help
npx historical-replay-backtester fetch-data --exchange binance --market perp --symbol BTCUSDT --limit 72 --out data
npx historical-replay-backtester replay --data data --strategy grid-band --quantity 0.001 --format table --out run
npx historical-replay-backtester execute-signal --plan run/plan.json
```

From GitHub, build from source and use `node dist/cli.js` in place of the npx command.

```sh
git clone https://github.com/LostInSpacexoxo/historical-replay-backtester.git
cd historical-replay-backtester
npm ci --ignore-scripts
npm run build
node dist/cli.js --help
```

## Markets

This project uses the Siebly SDKs because they make signing, types and reconnects easy to use. It leaves SDK broker, referral and channel attribution intact. The CLI uses REST methods through these clients. Use native symbols with `--market spot` (default) or `--market perp` (default on Hyperliquid).

| Exchange    | Spot example | Linear perp example | SDK                                                                                                                                      |
| ----------- | ------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| gateio      | BTC_USDT     | BTC_USDT            | [gateio-api](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api)                                |
| kucoin      | BTC-USDT     | XBTUSDTM            | [kucoin-api](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api)                                |
| coinbase    | BTC-USD      | —                   | [coinbase-api](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api)                          |
| hyperliquid | —            | BTC                 | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| kraken      | XBTUSD       | PF_XBTUSD           | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api)                |
| htx         | btcusdt      | BTC-USDT            | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api)                         |
| binance     | BTCUSDT      | BTCUSDT             | [binance](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance)                                         |
| bybit       | BTCUSDT      | BTCUSDT             | [bybit-api](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api)                                   |
| okx         | BTC-USDT     | BTC-USDT-SWAP       | [okx-api](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api)                                         |
| bitget      | BTCUSDT      | BTCUSDT             | [bitget-api](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api)                                |

`fetch-data` requests the last 1–96 completed hours (default 72). Exchange availability and trading gaps may shorten the series. It saves ascending `candles.jsonl`, `funding.jsonl` (empty for spot) and `market.json` with the symbol, rules and up to 20 levels per side. Times are Unix milliseconds. Prices, rates and base quantities are decimal strings. Contract markets use base units in the dataset and convert back at submission. A zero minimum notional means no separate quote floor was supplied. Hyperliquid also applies its [significant-digit price rule](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size).

## Replay

- Choose `sma-crossover` (default, 5/20 bars), `mean-reversion-zscore` (20 bars, enter at 2 standard deviations and exit within 0.5), `funding-carry` (target the side receiving the latest funding, unhedged) or `grid-band` (limits 1% either side). Spot built-ins stay long or flat. Directional strategies use a 0.5% limit buffer. A final decision to hold exports an empty plan.
- Set `--initial-cash` (default 10000 quote units) and `--quantity` (default 1 base unit). Fee schedules in `src/replay.ts` are illustrative exchange and market defaults. Override both with fractional rates such as `--maker-fee 0.0002 --taker-fee 0.0005`.
- At the close, buy limits round down, sells round up and size rounds down. Orders below minimums drop out. Each next bar reuses the saved book scaled to that open. Crossing limits consume visible levels at a volume-weighted price, with partial fills. Passive limits touched by the bar fill at their limit. Unfilled replay quantities expire after one bar. This approximation omits historical book changes, queue priority, balance constraints, margin and liquidation.
- Funding at the open applies before fills using that open. Intrabar funding uses the close after fills. Cash flow equals negative signed position × price × rate. Equity marks remaining positions at the close.
- `--format json` returns the full result. `table` displays metrics, trades and plan. `csv` prints just the ledger. `--out DIR` writes `result.json` (including equity curve), `ledger.csv` and `plan.json` in every format. Sharpe and Sortino annualize bar returns at zero risk-free rate using the first interval and 365 days. Zero dispersion returns zero. Drawdown and win rate are fractions. Win rate and profit factor use completed positions net of fees and funding, splitting reversals. Profit factor is null without losses.

## ESM library

```js
import {
  loadDataset,
  replay,
  executeSignal,
} from "historical-replay-backtester";

const data = await loadDataset("data");
const result = replay(data, {
  strategy({ candle, position }) {
    return position === "0"
      ? { side: "buy", price: candle.close, quantity: "0.001" }
      : null;
  },
});
console.log(result.metrics);
console.log(await executeSignal(result.plan)); // Public quote preview
```

The synchronous hook receives `index`, `history` through the current `candle`, `cash`, signed `position` and latest `fundingRate`. Return one order, an array or null. Use a deterministic hook for repeatable output. The package also exports `fetchData({exchange, symbol, market, limit})`, `saveDataset(dir, data)`, `roundOrder(order, rules)` and TypeScript types.

## Live safeguards

`execute-signal` previews fillable quantity and average price against current public quotes. Check the plan age, open orders, account inventory and market mode yourself. Live limits can remain open until filled or cancelled. The strategy does not synchronize positions with your account.

- Live CLI execution requires **all** of `--live --confirm-live --max-orders N --max-notional-usd USD --journal FILE`. In the library pass `{ dryRun: false, confirmLive: true, maxOrders: 1, maxNotionalUsd: "100", journal: "orders.journal.jsonl" }` as the second argument. Plans always retain `dryRun: true`. Credentials alone never opt in.
- Caps apply to the whole plan per invocation. Each order counts at the greater of its limit and current opposing best price. USD, USDT and USDC are treated at parity. Fees, account exposure and future price changes are outside the cap. Changed rounding rules can block submission. Use linear one-way markets, with cross mode where required by the adapter. Gate.io and Bitget perpetuals use USDT settlement.
- Supply credentials only through environment variables. Uppercase the exchange name and append `_API_KEY` and `_API_SECRET`. Coinbase uses a CDP key name and EC private key. KuCoin, OKX and Bitget also require `_API_PASSPHRASE`. HTX spot needs `HTX_ACCOUNT_ID`. Hyperliquid uses only `HYPERLIQUID_PRIVATE_KEY`. Disable SDK request tracing before live use.
- Keep the same plan, credentials and private journal for retries. Each signed operation records and syncs intent before sending. Accepted order IDs are bound to their plan and account. Repeated submissions skip recorded orders. Add `--cancel-own-orders` (library `cancelOwnOrders: true`) with the same live safeguards to cancel only those IDs. A dry run performs no cancellation.
- An interrupted operation, damaged journal or existing `.lock` blocks automatic retries. Reconcile against exchange records before repairing a journal or removing a stale lock. Changing the plan, credentials or journal can permit duplicate orders. Preserve the journal and use a single writer.

## Verification

```sh
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests use real SDKs with generated credentials and loopback HTTP fixtures. The package check installs a temporary tarball with scripts disabled. `npm run test:live` exits 2 unless explicitly enabled with `BACKTESTER_LIVE_DATA=1 npm run test:live`. That opt-in suite contacts all ten exchanges for public data and runs replays without placing orders.
