import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RestClient as Gate } from "gateio-api";
import * as Kucoin from "kucoin-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import * as Kraken from "@siebly/kraken-api";
import * as Htx from "@siebly/htx-api";
import { MainClient, USDMClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 } from "bitget-api";
import {
  D,
  check,
  marketInfo,
  validateSnapshot,
  type Market,
  type Candle,
  type Funding,
  type Dataset,
  type Rules,
  type Level,
} from "./model.js";

const hour = 3600000;
const decimal = (v: unknown) => new D(String(v)).toFixed();
function unit(d: unknown) {
  const digits = Number(d);
  check(Number.isInteger(digits) && digits >= 0 && digits <= 24);
  return new D(10).pow(-digits).toFixed();
}
function candle([time, o, h, l, c, v]: readonly unknown[]): Candle {
  return {
    time: Number(time),
    open: decimal(o),
    high: decimal(h),
    low: decimal(l),
    close: decimal(c),
    volume: decimal(v),
  };
}
function rate(time: unknown, value: unknown): Funding {
  return { time: Number(time), rate: decimal(value) };
}
function rules(
  tick: unknown,
  lot: unknown,
  minNotional: unknown,
  minQuantity: unknown = 0,
  contractSize?: unknown,
): Rules {
  const factor = decimal(contractSize ?? 1);
  return {
    tick: decimal(tick),
    lot: new D(decimal(lot)).mul(factor).toFixed(),
    minNotional: decimal(minNotional),
    minQuantity: new D(decimal(minQuantity)).mul(factor).toFixed(),
    ...(contractSize === undefined ? {} : { contractSize: factor }),
  };
}
function normalize(levels: unknown[], direction: number, size = "1"): Level[] {
  return levels
    .map((level): Level => {
      const l = level as Record<string, unknown>;
      return [
        decimal(l[0] ?? l.px ?? l.price ?? l.p),
        new D(decimal(l[1] ?? l.sz ?? l.size ?? l.s)).times(size).toFixed(),
      ];
    })
    .sort((a, b) => direction * new D(a[0]).cmp(b[0]))
    .slice(0, 20);
}
function result(
  book: { asks: unknown[]; bids: unknown[] },
  rules: Rules,
  candles: Candle[] = [],
  funding: Funding[] = [],
) {
  return {
    rules,
    book: {
      bids: normalize(book.bids, -1, rules.contractSize),
      asks: normalize(book.asks, 1, rules.contractSize),
    },
    candles,
    funding,
  };
}
function firstPair<T>(record: Record<string, T>): T {
  return record[Object.keys(record).find((k) => k !== "last")!];
}

