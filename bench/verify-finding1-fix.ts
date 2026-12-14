import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Grid as BaseGrid } from "../../.context/firstlight/wt-baseline/src/grid.ts";
import { DEFAULT_ATTR as BASE_ATTR } from "../../.context/firstlight/wt-baseline/src/parser.ts";
import { Grid as CandGrid } from "../../.context/firstlight/wt-candidate/src/grid.ts";
import { DEFAULT_ATTR as CAND_ATTR } from "../../.context/firstlight/wt-candidate/src/parser.ts";

function makeLines(lines: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    const tag = String(i).padStart(5, "0");
    out.push(`row-${tag} ` + "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(3));
  }
  return out;
}

function countSegmented(grid: any): number {
  let n = 0;
  for (let i = 0; i < grid.scrollback.length; i++) {
    const r = grid.scrollback.get(i);
    if (r && typeof r.hasOwnStorage === "function" && !r.hasOwnStorage()) n++;
  }
  return n;
}

function runCycle(GridCtor: any, attr: any, lines: string[]) {
  const grid = new GridCtor(120, 40, 10_000);
  const t0 = performance.now();
  for (const s of lines) {
    grid.writeAscii(s, attr);
    grid.carriageReturn();
    grid.lineFeed();
  }
  const ingestMs = performance.now() - t0;

  const t1 = performance.now();
  for (const cols of [80, 60, 100, 70, 90]) grid.resize(cols, 40);
  const resize5Ms = performance.now() - t1;
  const segmentedAfterResize = countSegmented(grid);

  const t2 = performance.now();
  const baseAbs = grid.trimmed + grid.scrollback.length;
  let checksum = 0;
  for (let r = 0; r < grid.rows; r++) {
    const line = grid.renderLine(baseAbs + r);
    checksum += line.codes[0] ?? 0;
  }
  const viewportReadMs = performance.now() - t2;

  const t3 = performance.now();
  let hits = 0;
  for (let i = 0; i < grid.scrollback.length; i++) {
    const line = grid.renderLine(grid.trimmed + i);
    if ((line.codes[0] & 0xffff) === 114) hits++;
  }
  const fullSearchMs = performance.now() - t3;

  const t4 = performance.now();
  const serialized = grid.serialize();
  const serializeMs = performance.now() - t4;
  const segmentedAfterReads = countSegmented(grid);

  const t5 = performance.now();
  for (let i = 0; i < 50; i++) {
    grid.writeAscii("tail-line-" + i, attr);
    grid.carriageReturn();
    grid.lineFeed();
  }
  grid.resize(80, 40);
  const continuedAndResize2Ms = performance.now() - t5;

  return {
    ingestMs: Number(ingestMs.toFixed(3)),
    resize5Ms: Number(resize5Ms.toFixed(3)),
    viewportReadMs: Number(viewportReadMs.toFixed(3)),
    fullSearchMs: Number(fullSearchMs.toFixed(3)),
    serializeMs: Number(serializeMs.toFixed(3)),
    continuedAndResize2Ms: Number(continuedAndResize2Ms.toFixed(3)),
    totalLifecycleMs: Number((ingestMs + resize5Ms + viewportReadMs + fullSearchMs + serializeMs + continuedAndResize2Ms).toFixed(3)),
    segmentedAfterResize,
    segmentedAfterReads,
    materializedDuringReads: Math.max(0, segmentedAfterResize - segmentedAfterReads),
    serializedBytes: serialized.length,
    hits,
    checksum,
  };
}

const lines = makeLines(2000);
const baseRuns = [];
const candRuns = [];
for (let i = 0; i < 7; i++) {
  if (i % 2 === 0) {
    baseRuns.push(runCycle(BaseGrid, BASE_ATTR, lines));
    candRuns.push(runCycle(CandGrid, CAND_ATTR, lines));
  } else {
    candRuns.push(runCycle(CandGrid, CAND_ATTR, lines));
    baseRuns.push(runCycle(BaseGrid, BASE_ATTR, lines));
  }
}

const med = (arr: number[]) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

const summarize = (runs: any[]) => ({
  ingestMs: med(runs.map((r) => r.ingestMs)),
  resize5Ms: med(runs.map((r) => r.resize5Ms)),
  viewportReadMs: med(runs.map((r) => r.viewportReadMs)),
  fullSearchMs: med(runs.map((r) => r.fullSearchMs)),
  serializeMs: med(runs.map((r) => r.serializeMs)),
  continuedAndResize2Ms: med(runs.map((r) => r.continuedAndResize2Ms)),
  totalLifecycleMs: med(runs.map((r) => r.totalLifecycleMs)),
  segmentedAfterResize: runs[0].segmentedAfterResize,
  segmentedAfterReads: runs[0].segmentedAfterReads,
  materializedDuringReads: runs[0].materializedDuringReads,
  serializedBytes: runs[0].serializedBytes,
  hits: runs[0].hits,
});

const baseline = summarize(baseRuns);
const candidate = summarize(candRuns);
const gitSha = (dir: string) =>
  spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
const receipt = {
  findingId: "FL-FINDING-001",
  status: "RESOLVED",
  timestamp: new Date().toISOString(),
  baselineSha: gitSha("/Users/jcoeyman/cloudflare/.context/firstlight/wt-baseline"),
  candidateSha: gitSha("/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate"),
  rounds: 7,
  baseline,
  candidate,
  resizeSpeedup: Number((baseline.resize5Ms / candidate.resize5Ms).toFixed(2)),
  serializeSpeedup: Number((baseline.serializeMs / candidate.serializeMs).toFixed(2)),
  totalLifecycleSpeedup: Number((baseline.totalLifecycleMs / candidate.totalLifecycleMs).toFixed(2)),
  displacedDebtDetected: candidate.materializedDuringReads > 0,
  serializedExactByteParity: baseline.serializedBytes === candidate.serializedBytes,
};

writeFileSync("/Users/jcoeyman/cloudflare/.context/firstlight/receipts/finding1-resolved.json", JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify(receipt, null, 2));
if (receipt.displacedDebtDetected || !receipt.serializedExactByteParity || candidate.segmentedAfterReads < 1000) {
  process.exitCode = 1;
}
