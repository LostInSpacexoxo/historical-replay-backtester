import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { saveDataset } from "../dist/index.js";

function cli(...args) {
  return spawnSync(process.execPath, ["dist/cli.js", ...args], {
    encoding: "utf8",
  });
}
test("CLI replays files, exports CSV and plan, refuses incomplete live intent without echoing args", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "replay-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const candle = {
    open: "100",
    high: "110",
    low: "90",
    close: "100",
    volume: "3",
  };
  await saveDataset(dir, {
    exchange: "hyperliquid",
    symbol: "BTC",
    market: "perp",
    rules: { tick: "0.01", lot: "0.01", minNotional: "10" },
    book: { bids: [["99", "2"]], asks: [["101", "2"]] },
    candles: [
      { ...candle, time: 0 },
      { ...candle, time: 3600000 },
    ],
    funding: [],
  });
  const args = [
    "replay",
    "--data",
    dir,
    "--out",
    dir,
    "--strategy",
    "grid-band",
  ];
  const { stdout, status } = cli(...args, "--format", "csv");
  assert.equal(status, 0);
  assert.equal(stdout, await readFile(join(dir, "ledger.csv"), "utf8"));
  assert.match(stdout, /maker/);
  const plan = join(dir, "plan.json");
  const result = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(plan, "utf8")), result.plan);
  assert.deepEqual(JSON.parse(cli(...args).stdout), result);
  assert.match(cli(...args, "--format", "table").stdout, /profitFactor/);
  const execute = ["execute-signal", "--plan", plan];
  const blocked = cli(...execute, "--live");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /SIEBLY.*0.1%/);
  assert.equal(cli(...execute, "--confirm-live").status, 1);
  assert.equal(cli(...execute, "--live", "--confirm-live").status, 1);
  const marker = randomUUID();
  const invalid = cli(...execute, "--api-key=" + marker);
  assert.equal(invalid.status, 1);
  assert.ok(!(invalid.stdout + invalid.stderr).includes(marker));
  await writeFile(plan, marker);
  assert.ok(!cli(...execute).stderr.includes(marker));
});