// A zero limit requests only public depth and rules for execution previews.
async function collect(
  { exchange, symbol, market }: Market,
  count: number,
  end: number,
  baseUrl?: string,
) {
  const options = baseUrl ? { baseUrl } : {};
  const perp = market === "perp",
    start = end - count * hour,
    limit = count + 1;
  const from = start / 1000,
    to = end / 1000;
  switch (exchange) {
    case "gateio": {
      const c = new Gate(options);
      if (perp) {
        const p = { settle: "usdt" as const, contract: symbol };
        const info = await c.getFuturesContract(p);
        check(info.quanto_multiplier !== undefined);
        const book = await c.getFuturesOrderBook({ ...p, limit: 20 });
        const bars = count
          ? await c.getFuturesCandles({ ...p, interval: "1h", limit })
          : [];
        const funding = count
          ? await c.getFundingRates({ ...p, limit: 100 })
          : [];
        return result(
          book,
          rules(
            info.order_price_round,
            1,
            0,
            info.order_size_min,
            info.quanto_multiplier,
          ),
          bars.map((b) =>
            candle([
              b.t * 1000,
              b.o,
              b.h,
              b.l,
              b.c,
              new D(b.v!).times(info.quanto_multiplier!),
            ]),
          ),
          funding.map((f) => rate(f.t * 1000, f.r)),
        );
      }
      const p = { currency_pair: symbol };
      const i = await c.getSpotCurrencyPair(p);
      const book = await c.getSpotOrderBook({ ...p, limit: 20 });
      const bars = count
        ? await c.getSpotCandles({ ...p, interval: "1h", limit })
        : [];
      return result(
        book,
        rules(
          unit(i.precision),
          unit(i.amount_precision),
          i.min_quote_amount,
          i.min_base_amount,
        ),
        bars.map(([t, , c, h, l, o, v]) =>
          candle([Number(t) * 1000, o, h, l, c, v]),
        ),
      );
    }
    case "kucoin": {
      if (perp) {
        const c = new Kucoin.FuturesClient(options);
        const i = (await c.getSymbol({ symbol })).data;
        check(!i.isInverse && i.multiplier !== undefined);
        const book = (await c.getPartOrderBookLevel2Depth20({ symbol })).data;
        const bars = count
          ? (
              await c.getKlines({
                symbol,
                granularity: 60,
                from: start,
                to: end,
              })
            ).data
          : [];
        const funding = count
          ? (await c.getFundingRates({ symbol, from: start, to: end })).data
          : [];
        return result(
          book,
          rules(i.tickSize, i.lotSize, 0, i.lotSize, i.multiplier),
          bars.map(candle),
          funding.map((f) => rate(f.timepoint, f.fundingRate)),
        );
      }
      const c = new Kucoin.SpotClient(options);
      const i = (await c.getSymbol({ symbol })).data;
      const book = (await c.getOrderBookLevel20({ symbol })).data;
      const bars = count
        ? (
            await c.getKlines({
              symbol,
              type: "1hour",
              startAt: from,
              endAt: to,
            })
          ).data
        : [];
      return result(
        book,
        rules(i.priceIncrement, i.baseIncrement, i.minFunds, i.baseMinSize),
        bars.map(([t, o, c, h, l, v]) =>
          candle([Number(t) * 1000, o, h, l, c, v]),
        ),
      );
    }
    case "coinbase": {
      check(!perp);
      const c = new CBAdvancedTradeClient(options),
        p = { product_id: symbol };
      const i = await c.getPublicProduct(p);
      const book = (await c.getPublicProductBook({ ...p, limit: 20 }))
        .pricebook;
      const bars = count
        ? (
            await c.getPublicProductCandles({
              ...p,
              granularity: "ONE_HOUR",
              start: String(from),
              end: String(to),
            })
          ).candles
        : [];
      return result(
        book,
        rules(
          i.price_increment || i.quote_increment,
          i.base_increment,
          i.quote_min_size,
          i.base_min_size,
        ),
        bars.map((b) =>
          candle([
            Number(b.start) * 1000,
            b.open,
            b.high,
            b.low,
            b.close,
            b.volume,
          ]),
        ),
      );
    }
    case "hyperliquid": {
      check(perp);
      const c = new Hyperliquid(options),
        coin = symbol;
      const i = (await c.getPerpMetadata()).universe.find(
        (i) => i.name === coin,
      )!;
      const { levels } = await c.getOrderBook({ coin });
      const range = { coin, startTime: start, endTime: end };
      const bars = count
        ? await c.getCandles({ ...range, interval: "1h" })
        : [];
      const funding = count ? await c.getFundingHistory(range) : [];
      return result(
        { bids: levels[0], asks: levels[1] },
        {
          ...rules(unit(6 - i.szDecimals), unit(i.szDecimals), 10),
          significantDigits: 5,
        },
        bars.map((b) => candle([b.t, b.o, b.h, b.l, b.c, b.v])),
        funding.map((f) => rate(f.time, f.fundingRate)),
      );
    }
    case "kraken": {
      if (perp) {
        check(symbol.startsWith("PF_"));
        const c = new Kraken.DerivativesClient(options);
        const i = (await c.getInstruments()).instruments.find(
          (i) => i.symbol === symbol,
        )!;
        const book = (await c.getOrderbook({ symbol })).orderBook;
        const bars = count
          ? (
              await c.getCandles({
                symbol,
                tickType: "trade",
                resolution: "1h",
                from,
                to,
              })
            ).candles
          : [];
        const funding = count
          ? (await c.getHistoricalFundingRates({ symbol })).rates
          : [];
        return result(
          book,
          rules(i.tickSize, unit(i.contractValueTradePrecision), 0),
          bars.map((b) =>
            candle([b.time, b.open, b.high, b.low, b.close, b.volume]),
          ),
          funding.map((f) =>
            rate(Date.parse(f.timestamp), f.relativeFundingRate),
          ),
        );
      }
      const c = new Kraken.SpotClient(options),
        pair = symbol;
      const i = firstPair((await c.getAssetPairs({ pair })).result);
      const book = firstPair(
        (await c.getOrderBook({ pair, count: 20 })).result,
      );
      const bars = count
        ? firstPair(
            (await c.getCandles({ pair, interval: 60, since: from })).result,
          )
        : [];
      check(Array.isArray(bars));
      return result(
        book,
        rules(
          i.tick_size ?? unit(i.pair_decimals),
          unit(i.lot_decimals),
          i.costmin ?? 0,
          i.ordermin,
        ),
        bars.map(([t, o, h, l, c, , v]) =>
          candle([Number(t) * 1000, o, h, l, c, v]),
        ),
      );
    }
    case "htx": {
      const p = { contract_code: symbol };
      const mapBar = (b: {
        id: number;
        open: number;
        high: number;
        low: number;
        close: number;
        amount: number;
      }) => candle([b.id * 1000, b.open, b.high, b.low, b.close, b.amount]);
      if (perp) {
        const c = new Htx.FuturesClient(options);
        const i = (await c.getLinearSwapContractInfo(p)).data.find(
          (i) => i.contract_code === symbol,
        )!;
        check(i.contract_size !== undefined);
        const book = (await c.getLinearSwapMarketDepth({ ...p, type: "step0" }))
          .tick;
        const bars = count
          ? (
              await c.getLinearSwapKlines({
                ...p,
                period: "60min",
                size: limit,
              })
            ).data
          : [];
        const funding = count
          ? (
              await c.getLinearSwapHistoricalFundingRate({
                ...p,
                page_size: 50,
              })
            ).data.data
          : [];
        return result(
          book,
          rules(i.price_tick, 1, 0, 1, i.contract_size),
          bars.map(mapBar),
          funding.map((f) =>
            rate(f.funding_time, f.realized_rate ?? f.funding_rate),
          ),
        );
      }
      const c = new Htx.SpotClient(options);
      const i = (
        await c.getMarketSymbolsSettings({ symbols: symbol })
      ).data.find((i) => i.symbol === symbol)!;
      const book = (
        await c.getMarketDepth({ symbol, type: "step0", depth: 20 })
      ).tick;
      const bars = count
        ? (await c.getKlines({ symbol, period: "60min", size: limit })).data
        : [];
      return result(
        book,
        rules(unit(i.pp), unit(i.ap), i.minov, i.lominoa),
        bars.map(mapBar),
      );
    }
    case "binance": {
      const opts = { ...options, disableTimeSync: true };
      const c = perp ? new USDMClient(opts) : new MainClient(opts);
      const info = (await c.getExchangeInfo()).symbols.find(
        (s) => s.symbol === symbol,
      )!;
      const filters = info.filters as {
        filterType: string;
        tickSize?: string;
        stepSize?: string;
        minQty?: string;
        minNotional?: string;
        notional?: string;
      }[];
      const lot = filters.find((f) => f.filterType === "LOT_SIZE")!,
        min = filters.find((f) =>
          ["MIN_NOTIONAL", "NOTIONAL"].includes(f.filterType),
        )!;
      const book = await c.getOrderBook({ symbol, limit: 20 });
      const bars = count
        ? await c.getKlines({ symbol, interval: "1h", limit })
        : [];
      const funding =
        count && c instanceof USDMClient
          ? await c.getFundingRateHistory({
              symbol,
              startTime: start,
              endTime: end,
            })
          : [];
      return result(
        book,
        rules(
          filters.find((f) => f.filterType === "PRICE_FILTER")!.tickSize,
          lot.stepSize,
          min.minNotional ?? min.notional,
          lot.minQty,
        ),
        bars.map(candle),
        funding.map((f) => rate(f.fundingTime, f.fundingRate)),
      );
    }
    case "bybit": {
      const c = new RestClientV5(options),
        p = {
          symbol,
          category: perp ? ("linear" as const) : ("spot" as const),
        };
      const i = (await c.getInstrumentsInfo(p)).result.list[0],
        l = i.lotSizeFilter;
      const book = (await c.getOrderbook({ ...p, limit: 50 })).result;
      const bars = count
        ? (await c.getKline({ ...p, interval: "60", limit })).result.list
        : [];
      const funding =
        count && perp
          ? (
              await c.getFundingRateHistory({
                symbol,
                category: "linear",
                startTime: start,
                endTime: end,
              })
            ).result.list
          : [];
      return result(
        { asks: book.a, bids: book.b },
        rules(
          i.priceFilter.tickSize,
          "qtyStep" in l ? l.qtyStep : l.basePrecision,
          "minOrderAmt" in l ? l.minOrderAmt : l.minNotionalValue,
          l.minOrderQty,
        ),
        bars.map(candle),
        funding.map((f) => rate(f.fundingRateTimestamp, f.fundingRate)),
      );
    }
    case "okx": {
      const c = new Okx(options),
        instId = symbol;
      const [i] = await c.getInstruments({
        instId,
        instType: perp ? "SWAP" : "SPOT",
      });
      if (perp) check(i.ctType === "linear" && i.ctVal !== undefined);
      const [book] = await c.getOrderBook({ instId, sz: "20" });
      const bars = count
        ? await c.getCandles({ instId, bar: "1H", limit: String(limit) })
        : [];
      const funding =
        count && perp
          ? await c.getFundingRateHistory({ instId, limit: "100" })
          : [];
      return result(
        book,
        rules(i.tickSz, i.lotSz, 0, i.minSz, perp ? i.ctVal : undefined),
        bars.map(candle),
        funding.map((f) =>
          rate(f.fundingTime, f.realizedRate || f.fundingRate),
        ),
      );
    }
    case "bitget": {
      const c = new RestClientV2(options);
      if (perp) {
        const p = { symbol, productType: "USDT-FUTURES" as const };
        const [i] = (await c.getFuturesContractConfig(p)).data;
        const book = (
          await c.getFuturesMergeDepth({
            ...p,
            precision: "scale0",
            limit: "50",
          })
        ).data;
        const bars = count
          ? (
              await c.getFuturesCandles({
                ...p,
                granularity: "1H",
                limit: String(limit),
              })
            ).data
          : [];
        const funding = count
          ? (await c.getFuturesHistoricFundingRates({ ...p, pageSize: "100" }))
              .data
          : [];
        return result(
          book,
          rules(
            new D(i.priceEndStep).mul(unit(i.pricePlace)),
            i.sizeMultiplier,
            i.minTradeUSDT,
            i.minTradeNum,
          ),
          bars.map(candle),
          funding.map((f) => rate(f.fundingTime, f.fundingRate)),
        );
      }
      const [i] = (await c.getSpotSymbolInfo({ symbol })).data;
      const book = (
        await c.getSpotOrderBookDepth({ symbol, type: "step0", limit: "20" })
      ).data;
      const bars = count
        ? (
            await c.getSpotCandles({
              symbol,
              granularity: "1h",
              limit: String(limit),
            })
          ).data
        : [];
      return result(
        book,
        rules(
          unit(i.pricePrecision),
          unit(i.quantityPrecision),
          i.minTradeUSDT,
          i.minTradeAmount,
        ),
        bars.map(candle),
      );
    }
  }
}
export async function fetchData(
  input: Market & { limit?: number },
  baseUrl?: string,
): Promise<Dataset> {
  const market = marketInfo(input),
    count = input.limit ?? 72;
  check(Number.isInteger(count) && count >= 0 && count <= 96);
  if (baseUrl !== undefined) check(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl));
  const end = Math.floor(Date.now() / hour) * hour;
  try {
    const data = await collect(market, count, end, baseUrl);
    validateSnapshot(data);
    const sort = (a: { time: number }, b: { time: number }) => a.time - b.time;
    const candles = data.candles
      .filter((b) => b.time < end)
      .sort(sort)
      .slice(-count);
    check(!count || candles.length);
    const funding = data.funding
      .filter(
        (f) =>
          f.time >= candles[0].time && f.time < candles.at(-1)!.time + hour,
      )
      .sort(sort);
    return { ...market, ...data, candles, funding };
  } catch {
    throw new Error("Public market data unavailable or invalid");
  }
}

export async function saveDataset(
  dir: string,
  { candles, funding, ...metadata }: Dataset,
) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "market.json"),
    JSON.stringify(metadata, null, 2) + "\n",
  );
  for (const [file, rows] of [
    ["candles", candles],
    ["funding", funding],
  ] as const)
    await writeFile(
      join(dir, file + ".jsonl"),
      rows.map((r) => JSON.stringify(r) + "\n").join(""),
    );
}
export async function loadDataset(dir: string): Promise<Dataset> {
  const read = (file: string) => readFile(join(dir, file), "utf8");
  const rows = async (file: string) =>
    (await read(file + ".jsonl"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const metadata = JSON.parse(await read("market.json"));
  return {
    ...marketInfo(metadata),
    rules: metadata.rules,
    book: metadata.book,
    candles: await rows("candles"),
    funding: await rows("funding"),
  };
}
