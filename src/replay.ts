import {
  D,
  check,
  marketInfo,
  validateSnapshot,
  positive,
  numberString,
  roundOrder,
  depth,
  consume,
  type Order,
  type Dataset,
  type Exchange,
  type Candle,
  type Plan,
} from "./model.js";

export const strategies = [
  "sma-crossover",
  "mean-reversion-zscore",
  "funding-carry",
  "grid-band",
] as const;
export type StrategyContext = {
  index: number;
  candle: Candle;
  history: readonly Candle[];
  position: string;
  cash: string;
  fundingRate: string;
};
export type Strategy = (ctx: StrategyContext) => Order | Order[] | null;
export type Fees = { maker: string; taker: string };
export type ReplayOptions = {
  strategy?: Strategy | (typeof strategies)[number];
  initialCash?: string;
  quantity?: string;
  fees?: Fees;
};
export type Trade = Order & {
  time: number;
  liquidity: "maker" | "taker";
  fee: string;
  position: string;
  cash: string;
};

// Illustrative base-tier rates in basis points, spot followed by linear perpetual.
const schedules: Record<Exchange, [number, number, number, number]> = {
  gateio: [10, 10, 2, 5],
  kucoin: [10, 10, 2, 6],
  coinbase: [40, 60, 0, 0],
  hyperliquid: [0, 0, 1.5, 4.5],
  kraken: [25, 40, 2, 5],
  htx: [20, 20, 2, 5],
  binance: [10, 10, 2, 5],
  bybit: [10, 10, 2, 5.5],
  okx: [8, 10, 2, 5],
  bitget: [10, 10, 2, 6],
};
function builtIn(
  strategy: Exclude<ReplayOptions["strategy"], Strategy | undefined>,
  size: InstanceType<typeof D>,
  spot: boolean,
): Strategy {
  check(strategies.includes(strategy));
  return ({ history, candle, position, fundingRate }) => {
    const p = new D(candle.close),
      pos = new D(position);
    const mean = (n: number) =>
      D.sum(...history.slice(-n).map((c) => c.close)).div(n);
    let target = 0;
    switch (strategy) {
      case "sma-crossover":
        if (history.length < 20) return null;
        target = mean(5).cmp(mean(20));
        break;
      case "mean-reversion-zscore": {
        if (history.length < 20) return null;
        const m = mean(20),
          sd = D.sum(
            ...history.slice(-20).map((c) => new D(c.close).sub(m).pow(2)),
          )
            .div(20)
            .sqrt();
        const z = sd.isZero() ? new D(0) : p.sub(m).div(sd);
        if (z.abs().gt("0.5") && z.abs().lt(2)) return null;
        target = z.gte(2) ? -1 : z.lte(-2) ? 1 : 0;
        break;
      }
      case "funding-carry":
        target = -new D(fundingRate).cmp(0);
        break;
      case "grid-band": {
        const orders: Order[] = [];
        if (pos.lt(size))
          orders.push({
            side: "buy",
            price: p.times("0.99").toFixed(),
            quantity: size.toFixed(),
          });
        if (pos.gt(spot ? 0 : size.neg()))
          orders.push({
            side: "sell",
            price: p.times("1.01").toFixed(),
            quantity: (spot ? D.min(pos, size) : size).toFixed(),
          });
        return orders;
      }
    }
    const delta = size.mul(spot ? Math.max(target, 0) : target).sub(pos);
    if (delta.isZero()) return null;
    return {
      side: delta.gt(0) ? "buy" : "sell",
      quantity: delta.abs().toFixed(),
      price: p.mul(delta.gt(0) ? "1.005" : "0.995").toFixed(),
    };
  };
}

