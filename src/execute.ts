import { createHash, createHmac } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { fetchData } from "./data.js";
import { signedClient } from "./signed.js";
import {
  D,
  check,
  marketInfo,
  positive,
  consume,
  depth,
  roundOrder,
  type Plan,
  type Order,
} from "./model.js";

export const disclosure =
  "Hyperliquid SDK uses referral code SIEBLY and may request 0.1% builder-fee approval.";
type Caps = { maxOrders: number; maxNotionalUsd: string };
export type ExecutionOptions = (
  | ({ dryRun?: true; confirmLive?: false; journal?: string } & Partial<Caps>)
  | ({ dryRun: false; confirmLive: true; journal: string } & Caps)
) & { cancelOwnOrders?: boolean };

const tracing = () =>
  ["BITGET", "BYBIT", "CB", "GATE", "HTX", "KRAKEN", "KUCOIN"].some(
    (p) => process.env[p + "TRACE"],
  ) || process.env.NODE_DEBUG;
const traceAtImport = tracing();
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function orderId(id: unknown) {
  check(
    typeof id === "string" ||
      (typeof id === "number" && Number.isSafeInteger(id)),
  );
  check(/^[A-Za-z0-9_-]{1,128}$/.test(String(id)));
  return String(id);
}

type Event = {
  key: string;
  action: "submit" | "cancel" | "accepted" | "cancelled";
  id?: string;
  receipt?: string;
};
function recover(lines: string) {
  const states = new Map<string, Event>();
  for (const line of lines.split("\n")) {
    if (!line) continue;
    const e: Event = JSON.parse(line),
      prev = states.get(e.key);
    check(/^[a-f0-9]{64}$/.test(e.key));
    switch (e.action) {
      case "submit":
        check(!prev);
        break;
      case "accepted":
        check(prev?.action === "submit");
        orderId(e.id);
        break;
      case "cancel":
        check(prev?.action === "accepted" && prev.id === e.id);
        break;
      case "cancelled":
        check(prev?.action === "cancel" && prev.id === e.id);
        break;
      default:
        throw new Error("Invalid journal");
    }
    states.set(e.key, e);
  }
  return states;
}

