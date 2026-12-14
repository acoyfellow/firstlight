import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { segments } from "../../cloudterm/core/segments.ts";
import { cols, rows, scrollback, workloads } from "../../termlab/bench/workloads.ts";

interface StageTiming {
  ingestMs: number;
  resize5Ms: number;
  viewportReadMs: number;
  fullSearchMs: number;
  serializeMs: number;
  continuedInputMs: number;
  secondResizeMs: number;
  totalLifecycleMs: number;
  downstreamAfterResizeMs: number;
  resizeCopiedBytes: number;
  downstreamCopiedBytes: number;
  rssDeltaBytes: number;
}

const work = workloads["resize-reflow"]!;
const gridSourcePath = resolve("/Users/jcoeyman/cloudflare/cloudterm/src/grid.ts");
const headlessEntry = resolve("/Users/jcoeyman/cloudflare/cloudterm/src/headless.ts");
const originalGrid = readFileSync(gridSourcePath, "utf8");

async function buildVariant(kind: "js" | "phase3") {
  let gridCode = kind === "js" ? originalGrid : segments(originalGrid);
  if (kind === "phase3") {
    gridCode = gridCode.replace(
      "const cells=new Uint32Array(this.width);",
      "globalThis.__flCopyBytes = (globalThis.__flCopyBytes || 0) + (4 * this.width); const cells=new Uint32Array(this.width);",
    );
  } else {
    gridCode = gridCode.replace(
      "nextRow.codes.set(flat.subarray(offset, offset + chunkLen));",
      "globalThis.__flCopyBytes = (globalThis.__flCopyBytes || 0) + (4 * chunkLen); nextRow.codes.set(flat.subarray(offset, offset + chunkLen));",
    );
    gridCode = gridCode.replace(
      "flat.set(r.codes.subarray(0, len), pos);",
      "globalThis.__flCopyBytes = (globalThis.__flCopyBytes || 0) + (4 * len); flat.set(r.codes.subarray(0, len), pos);",
    );
  }
  const built = await Bun.build({
    entrypoints: [headlessEntry],
    target: "bun",
    plugins: [
      {
        name: `fl-audit-${kind}`,
        setup(b) {
          b.onLoad({ filter: /cloudterm\/src\/.*\.ts$/ }, async ({ path }) => {
            if (path.endsWith("/grid.ts")) {
              return { loader: "ts", contents: gridCode };
            }
            return { loader: "ts", contents: await Bun.file(path).text() };
          });
        },
      },
    ],
  });
  if (!built.success) {
    throw new Error(built.logs.map(String).join("\n"));
  }
  const mod = await import(URL.createObjectURL(built.outputs[0]));
  return mod.createHeadless as (c: number, r: number, opts?: { maxScrollback?: number }) => any;
}

