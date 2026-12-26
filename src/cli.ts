#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  fetchData,
  saveDataset,
  loadDataset,
  replay,
  executeSignal,
  disclosure,
  strategies,
  exchanges,
  type Exchange,
  type Plan,
  type Trade,
} from "./index.js";
import { check } from "./model.js";

const help = `historical-replay-backtester 0.1.0

fetch-data --exchange NAME --symbol SYMBOL --out DIR [--market spot|perp] [--limit 72]
replay --data DIR [--strategy NAME] [--quantity 1] [--initial-cash 10000]
       [--maker-fee RATE --taker-fee RATE] [--format json|csv|table] [--out DIR]
execute-signal --plan FILE [--cancel-own-orders]
       [--live --confirm-live --max-orders N --max-notional-usd USD --journal FILE]

Exchanges  ${exchanges.join(", ")}
Strategies  ${strategies.join(", ")}
Replay with --out writes plan.json, ledger.csv and result.json.
Execution defaults to a public quote preview. Credentials come from the environment only.
${disclosure}`;

const string = { type: "string" } as const,
  flag = { type: "boolean" } as const;
function csv(ledger: Trade[]) {
  const fields: (keyof Trade)[] = [
    "time",
    "side",
    "price",
    "quantity",
    "liquidity",
    "fee",
    "position",
    "cash",
  ];
  return (
    [
      fields.join(","),
      ...ledger.map((t) => fields.map((k) => t[k]).join(",")),
    ].join("\n") + "\n"
  );
}
function need(v: string | undefined) {
  check(v);
  return v;
}
function json(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    args.includes("--help")
  )
    return console.log(help);
  switch (command) {
    case "fetch-data": {
      const { values: v } = parseArgs({
        args,
        options: {
          exchange: string,
          symbol: string,
          out: string,
          market: string,
          limit: string,
        },
      });
      const out = need(v.out),
        exchange = need(v.exchange) as Exchange;
      const market = v.market ?? (exchange === "hyperliquid" ? "perp" : "spot");
      check(market === "spot" || market === "perp");
      const limit = Number(v.limit ?? 72);
      check(limit > 0);
      const data = await fetchData({
        exchange,
        symbol: need(v.symbol),
        market,
        limit,
      });
      await saveDataset(out, data);
      console.log(
        JSON.stringify({
          exchange,
          candles: data.candles.length,
          funding: data.funding.length,
        }),
      );
      break;
    }
    case "replay": {
      const { values: v } = parseArgs({
        args,
        options: {
          data: string,
          out: string,
          strategy: string,
          quantity: string,
          "initial-cash": string,
          "maker-fee": string,
          "taker-fee": string,
          format: string,
        },
      });
      const maker = v["maker-fee"],
        taker = v["taker-fee"];
      const format = v.format ?? "json";
      check(["json", "csv", "table"].includes(format));
      const result = replay(await loadDataset(need(v.data)), {
        strategy: v.strategy as (typeof strategies)[number] | undefined,
        quantity: v.quantity,
        initialCash: v["initial-cash"],
        fees:
          maker !== undefined || taker !== undefined
            ? { maker: need(maker), taker: need(taker) }
            : undefined,
      });
      if (v.out) {
        await mkdir(v.out, { recursive: true });
        await writeFile(join(v.out, "result.json"), json(result));
        await writeFile(join(v.out, "ledger.csv"), csv(result.ledger));
        await writeFile(join(v.out, "plan.json"), json(result.plan));
      }
      if (format === "table") {
        console.table(result.metrics);
        console.table(result.ledger);
        console.log(json(result.plan));
      } else
        process.stdout.write(
          format === "csv" ? csv(result.ledger) : json(result),
        );
      break;
    }
    case "execute-signal": {
      const { values: v } = parseArgs({
        args,
        options: {
          plan: string,
          live: flag,
          "confirm-live": flag,
          "max-orders": string,
          "max-notional-usd": string,
          journal: string,
          "cancel-own-orders": flag,
        },
      });
      const plan: Plan = JSON.parse(await readFile(need(v.plan), "utf8"));
      if (plan.exchange === "hyperliquid" && v.live) console.error(disclosure);
      check(Boolean(v.live) === Boolean(v["confirm-live"]));
      const cancelOwnOrders = v["cancel-own-orders"];
      const result = await executeSignal(
        plan,
        v.live
          ? {
              dryRun: false,
              confirmLive: true,
              maxOrders: Number(need(v["max-orders"])),
              maxNotionalUsd: need(v["max-notional-usd"]),
              journal: need(v.journal),
              cancelOwnOrders,
            }
          : {
              dryRun: true,
              cancelOwnOrders,
              maxOrders:
                v["max-orders"] === undefined
                  ? undefined
                  : Number(v["max-orders"]),
              maxNotionalUsd: v["max-notional-usd"],
            },
      );
      process.stdout.write(json(result));
      break;
    }
    default:
      throw new Error("Unknown command");
  }
}
main().catch(() => {
  console.error(
    "Command failed. Check --help, inputs and market access. For live attempts reconcile the journal before retrying.",
  );
  process.exitCode = 1;
});
