import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ReceiptRecord, SpockTraceEvent } from "./investigation.ts";

export * from "./investigation.ts";
export * from "./instrument.ts";
export * from "./lifecycle.ts";
export * from "./ledger.ts";
export * from "./three-arm.ts";
export * from "./boundary-fuzzer.ts";

export function writeTrace<TState>(
  path: string,
  events: readonly SpockTraceEvent<TState>[],
): void {
  mkdirSync(dirname(path), { recursive: true });
  const content = events.map((event) => JSON.stringify(event)).join("\n");
  writeFileSync(path, content.length > 0 ? `${content}\n` : "", "utf8");
}

export function appendReceipt(
  path: string,
  record: ReceiptRecord | Record<string, unknown>,
): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}