function measureRound(createHeadless: any): StageTiming {
  const g = globalThis as any;
  const rssStart = process.memoryUsage().rss;
  const t = createHeadless(cols, rows, { maxScrollback: scrollback });

  g.__flCopyBytes = 0;
  const t0 = performance.now();
  t.feedString(work.input);
  const t1 = performance.now();

  g.__flCopyBytes = 0;
  for (const [c, r] of work.resizes!) {
    t.resize(c, r);
  }
  const t2 = performance.now();
  const resizeCopiedBytes = g.__flCopyBytes;

  g.__flCopyBytes = 0;
  let checksum = 0;
  const totalLines = t.grid.totalLines();
  const vpStart = Math.max(0, totalLines - t.grid.rows);
  for (let i = vpStart; i < totalLines; i++) {
    const line = t.grid.renderLine(i);
    const codes = line.codes;
    for (let x = 0; x < codes.length; x++) {
      checksum = (checksum + codes[x]) | 0;
    }
  }
  const t3 = performance.now();

  let hits = 0;
  for (let i = 0; i < totalLines; i++) {
    const line = t.grid.renderLine(i);
    const codes = line.codes;
    for (let x = 0; x < codes.length; x++) {
      if ((codes[x] & 0x1fffff) === 101) hits++;
    }
  }
  const t4 = performance.now();

  const serialized = t.serialize();
  checksum = (checksum + serialized.length + hits) | 0;
  const t5 = performance.now();
  const downstreamCopiedBytes = g.__flCopyBytes;

  t.feedString("POST-RESIZE LINE \x1b[32mOK\x1b[0m\r\n".repeat(400));
  const totalAfter = t.grid.totalLines();
  for (let i = Math.max(0, totalAfter - t.grid.rows); i < totalAfter; i++) {
    const line = t.grid.renderLine(i);
    checksum = (checksum + line.codes[0]) | 0;
  }
  const t6 = performance.now();

  t.resize(96, 32);
  t.resize(120, 40);
  const totalFinal = t.grid.totalLines();
  for (let i = Math.max(0, totalFinal - t.grid.rows); i < totalFinal; i++) {
    const line = t.grid.renderLine(i);
    checksum = (checksum + line.codes[0]) | 0;
  }
  const t7 = performance.now();
  const rssEnd = process.memoryUsage().rss;

  if (checksum === -999999999) console.log(checksum);

  const ingestMs = t1 - t0;
  const resize5Ms = t2 - t1;
  const viewportReadMs = t3 - t2;
  const fullSearchMs = t4 - t3;
  const serializeMs = t5 - t4;
  const continuedInputMs = t6 - t5;
  const secondResizeMs = t7 - t6;
  const downstreamAfterResizeMs = viewportReadMs + fullSearchMs + serializeMs;
  const totalLifecycleMs = t7 - t0;

  return {
    ingestMs,
    resize5Ms,
    viewportReadMs,
    fullSearchMs,
    serializeMs,
    continuedInputMs,
    secondResizeMs,
    totalLifecycleMs,
    downstreamAfterResizeMs,
    resizeCopiedBytes,
    downstreamCopiedBytes,
    rssDeltaBytes: rssEnd - rssStart,
  };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

async function main() {
  const rounds = 7;
  const jsFactory = await buildVariant("js");
  const p3Factory = await buildVariant("phase3");

  measureRound(jsFactory);
  measureRound(p3Factory);

  const jsRounds: StageTiming[] = [];
  const p3Rounds: StageTiming[] = [];
  for (let i = 0; i < rounds; i++) {
    if (i % 2 === 0) {
      jsRounds.push(measureRound(jsFactory));
      p3Rounds.push(measureRound(p3Factory));
    } else {
      p3Rounds.push(measureRound(p3Factory));
      jsRounds.push(measureRound(jsFactory));
    }
  }

  const summarize = (list: StageTiming[]) => ({
    ingestMs: Number(median(list.map((r) => r.ingestMs)).toFixed(3)),
    resize5Ms: Number(median(list.map((r) => r.resize5Ms)).toFixed(3)),
    viewportReadMs: Number(median(list.map((r) => r.viewportReadMs)).toFixed(3)),
    fullSearchMs: Number(median(list.map((r) => r.fullSearchMs)).toFixed(3)),
    serializeMs: Number(median(list.map((r) => r.serializeMs)).toFixed(3)),
    continuedInputMs: Number(median(list.map((r) => r.continuedInputMs)).toFixed(3)),
    secondResizeMs: Number(median(list.map((r) => r.secondResizeMs)).toFixed(3)),
    downstreamAfterResizeMs: Number(median(list.map((r) => r.downstreamAfterResizeMs)).toFixed(3)),
    totalLifecycleMs: Number(median(list.map((r) => r.totalLifecycleMs)).toFixed(3)),
    resizeCopiedBytes: median(list.map((r) => r.resizeCopiedBytes)),
    downstreamCopiedBytes: median(list.map((r) => r.downstreamCopiedBytes)),
  });

  const js = summarize(jsRounds);
  const p3 = summarize(p3Rounds);

  const resizeSavedMs = Number((js.resize5Ms - p3.resize5Ms).toFixed(3));
  const downstreamAddedMs = Number((p3.downstreamAfterResizeMs - js.downstreamAfterResizeMs).toFixed(3));
  const netLifecycleDeltaMs = Number((p3.totalLifecycleMs - js.totalLifecycleMs).toFixed(3));
  const displacedDebtDetected = p3.downstreamCopiedBytes > 0 || downstreamAddedMs > resizeSavedMs;
  const verdict =
    p3.downstreamCopiedBytes > 0 && downstreamAddedMs > 0
      ? netLifecycleDeltaMs < 0
        ? "PARTIALLY_DISPLACED_NET_POSITIVE_NEEDS_READ_THROUGH"
        : "DISPLACED_WORK_NET_REGRESSION"
      : netLifecycleDeltaMs < 0
        ? "GENUINE_ELIMINATION"
        : "NO_NET_GAIN";

  const receipt = {
    kind: "finding",
    id: "FL-FINDING-001",
    timestamp: new Date().toISOString(),
    title: "First Light: Phase 3 Segmented Storage Materialization Debt Audit",
    status: verdict,
    boundary: "complete-lifecycle",
    rounds,
    subjectRev: "c60bda35d9220afc5eaf4662b50961fb327283f8",
    summary:
      "Phase 3 saved " +
      resizeSavedMs +
      "ms during 5 resizes (0B copied at resize), then lazily materialized " +
      p3.downstreamCopiedBytes +
      " bytes (" +
      downstreamAddedMs +
      "ms extra) during downstream viewport/search/serialize reads. Net complete-lifecycle delta: " +
      netLifecycleDeltaMs +
      "ms.",
    js,
    phase3: p3,
    analysis: {
      resizeSavedMs,
      downstreamAddedMs,
      netLifecycleDeltaMs,
      phase3ResizeCopiedBytes: p3.resizeCopiedBytes,
      phase3DownstreamMaterializedBytes: p3.downstreamCopiedBytes,
      displacedDebtDetected,
      recommendation:
        p3.downstreamCopiedBytes > 0
          ? "Phase 3 lazily materialized " +
            p3.downstreamCopiedBytes +
            " bytes on downstream read/search/serialize AFTER resize stopped. Eliminate lazy flat materialization via read-through segment iteration before any public claim."
          : "Zero downstream materialization detected.",
    },
    evidenceLineage: [
      "specs/experiment_execution.spock#no_admitted_deferred_debt",
      "domain/src/ExperimentTrial/ExperimentTrial.aggregate.ts",
      "bench/first-light-audit.ts",
    ],
    hardwareCounters: [
      {
        name: "cpu_cycles",
        status: "BLOCKED",
        value: "BLOCKED",
        note: "xcrun xctrace CPU Counters blocked by DTServiceHub permission error",
      },
      {
        name: "branch_mispredictions",
        status: "BLOCKED",
        value: "BLOCKED",
        note: "xcrun xctrace CPU Counters blocked by DTServiceHub permission error",
      },
    ],
  };

  const receiptPath = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/first-light.jsonl";
  mkdirSync(dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, JSON.stringify(receipt) + "\n");
  console.log(JSON.stringify(receipt, null, 2));
}

main();