async function withJournal<T>(
  path: string,
  fn: (
    states: Map<string, Event>,
    append: (e: Event) => Promise<void>,
  ) => Promise<T>,
) {
  const lock = path + ".lock";
  const handle = await open(lock, "wx", 0o600);
  try {
    const file = await open(path, "a+", 0o600);
    try {
      const lines = await file.readFile("utf8");
      check(!lines || lines.endsWith("\n"));
      return await fn(recover(lines), async (e) => {
        await file.appendFile(JSON.stringify(e) + "\n");
        await file.sync();
      });
    } finally {
      await file.close();
    }
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

export async function executeSignal(
  plan: Plan,
  options: ExecutionOptions = {},
) {
  return run(plan, options, process.env);
}

// Tests inject generated credentials and a loopback origin through this internal entry point.
export async function run(
  plan: Plan,
  options: ExecutionOptions,
  env: NodeJS.ProcessEnv,
  baseUrl?: string,
) {
  const market = marketInfo(plan);
  const {
    dryRun = true,
    maxOrders,
    maxNotionalUsd,
    journal,
    cancelOwnOrders = false,
  } = options;
  check(
    plan.dryRun === true &&
      Number.isSafeInteger(plan.time) &&
      plan.time >= 0 &&
      Array.isArray(plan.orders),
  );
  check(typeof dryRun === "boolean" && typeof cancelOwnOrders === "boolean");
  if (!dryRun) {
    check(
      options.confirmLive === true &&
        typeof journal === "string" &&
        journal.trim() &&
        maxOrders !== undefined &&
        maxNotionalUsd !== undefined,
    );
    check(!traceAtImport && !tracing());
  } else check(!options.confirmLive);
  if (maxOrders !== undefined)
    check(
      Number.isSafeInteger(maxOrders) &&
        maxOrders > 0 &&
        plan.orders.length <= maxOrders,
    );
  const cap =
    maxNotionalUsd === undefined ? undefined : positive(maxNotionalUsd);
  if (cap)
    check(
      market.exchange === "hyperliquid" ||
        /USD[TC]?(?:-SWAP)?$/i.test(market.symbol) ||
        (market.exchange === "kucoin" &&
          market.market === "perp" &&
          /USD[TC]M$/.test(market.symbol)),
    );
  const orders = plan.orders.map(({ side, price, quantity }): Order => {
    check(side === "buy" || side === "sell");
    return {
      side,
      price: positive(price).toFixed(),
      quantity: positive(quantity).toFixed(),
    };
  });
  if (cap)
    check(
      orders
        .reduce((sum, o) => sum.plus(new D(o.price).mul(o.quantity)), new D(0))
        .lte(cap),
    );
  const identity = JSON.stringify({ ...market, time: plan.time, orders });
  const { book, rules } = await fetchData({ ...market, limit: 0 }, baseUrl);
  const sides = depth(book);
  let total = new D(0);
  const previews = orders.map((order) => {
    const rounded = roundOrder(order, rules);
    if (!cancelOwnOrders)
      check(
        rounded &&
          rounded.quantity === order.quantity &&
          rounded.price === order.price,
      );
    const levels = sides[order.side];
    total = total.add(D.max(levels[0].price, order.price).mul(order.quantity));
    const { quantity, cost } = consume(levels, order);
    return {
      order,
      quote: levels[0].price.toFixed(),
      fillable: quantity.toFixed(),
      averagePrice: quantity.isZero() ? null : cost.div(quantity).toFixed(),
    };
  });
  if (cap) check(total.lte(cap));
  const summary = {
    dryRun,
    cancelOwnOrders,
    notionalUsd: total.toFixed(),
    previews,
    ...(!dryRun && market.exchange === "hyperliquid" ? { disclosure } : {}),
  };
  if (dryRun) return summary;
  try {
    const client = signedClient(market, env, baseUrl);
    const prefix = market.exchange.toUpperCase();
    const secret =
      env[
        prefix +
          (market.exchange === "hyperliquid" ? "_PRIVATE_KEY" : "_API_SECRET")
      ]!;
    const receipt = (key: string, id: string) =>
      createHmac("sha256", secret)
        .update(JSON.stringify(["replay-order-v1", key, id]))
        .digest("hex");
    const scope = hash(
      [
        env[
          market.exchange.toUpperCase() +
            (market.exchange === "hyperliquid" ? "_PRIVATE_KEY" : "_API_KEY")
        ],
        market.exchange === "htx" ? env.HTX_ACCOUNT_ID : "",
        identity,
      ].join("|"),
    );
    return await withJournal(journal!, async (states, append) => {
      const actions: string[] = [];
      for (const [i, order] of orders.entries()) {
        const key = hash(scope + "#" + i),
          state = states.get(key);
        if (state?.action === "submit" || state?.action === "cancel")
          throw new Error("Unresolved order");
        if (cancelOwnOrders) {
          if (state?.action !== "accepted") {
            actions.push("skipped");
            continue;
          }
          const id = orderId(state.id);
          check(state.receipt === receipt(key, id));
          await append({ key, action: "cancel", id });
          await client.cancel(id);
          await append({ key, action: "cancelled", id });
          actions.push("cancelled");
        } else if (!state) {
          const quantity = new D(order.quantity)
            .div(rules.contractSize ?? 1)
            .toFixed();
          await append({ key, action: "submit" });
          const id = orderId(await client.submit({ ...order, quantity }));
          check(
            ![
              secret,
              env[prefix + "_API_KEY"],
              env[prefix + "_API_PASSPHRASE"],
            ].some((value) => value && id.includes(value)),
          );
          await append({
            key,
            action: "accepted",
            id,
            receipt: receipt(key, id),
          });
          actions.push("accepted");
        } else actions.push("skipped");
      }
      return { ...summary, actions };
    });
  } catch {
    throw new Error(
      "Execution blocked or uncertain. Reconcile the journal before retrying.",
    );
  }
}