function stats(returns: InstanceType<typeof D>[], period: number) {
  const n = returns.length;
  const mean = returns.reduce((sum, r) => sum.plus(r), new D(0)).div(n);
  const ratio = (down: boolean) => {
    const variance = returns
      .reduce(
        (sum, r) => sum.plus((down ? D.min(0, r) : r.sub(mean)).pow(2)),
        new D(0),
      )
      .div(n);
    return variance.isZero()
      ? "0"
      : mean
          .div(variance.sqrt())
          .mul(new D(365 * 86400000).div(period).sqrt())
          .toFixed();
  };
  return { sharpe: ratio(false), sortino: ratio(true) };
}
export function replay(data: Dataset, options: ReplayOptions = {}) {
  const market = marketInfo(data);
  validateSnapshot(data);
  const { candles, funding } = data;
  check(candles.length > 0);
  for (const rows of [candles, funding])
    rows.forEach(({ time }, i) =>
      check(
        Number.isSafeInteger(time) &&
          time >= 0 &&
          (!i || time > rows[i - 1].time),
      ),
    );
  check(!funding.length || data.market === "perp");
  for (const f of funding) numberString(f.rate);
  const rates = schedules[data.exchange],
    offset = data.market === "spot" ? 0 : 2;
  const maker = options.fees
    ? numberString(options.fees.maker)
    : new D(rates[offset]).div(10000);
  const taker = options.fees
    ? numberString(options.fees.taker)
    : new D(rates[offset + 1]).div(10000);
  const strategy =
    typeof options.strategy === "function"
      ? options.strategy
      : builtIn(
          options.strategy ?? "sma-crossover",
          positive(options.quantity ?? "1"),
          data.market === "spot",
        );
  const ledger: Trade[] = [],
    equityCurve: { time: number; equity: string }[] = [],
    history: Candle[] = [],
    returns: InstanceType<typeof D>[] = [];
  let cash = positive(options.initialCash ?? "10000"),
    peak = cash,
    prior = cash,
    base = cash;
  let position = new D(0),
    fees = position,
    paid = position,
    drawdown = position,
    gain = position,
    loss = position;
  let wins = 0,
    closed = 0,
    cursor = 0,
    rate = "0",
    orders: Order[] = [];
  const period =
    candles.length > 1 ? candles[1].time - candles[0].time : 3600000;
  function fund(until: number, mark: string) {
    while (cursor < funding.length && funding[cursor].time <= until) {
      rate = funding[cursor++].rate;
      const change = position.times(mark).times(rate).neg();
      paid = paid.plus(change);
      cash = cash.plus(change);
    }
  }
  for (const [index, candle] of candles.entries()) {
    const { open, high, low, close, time } = candle;
    check(
      positive(high).gte(D.max(positive(open), positive(close))) &&
        positive(low).lte(D.min(open, close)) &&
        numberString(candle.volume).gte(0),
    );
    fund(time, open);
    const levels = depth(data.book, open);
    for (const order of orders) {
      const { side, price } = order;
      const buy = side === "buy",
        book = levels[side];
      const crosses = buy ? book[0].price.lte(price) : book[0].price.gte(price);
      if (!crosses && (buy ? new D(low).gt(price) : new D(high).lt(price)))
        continue;
      const { quantity, cost } = crosses
        ? consume(book, order)
        : {
            quantity: new D(order.quantity),
            cost: new D(order.quantity).times(price),
          };
      if (quantity.isZero()) continue;
      const fee = cost.times(crosses ? taker : maker);
      const next = position.add(buy ? quantity : quantity.neg());
      if (!position.isZero() && next.cmp(0) !== position.cmp(0)) {
        // Split a reversal's fee between closing and opening the two positions.
        const fraction = position.abs().div(quantity);
        const flat = cash.add(
          cost
            .mul(buy ? -1 : 1)
            .sub(fee)
            .mul(fraction),
        );
        const profit = flat.sub(base);
        closed++;
        if (profit.gt(0)) {
          wins++;
          gain = gain.add(profit);
        } else loss = loss.sub(profit);
        base = flat;
      }
      position = next;
      fees = fees.add(fee);
      cash = cash.add(buy ? cost.neg() : cost).sub(fee);
      ledger.push({
        time,
        side,
        liquidity: crosses ? "taker" : "maker",
        price: cost.div(quantity).toFixed(),
        quantity: quantity.toFixed(),
        fee: fee.toFixed(),
        position: position.toFixed(),
        cash: cash.toFixed(),
      });
    }
    fund(
      Math.min(time + period, candles[index + 1]?.time ?? Infinity) - 1,
      close,
    );
    const equity = cash.plus(position.times(close));
    peak = D.max(peak, equity);
    drawdown = D.max(drawdown, peak.sub(equity).div(peak));
    returns.push(
      prior.isZero() ? new D(0) : equity.sub(prior).div(prior.abs()),
    );
    prior = equity;
    equityCurve.push({ time, equity: equity.toFixed() });
    history.push(candle);
    const signal = strategy({
      index,
      candle,
      history,
      position: position.toFixed(),
      cash: cash.toFixed(),
      fundingRate: rate,
    });
    orders = (Array.isArray(signal) ? signal : signal ? [signal] : [])
      .map((o) => roundOrder(o, data.rules))
      .filter((o) => o !== null);
  }
  const plan: Plan = {
    ...market,
    time: candles.at(-1)!.time,
    dryRun: true,
    orders,
  };
  return {
    metrics: {
      finalEquity: prior.toFixed(),
      ...stats(returns, period),
      maxDrawdown: drawdown.toFixed(),
      winRate: closed ? new D(wins).div(closed).toFixed() : "0",
      profitFactor: loss.isZero() ? null : gain.div(loss).toFixed(),
      totalFees: fees.toFixed(),
      totalFunding: paid.toFixed(),
    },
    equityCurve,
    ledger,
    plan,
  };
}
