import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const cwd = await mkdtemp(join(tmpdir(), "replay-pack-"));
try {
  await writeFile(join(cwd, "package.json"), JSON.stringify({ private: true }));
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", cwd],
      { encoding: "utf8" },
    ),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(cwd, filename),
    ],
    { cwd, stdio: "inherit" },
  );
  const help = execFileSync(
    join(cwd, "node_modules", ".bin", "historical-replay-backtester"),
    ["--help"],
    { cwd, encoding: "utf8" },
  );
  assert.match(help, /execute-signal/);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {fetchData,replay,executeSignal} from 'historical-replay-backtester'
if (![fetchData,replay,executeSignal].every(x=>typeof x==='function'))process.exit(1)`,
    ],
    { cwd, stdio: "inherit" },
  );
  console.log("Packed CLI and ESM import passed");
} finally {
  await rm(cwd, { recursive: true, force: true });
}
