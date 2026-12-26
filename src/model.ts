import { Decimal } from "decimal.js";

export const D = Decimal.clone({ precision: 120 });
export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = {
  exchange: Exchange;
  symbol: string;
  market: "spot" | "perp";
};
export type Rules = {
  tick: string;
  lot: string;
  minNotional: string;
  minQuantity?: string;
  significantDigits?: number;
  contractSize?: string;
};
export type Level = [price: string, quantity: string];
export type Book = { bids: Level[]; asks: Level[] };
export type Candle = {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};
export type Funding = { time: number; rate: string };
export type Snapshot = { book: Book; rules: Rules };
export type Dataset = Market &
  Snapshot & { candles: Candle[]; funding: Funding[] };
export type Order = { side: "buy" | "sell"; price: string; quantity: string };
export type Plan = Market & { time: number; dryRun: true; orders: Order[] };

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid input or unexpected exchange response");
}
export function numberString(value: unknown) {
  check(typeof value === "string" && /^-?\d{1,30}(?:\.\d{1,24})?$/.test(value));
  return new D(value);
}
export function positive(value: unknown) {
  const x = numberString(value);
  check(x.gt(0));
  return x;
}
export function marketInfo(m: Market): Market {
  const { exchange, symbol, market } = m;
  check(
    exchanges.includes(exchange) &&
      typeof symbol === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/.test(symbol),
  );
  check(market === "spot" || market === "perp");
  return { exchange, symbol, market };
}
export function validateSnapshot({ book, rules }: Snapshot) {
  positive(rules.tick);
  positive(rules.lot);
  check(numberString(rules.minNotional).gte(0));
  if (rules.minQuantity !== undefined)
    check(numberString(rules.minQuantity).gte(0));
  if (rules.contractSize !== undefined) positive(rules.contractSize);
  if (rules.significantDigits !== undefined)
    check(rules.significantDigits === 5);
  for (const levels of [book.bids, book.asks]) {
    check(levels.length > 0);
    for (const [index, [p, q]] of levels.entries()) {
      if (index)
        check(
          new D(levels[index - 1][0]).cmp(positive(p)) ===
            (levels === book.bids ? 1 : -1),
        );
      positive(p);
      positive(q);
    }
  }
  check(positive(book.bids[0][0]).lt(book.asks[0][0]));
}
export function roundOrder(order: Order, rules: Rules): Order | null {
  const { side } = order;
  check(side === "buy" || side === "sell");
  const p = positive(order.price),
    lot = positive(rules.lot);
  let tick = positive(rules.tick);
  if (rules.significantDigits)
    tick = D.max(
      tick,
      D.min(1, new D(10).pow(p.e + 1 - rules.significantDigits)),
    );
  const price = p
    .div(tick)
    .toDP(0, side === "buy" ? D.ROUND_FLOOR : D.ROUND_CEIL)
    .mul(tick);
  const quantity = positive(order.quantity).div(lot).floor().mul(lot);
  if (
    price.isZero() ||
    quantity.isZero() ||
    quantity.lt(rules.minQuantity ?? 0) ||
    price.mul(quantity).lt(rules.minNotional)
  )
    return null;
  return { side, price: price.toFixed(), quantity: quantity.toFixed() };
}

// Preserve relative spreads and depth while moving the snapshot midpoint to a historical open.
export function depth(book: Book, open?: string) {
  const mid = new D(book.bids[0][0]).add(book.asks[0][0]).div(2);
  function levels(rows: Level[], direction: number) {
    return rows
      .map(([p, q]) => ({
        price: open ? new D(p).times(open).div(mid) : new D(p),
        size: new D(q),
      }))
      .sort((a, b) => direction * a.price.cmp(b.price));
  }
  return { buy: levels(book.asks, 1), sell: levels(book.bids, -1) };
}
export function consume(levels: ReturnType<typeof depth>["buy"], order: Order) {
  let quantity = new D(0),
    cost = new D(0);
  for (const l of levels) {
    if (
      order.side === "buy" ? l.price.gt(order.price) : l.price.lt(order.price)
    )
      break;
    const size = D.min(l.size, new D(order.quantity).sub(quantity));
    cost = cost.add(size.mul(l.price));
    quantity = quantity.add(size);
    l.size = l.size.sub(size);
    if (quantity.eq(order.quantity)) break;
  }
  return { quantity, cost };
}
