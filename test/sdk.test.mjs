import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  fetchData,
  saveDataset,
  loadDataset,
  replay,
  executeSignal,
} from "../dist/index.js";
import { run } from "../dist/execute.js";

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
const id = "23456";
const time = 1700000000000;
const bar = [time, "100", "110", "90", "100", "4"];
const book = {
  asks: [
    ["101", "1"],
    ["102", "2"],
  ],
  bids: [["99", "2"]],
};
const meta = { universe: [{ name: "BTC", szDecimals: 2, maxLeverage: 10 }] };
function response(exchange, path, method, body) {
  const cancel = /cancel/i.test(path) || method === "DELETE";
  switch (exchange) {
    case "gateio":
      if (path.includes("currency_pairs"))
        return {
          precision: 1,
          amount_precision: 2,
          min_quote_amount: "10",
          min_base_amount: "0.01",
        };
      if (path.includes("order_book")) return book;
      if (path.includes("candlesticks"))
        return [[time / 1000, "400", "100", "110", "90", "100", "4", true]];
      return { id };
    case "kucoin":
      return {
        code: "200000",
        data: path.includes("symbols")
          ? { priceIncrement: "0.1", baseIncrement: "0.01", minFunds: "10" }
          : path.includes("candles")
            ? [[time / 1000, "100", "100", "110", "90", "4"]]
            : path.includes("orderbook")
              ? book
              : { orderId: id },
      };
    case "coinbase":
      if (path.includes("product_book")) return { pricebook: book };
      if (path.includes("candles"))
        return {
          candles: [
            {
              start: time / 1000,
              open: 100,
              high: 110,
              low: 90,
              close: 100,
              volume: 4,
            },
          ],
        };
      if (path.includes("products"))
        return {
          price_increment: "0.1",
          base_increment: "0.01",
          quote_min_size: "10",
        };
      return cancel
        ? { results: [{ success: true, order_id: id }] }
        : { success: true, success_response: { order_id: id } };
    case "hyperliquid": {
      const { action, type } = JSON.parse(body);
      switch (type) {
        case "meta":
          return meta;
        case "allPerpMetas":
          return [meta];
        case "spotMeta":
          return { tokens: [], universe: [] };
        case "perpDexs":
          return [null];
        case "l2Book":
          return {
            levels: [book.bids, book.asks].map((rows) =>
              rows.map(([px, sz]) => ({ px, sz, n: 1 })),
            ),
          };
        case "candleSnapshot":
          return [{ t: time, o: 100, h: 110, l: 90, c: 100, v: 4 }];
        case "fundingHistory":
          return [{ time, fundingRate: "0.0001" }];
        case "userRole":
          return { role: "user" };
        case "maxBuilderFee":
          return 100;
        default:
          return {
            status: "ok",
            response: {
              type: action?.type,
              data: {
                statuses: [
                  action?.type === "order"
                    ? { resting: { oid: Number(id) } }
                    : "success",
                ],
              },
            },
          };
      }
    }
    case "kraken":
      return {
        error: [],
        result: path.includes("AssetPairs")
          ? { XBTUSD: { tick_size: "0.1", lot_decimals: 2, costmin: "10" } }
          : path.includes("OHLC")
            ? {
                XBTUSD: [[time / 1000, 100, 110, 90, 100, 99, 4, 12]],
                last: time,
              }
            : path.includes("Depth")
              ? { XBTUSD: book }
              : cancel
                ? { count: 1 }
                : { txid: [id] },
      };
    case "htx":
      if (path.includes("depth")) return { status: "ok", tick: book };
      return {
        status: "ok",
        data: path.includes("market-symbols")
          ? [{ symbol: "btcusdt", pp: 1, ap: 2, minov: 10 }]
          : path.includes("kline")
            ? [
                {
                  id: time / 1000,
                  open: 100,
                  high: 110,
                  low: 90,
                  close: 100,
                  amount: 4,
                },
              ]
            : id,
      };
    case "binance":
      if (path.includes("exchangeInfo"))
        return {
          symbols: [
            {
              symbol: "BTCUSDT",
              filters: [
                { filterType: "LOT_SIZE", stepSize: "0.01" },
                { filterType: "PRICE_FILTER", tickSize: "0.1" },
                { filterType: "NOTIONAL", minNotional: "10" },
              ],
            },
          ],
        };
      if (path.includes("depth")) return book;
      if (path.includes("klines")) return [bar];

      if (path.includes("fundingRate"))
        return [{ fundingTime: time, fundingRate: "0.001" }];
      return { orderId: Number(id) };
    case "bybit":
      return {
        retCode: 0,
        result: path.includes("instruments")
          ? {
              list: [
                {
                  priceFilter: { tickSize: "0.1" },
                  lotSizeFilter: { basePrecision: "0.01", minOrderAmt: "10" },
                },
              ],
            }
          : path.includes("kline")
            ? { list: [bar] }
            : path.includes("orderbook")
              ? { a: book.asks, b: book.bids }
              : { orderId: id },
      };
    case "okx":
      return {
        code: "0",
        msg: "",
        data: [
          path.includes("instruments")
            ? { tickSz: "0.1", lotSz: "0.01", minSz: "0.1" }
            : path.includes("candles")
              ? bar
              : path.includes("books")
                ? book
                : { ordId: id, sCode: "0" },
        ],
      };
    case "bitget":
      return {
        code: "00000",
        data: path.includes("symbols")
          ? [
              {
                pricePrecision: "1",
                quantityPrecision: "2",
                minTradeUSDT: "10",
              },
            ]
          : path.includes("candles")
            ? [bar]
            : path.includes("orderbook")
              ? book
              : { orderId: id },
      };
  }
}

