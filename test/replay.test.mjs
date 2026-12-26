import { test } from "node:test";
import assert from "node:assert/strict";
import { replay, roundOrder, strategies } from "../dist/index.js";
const data = {
  exchange: "bybit",
  symbol: "BTCUSDT",
  market: "perp",
  rules: { tick: "0.1", lot: "0.01", minNotional: "10" },
  book: {
    asks: [
      ["101", "1"],
      ["103", "1"],
    ],
    bids: [["99", "2"]],
  },
  candles: Array.from({ length: 4 }, (_, i) => ({
    time: i * 3600000,
    open: "100",
    high: "110",
    low: "90",
    close: "100",
    volume: "5",
  })),
  funding: [
    { time: 3600000, rate: "0.01" },
    { time: 5400000, rate: "0.01" },
    { time: 9000000, rate: "-0.01" },
  ],
};
test("next-bar depth, partial fills, signed funding, passive fees and final signal", () => {
  const strategy = ({ index }) =>
    [
      { side: "buy", price: "105", quantity: "3" },
      { side: "sell", price: "105.01", quantity: "2" },
      null,
      { side: "buy", quantity: "1.237", price: "99.97" },
    ][index];
  const run = () =>
    replay(data, {
      strategy,
      initialCash: "1000",
      fees: { maker: "0.001", taker: "0.002" },
    });
  const result = run();
  assert.equal(JSON.stringify(result), JSON.stringify(run()));
  assert.deepEqual(
    result.ledger.map((t) => [t.liquidity, t.quantity, t.price, t.fee]),
    [
      ["taker", "2", "102", "0.408"],
      ["maker", "2", "105.1", "0.2102"],
    ],
  );
  assert.equal(result.metrics.totalFunding, "-2");
  assert.equal(result.metrics.totalFees, "0.6182");
  assert.equal(result.metrics.finalEquity, "1003.5818");
  assert.equal(result.metrics.winRate, "1");
  assert.deepEqual(result.plan.orders, [
    { side: "buy", price: "99.9", quantity: "1.23" },
  ]);
  assert.equal(result.plan.dryRun, true);
});
test("rules reject dust, enforce Hyperliquid price precision and share depth", () => {
  assert.equal(
    roundOrder({ side: "buy", price: "99", quantity: "0.1" }, data.rules),
    null,
  );
  assert.equal(
    roundOrder(
      { side: "sell", price: "1234.56", quantity: "1" },
      { ...data.rules, tick: "0.001", significantDigits: 5 },
    ).price,
    "1234.6",
  );
  const order = { side: "sell", quantity: "1.5", price: "98" };
  const r = replay(data, {
    strategy: ({ index }) => (index === 0 ? [order, order] : null),
  });
  assert.deepEqual(
    r.ledger.map((t) => t.quantity),
    ["1.5", "0.5"],
  );
  assert.equal(r.metrics.totalFunding, "0");
});
test("built-ins run deterministically, invalid data fails closed", () => {
  for (const strategy of strategies)
    assert.deepEqual(replay(data, { strategy }), replay(data, { strategy }));
  assert.throws(() => replay({ ...data, candles: data.candles.toReversed() }));
  assert.throws(() => replay({ ...data, book: { ...data.book, asks: [] } }));
});

test("built-ins use the completed history and target a position", () => {
  const series = {
    ...data,
    candles: Array.from({ length: 20 }, (_, i) => ({
      ...data.candles[0],
      time: i * 3600000,
      close: i === 19 ? "110" : "100",
    })),
  };
  assert.equal(
    replay(series, { strategy: "sma-crossover" }).plan.orders[0].side,
    "buy",
  );
  assert.equal(
    replay(series, { strategy: "mean-reversion-zscore" }).plan.orders[0].side,
    "sell",
  );
  assert.deepEqual(
    replay(series, { strategy: "grid-band" }).plan.orders.map((o) => o.price),
    ["108.9", "111.1"],
  );
  assert.equal(
    replay(
      { ...series, funding: [{ time: 19 * 3600000, rate: "-0.01" }] },
      { strategy: "funding-carry" },
    ).plan.orders[0].side,
    "buy",
  );
  assert.equal(
    replay({ ...series, candles: series.candles.slice(0, 19) }).plan.orders
      .length,
    0,
  );
});
test("unfilled limits expire and later funding credits an open short", () => {
  const r = replay(
    { ...data, funding: [{ time: 7200000, rate: "0.01" }] },
    {
      strategy: ({ index }) =>
        index === 0
          ? { side: "sell", price: "98", quantity: "1" }
          : { side: "buy", price: "88", quantity: "1" },
    },
  );
  assert.equal(r.ledger.length, 1);
  assert.equal(r.metrics.totalFunding, "1");
  assert.equal(r.metrics.totalFees, "0.05445");
  assert.equal(r.metrics.finalEquity, "9999.94555");
});
