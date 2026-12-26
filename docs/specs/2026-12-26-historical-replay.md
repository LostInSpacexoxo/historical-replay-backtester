# Historical replay backtester v0.1.0

## Goal

Provide a Node 20+ TypeScript ESM library and CLI to collect public market data through ten Siebly SDKs, replay strategies deterministically and preview or explicitly execute their latest orders.

## Decisions

- Use native exchange symbols and SDK methods. Store sorted decimal-string candles and funding in JSONL with JSON market metadata, rules and L2 snapshot. Document instrument and historical depth limitations.
- Model a single instrument in quote currency. Decide at candle close, fill on subsequent events, and export the final decision separately. Use decimal.js for quantities and cash flows.
- Default to public data and previews. Require explicit live intent, bounded orders and notional, validated current rules and an append-only journal. Only cancel orders traceable to that journal. Preserve SDK attribution and disclose Hyperliquid fees.
- Fetch up to 96 completed hourly bars. Support nine spot and nine linear perpetual routes. Scale the snapshot to each open, share depth within a bar and expire remaining simulated size after that bar.
- Use live limit orders. Apply per-plan caps against the higher of the quote and limit. Persist intent before sending and bind cancellation receipts to accepted IDs. Block ambiguous retries for manual reconciliation.
- Ship compiled JavaScript and declarations under dist.

## Acceptance and tests

- All ten real clients fetch data and preserve signed order and cancel attribution against offline loopback fixtures.
- Verify identical replay output, accounting, rounding, strategies, execution gates and crash recovery with automated tests.
- Run typecheck, build, Prettier, offline tests and a temporary tarball import/CLI smoke test. Verify the keyless live suite refuses without BACKTESTER_LIVE_DATA=1. Production calls are excluded from this development run.