async function fixture(t, exchange, rejectSigned = false, perp = false) {
  const dir = await mkdtemp(join(tmpdir(), "historical-"));
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push({
      path: url.pathname,
      query: url.searchParams,
      method: req.method,
      headers: req.headers,
      body,
    });
    res.setHeader("content-type", "application/json");
    if (rejectSigned && req.method === "POST") {
      res.statusCode = 400;
      res.end(JSON.stringify({ msg: req.headers["x-mbx-apikey"] }));
      return;
    }
    res.end(
      JSON.stringify(
        (perp ? perpResponse : response)(
          exchange,
          url.pathname,
          req.method,
          body,
        ),
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const prefix = exchange.toUpperCase() + "_";
  const env = {
    [prefix + "API_KEY"]: randomBytes(16).toString("hex"),
    [prefix + "API_SECRET"]:
      exchange === "coinbase"
        ? generateKeyPairSync("ec", {
            namedCurve: "prime256v1",
          }).privateKey.export({ format: "pem", type: "sec1" })
        : randomBytes(32).toString("base64"),
    [prefix + "API_PASSPHRASE"]: randomBytes(10).toString("hex"),
    [prefix + "ACCOUNT_ID"]: String(123456),
    [prefix + "PRIVATE_KEY"]: "0x" + randomBytes(32).toString("hex"),
  };
  const url = "http://127.0.0.1:" + server.address().port;
  const opts = {
    dryRun: false,
    confirmLive: true,
    maxNotionalUsd: "300",
    maxOrders: 1,
    journal: join(dir, "orders.jsonl"),
  };
  return {
    dir,
    requests,
    url,
    env,
    opts,
    execute: (plan, o = opts) => run(plan, o, env, url),
  };
}

function verify(exchange, requests, perp = false) {
  const signed = requests.filter(
    (r) =>
      r.method !== "GET" &&
      (exchange !== "hyperliquid" || r.path === "/exchange"),
  );
  if (exchange === "hyperliquid") {
    const actions = signed.map((r) => JSON.parse(r.body));
    assert.ok(
      actions.some(
        (a) => a.action.type === "setReferrer" && a.action.code === "SIEBLY",
      ),
    );
    assert.ok(actions.every((a) => a.signature?.r && a.signature.s));
    const builder = actions.find((a) => a.action.type === "order").action
      .builder;
    assert.ok(builder.b);
    assert.equal(builder.f, 100);
    assert.equal(
      actions.find((a) => a.action.type === "cancel").action.cancels[0].o,
      Number(id),
    );
    return;
  }
  assert.equal(signed.length, 2);
  assert.ok((signed[1].body + signed[1].path + signed[1].query).includes(id));
  for (const { headers: h, body, query } of signed) {
    switch (exchange) {
      case "gateio":
        assert.ok(h.sign && h["x-gate-channel-id"] === "gateapinode");
        break;
      case "kucoin":
        assert.ok(
          h["kc-api-sign"] &&
            h["kc-api-partner"] === (perp ? "NODESDKFUTURES" : "NODESDK") &&
            h["kc-api-partner-sign"],
        );
        break;
      case "coinbase":
        assert.ok(
          h.authorization?.startsWith("Bearer ") &&
            h["user-agent"].includes("cbnode"),
        );
        break;
      case "kraken":
        assert.ok(
          (perp ? h.authent : h["api-sign"]) &&
            decodeURIComponent(body.replaceAll("+", " ")).includes(
              "AA56 N84G TOOP ELJQ",
            ),
        );
        break;
      case "htx":
        assert.ok(query.has("Signature") && body.includes("AA8568bd0c"));
        break;
      case "binance":
        assert.ok(
          h["x-mbx-apikey"] &&
            (query.has("signature") || body.includes("signature")),
        );
        break;
      case "bybit":
        assert.ok(h["x-bapi-sign"] && h["x-referer"] === "bybitapinode");
        break;
      case "okx":
        assert.ok(h["ok-access-sign"] && body.includes("159881cb7207BCDE"));
        break;
      case "bitget":
        assert.ok(h["access-sign"] && h["x-channel-api-code"] === "hbnni");
        break;
    }
  }
  if (exchange === "coinbase")
    assert.ok(JSON.parse(signed[0].body).client_order_id.startsWith("cbnode"));
  if (exchange === "binance")
    assert.ok(
      (signed[0].body + signed[0].query).includes(
        perp ? "x-AmC1cKnh" : "x-C5MUFJUJ",
      ),
    );
}

for (const [exchange, symbol] of Object.entries(symbols)) {
  test(
    exchange + " SDK public replay, signed submit, recovery and scoped cancel",
    async (t) => {
      const { dir, url, requests, opts, execute, env } = await fixture(
        t,
        exchange,
      );
      const data = await fetchData(
        {
          exchange,
          symbol,
          market: exchange === "hyperliquid" ? "perp" : "spot",
        },
        url,
      );
      assert.deepEqual(data.candles[0], {
        time,
        open: "100",
        high: "110",
        low: "90",
        close: "100",
        volume: "4",
      });
      assert.deepEqual(data.book, book);
      if (exchange === "hyperliquid")
        assert.equal(data.funding[0].rate, "0.0001");
      await saveDataset(dir, data);
      const loaded = await loadDataset(dir);
      const strategy = () => ({
        side: "buy",
        price: "102.00001",
        quantity: "2.009",
      });
      const result = replay(loaded, { strategy });
      assert.equal(
        JSON.stringify(result),
        JSON.stringify(replay(data, { strategy })),
      );
      const plan = result.plan;
      assert.equal(plan.orders[0].quantity, "2");
      assert.equal((await execute(plan, {})).previews[0].averagePrice, "101.5");
      assert.deepEqual((await execute(plan)).actions, ["accepted"]);
      assert.deepEqual((await execute(plan)).actions, ["skipped"]);
      assert.deepEqual(
        (
          await execute(
            { ...plan, time: time + 1 },
            { ...opts, cancelOwnOrders: true },
          )
        ).actions,
        ["skipped"],
      );
      assert.deepEqual(
        (await execute(plan, { ...opts, cancelOwnOrders: true })).actions,
        ["cancelled"],
      );
      verify(exchange, requests);
      const log = await readFile(opts.journal, "utf8");
      for (const value of Object.values(env)) assert.ok(!log.includes(value));
    },
  );
}

test("live needs both intent flags, aggregate caps, valid rules, credentials and a journal", async (t) => {
  const { execute, requests, opts, url } = await fixture(t, "binance");
  const order = { side: "buy", price: "103", quantity: "1" };
  const plan = {
    dryRun: true,
    exchange: "binance",
    market: "spot",
    symbol: "BTCUSDT",
    time,
    orders: [order],
  };
  for (const options of [
    { ...opts, dryRun: "false" },
    { ...opts, confirmLive: false },
    { ...opts, journal: "" },
    { ...opts, maxOrders: undefined },
    { ...opts, maxNotionalUsd: undefined },
    { ...opts, maxOrders: 0 },
    { ...opts, maxNotionalUsd: "Infinity" },
  ])
    await assert.rejects(executeSignal(plan, options));
  assert.equal(requests.length, 0);
  const batch = { ...plan, orders: [order, order] };
  await assert.rejects(execute(batch));
  await assert.rejects(
    execute(batch, { ...opts, maxOrders: 2, maxNotionalUsd: "205.9999" }),
  );
  await assert.rejects(
    execute({ ...plan, orders: [{ ...order, quantity: "0.001" }] }),
  );
  await assert.rejects(
    execute({ ...plan, orders: [{ ...order, price: "102.05" }] }),
  );
  await assert.rejects(run(plan, opts, {}, url));
  assert.ok((await run(plan, {}, {}, url)).dryRun);
  assert.ok(requests.every((r) => r.method === "GET"));
});

test("incomplete or corrupt journal cannot cause resubmission", async (t) => {
  const { execute, opts, requests } = await fixture(t, "binance");
  const plan = {
    dryRun: true,
    exchange: "binance",
    market: "spot",
    symbol: "BTCUSDT",
    time,
    orders: [{ side: "buy", price: "103", quantity: "1" }],
  };
  await execute(plan);
  const log = await readFile(opts.journal, "utf8");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(opts.journal, log.replace('"id":"23456"', '"id":"98765"'));
  await assert.rejects(
    execute(plan, { ...opts, cancelOwnOrders: true }),
    /Reconcile/,
  );
  assert.ok(!requests.some((r) => r.method === "DELETE"));
  await writeFile(opts.journal, log.split("\n")[0] + "\n");
  await assert.rejects(execute(plan), /Reconcile/);
  await appendFile(opts.journal, '{"key":');
  await assert.rejects(execute(plan), /Reconcile/);
  assert.equal(requests.filter((r) => r.method === "POST").length, 1);
});

test("USDM funding and live errors are sanitized", async (t) => {
  const { url, opts, requests, env } = await fixture(t, "binance", true);
  const data = await fetchData(
    { exchange: "binance", market: "perp", symbol: "BTCUSDT" },
    url,
  );
  assert.deepEqual(data.funding, [{ time, rate: "0.001" }]);
  const { plan } = replay(data, { strategy: "funding-carry" });
  assert.equal(plan.orders[0].side, "sell");

  await assert.rejects(
    run(plan, opts, env, url),
    (error) =>
      error.message.includes("Reconcile") &&
      !error.message.includes(env.BINANCE_API_KEY),
  );
  assert.ok(
    !(await readFile(opts.journal, "utf8")).includes(env.BINANCE_API_KEY),
  );
});

const perps = {
  gateio: "BTC_USDT",
  kucoin: "XBTUSDTM",
  htx: "BTC-USDT",
  kraken: "PF_XBTUSD",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT-SWAP",
  bitget: "BTCUSDT",
};
function perpResponse(exchange, path, method, body) {
  const cancel = /cancel/i.test(path) || method === "DELETE";
  const fundingRate = "0.001",
    fundingTime = time,
    symbol = perps[exchange];
  const candle = { open: 100, high: 110, low: 90, close: 100, volume: 4, time };
  switch (exchange) {
    case "binance":
      if (path.includes("klines"))
        return [2, 1, 0].map((i) => [time + i * 3600000, ...bar.slice(1)]);
      if (path.includes("fundingRate"))
        return [{ fundingTime: time + 5400000, fundingRate }];
      break;
    case "gateio":
      if (path.includes("contracts"))
        return {
          quanto_multiplier: "0.1",
          order_price_round: "0.1",
          order_size_min: 1,
        };
      if (path.includes("funding")) return [{ t: time / 1000, r: fundingRate }];
      if (path.includes("candlesticks"))
        return [
          { t: time / 1000, o: 100, h: 110, l: 90, c: 100, sum: 4, v: 40 },
        ];
      break;
    case "htx":
      if (path.includes("contract_info"))
        return {
          status: "ok",
          data: [
            { contract_code: symbol, price_tick: 0.1, contract_size: 0.1 },
          ],
        };
      if (path.includes("funding"))
        return {
          status: "ok",
          data: { data: [{ funding_time: time, funding_rate: fundingRate }] },
        };
      if (method === "POST")
        return {
          status: "ok",
          data: cancel ? { successes: id } : { order_id_str: id },
        };
      break;
    case "kucoin":
      return {
        code: "200000",
        data: path.includes("contracts")
          ? { lotSize: 1, multiplier: "0.1", tickSize: "0.1" }
          : path.includes("depth")
            ? book
            : path.includes("kline")
              ? [bar]
              : path.includes("funding")
                ? [{ timepoint: time, fundingRate }]
                : cancel
                  ? { cancelledOrderIds: [id] }
                  : { orderId: id },
      };
    case "kraken": {
      const result = "success";
      if (path.includes("instruments"))
        return {
          result,
          instruments: [
            { symbol, contractValueTradePrecision: 1, tickSize: 0.1 },
          ],
        };
      if (path.includes("orderbook")) return { result, orderBook: book };
      if (path.includes("charts")) return { candles: [candle] };
      if (path.includes("funding"))
        return {
          result,
          rates: [
            {
              timestamp: new Date(time).toISOString(),
              relativeFundingRate: fundingRate,
            },
          ],
        };
      return cancel
        ? { result, cancelStatus: { status: "cancelled" } }
        : { result, sendStatus: { status: "placed", order_id: id } };
    }
    case "bybit":
      if (path.includes("instruments"))
        return {
          retCode: 0,
          result: {
            list: [
              {
                priceFilter: { tickSize: "0.1" },
                lotSizeFilter: { qtyStep: "0.1", minNotionalValue: "5" },
              },
            ],
          },
        };
      if (path.includes("funding"))
        return {
          retCode: 0,
          result: { list: [{ fundingRateTimestamp: time, fundingRate }] },
        };
      break;
    case "bitget":
      if (path.includes("contracts"))
        return {
          code: "00000",
          data: [
            {
              priceEndStep: "1",
              pricePlace: "1",
              sizeMultiplier: "0.1",
              minTradeNum: "0.1",
              minTradeUSDT: "10",
            },
          ],
        };
      if (path.includes("merge-depth")) return { code: "00000", data: book };
      if (path.includes("fund-rate"))
        return { code: "00000", data: [{ fundingTime, fundingRate }] };
      break;
    case "okx":
      if (path.includes("instruments"))
        return {
          code: "0",
          msg: "",
          data: [
            {
              ctType: "linear",
              ctVal: "0.1",
              lotSz: "1",
              tickSz: "0.1",
              minSz: "1",
            },
          ],
        };
      if (path.includes("funding"))
        return { code: "0", msg: "", data: [{ fundingTime, fundingRate }] };
      break;
  }
  return response(exchange, path, method, body);
}
for (const [exchange, symbol] of Object.entries(perps)) {
  test(
    exchange + " linear funding, contract sizing and attribution",
    async (t) => {
      const { execute, opts, url, requests } = await fixture(
        t,
        exchange,
        false,
        true,
      );
      const data = await fetchData({ exchange, symbol, market: "perp" }, url);
      assert.deepEqual(data.funding, [
        { time: exchange === "binance" ? time + 5400000 : time, rate: "0.001" },
      ]);
      if (exchange === "binance") {
        const simulate = () =>
          replay(data, {
            strategy: ({ index }) =>
              index === 0
                ? { side: "buy", price: "102", quantity: "2" }
                : index === 1
                  ? { side: "sell", price: "105", quantity: "2" }
                  : null,
          });
        const r = simulate();
        assert.equal(JSON.stringify(r), JSON.stringify(simulate()));
        assert.equal(r.metrics.totalFunding, "-0.2");
        assert.deepEqual(
          r.ledger.map((t) => [t.liquidity, t.fee, t.price]),
          [
            ["taker", "0.1015", "101.5"],
            ["maker", "0.042", "105"],
          ],
        );
      }
      assert.equal(data.candles[0].close, "100");
      const { plan } = replay(
        { ...data, candles: data.candles.slice(-1) },
        { strategy: "funding-carry" },
      );
      assert.equal(plan.orders[0].side, "sell");
      assert.deepEqual((await execute(plan)).actions, ["accepted"]);
      assert.deepEqual(
        (await execute(plan, { ...opts, cancelOwnOrders: true })).actions,
        ["cancelled"],
      );
      verify(exchange, requests, true);
      if (data.rules.contractSize) {
        const submitted = JSON.parse(
          requests.find((r) => r.method === "POST").body,
        );
        assert.equal(
          Math.abs(Number(submitted.size ?? submitted.volume ?? submitted.sz)),
          10,
        );
      }
    },
  );
}
