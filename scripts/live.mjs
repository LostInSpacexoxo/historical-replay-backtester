import { execFileSync } from "node:child_process";
if (process.env.BACKTESTER_LIVE_DATA !== "1") {
  console.error(
    "Public exchange requests disabled. Set BACKTESTER_LIVE_DATA=1 to opt in.",
  );
  process.exit(2);
}
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const { exchanges, fetchData, replay } = await import("../dist/index.js");
const symbols = {
  gateio: "BTC_USDT",
  kucoin: "BTC-USDT",
  coinbase: "BTC-USD",
  hyperliquid: "BTC",
  kraken: "XBTUSD",
  htx: "btcusdt",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT",
  bitget: "BTCUSDT",
};
for (const exchange of exchanges) {
  try {
    const data = await fetchData({
      exchange,
      symbol: symbols[exchange],
      market: exchange === "hyperliquid" ? "perp" : "spot",
    });
    const result = replay(data, { strategy: "grid-band", quantity: "0.001" });
    if (
      !result.equityCurve.length ||
      !data.book.asks.length ||
      !data.book.bids.length ||
      !data.rules.tick ||
      !data.rules.lot
    )
      throw Error();
    console.log(
      exchange,
      data.candles.length,
      "candles",
      result.ledger.length,
      "fills",
    );
  } catch {
    console.error(exchange, "public data or replay failed");
    process.exitCode = 1;
  }
}
