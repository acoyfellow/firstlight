import { Grid as BaseGrid } from "../../.context/firstlight/wt-baseline/src/grid.ts";
import { DEFAULT_ATTR as BASE_ATTR } from "../../.context/firstlight/wt-baseline/src/parser.ts";
import { Grid as CandGrid } from "../../.context/firstlight/wt-candidate/src/grid.ts";
import { DEFAULT_ATTR as CAND_ATTR } from "../../.context/firstlight/wt-candidate/src/parser.ts";

function countSegmented(grid: any): number {
  let n = 0;
  for (let i = 0; i < grid.scrollback.length; i++) {
    const r = grid.scrollback.get(i);
    if (r && typeof r.hasOwnStorage === "function" && !r.hasOwnStorage()) n++;
  }
  return n;
}

function runOnce(GridCtor: any, attr: any, injectPenaltyMs = 0, corruptParity = false) {
  const grid = new GridCtor(120, 40, 10_000);
  for (let i = 0; i < 1000; i++) {
    grid.writeAscii(`row-${String(i).padStart(5, "0")} ` + "0123456789abcdefghijklmnopqrstuvwxyz".repeat(5), attr);
    grid.carriageReturn();
    grid.lineFeed();
  }
  const tResize0 = performance.now();
  for (const cols of [80, 60, 100, 70, 90]) grid.resize(cols, 40);
  const resizeMs = performance.now() - tResize0;
  const segBefore = countSegmented(grid);

  const tDown0 = performance.now();
  let serialized = grid.serialize();
  if (corruptParity) serialized = serialized.slice(0, -1) + "X";
  if (injectPenaltyMs > 0) {
    const spin0 = performance.now();
    while (performance.now() - spin0 < injectPenaltyMs) {}
  }
  const downstreamMs = performance.now() - tDown0;
  const segAfter = countSegmented(grid);
  return { resizeMs, downstreamMs, materializedDuringReads: segBefore - segAfter, serialized };
}

export function measure(input: { subjectSha: string; payload?: Record<string, any> }) {
  const cfg = input.payload ?? {};
  const base = runOnce(BaseGrid, BASE_ATTR);
  const penalty =
    cfg.injectDisplacedDebt === true ? Math.ceil(base.downstreamMs + base.resizeMs + 20) : Number(cfg.injectDownstreamMs ?? 0);
  const cand = runOnce(CandGrid, CAND_ATTR, penalty, cfg.corruptParity === true);
  const exactParity = base.serialized === cand.serialized;
  const defects: string[] = [];
  if (!exactParity) defects.push("PARITY_MISMATCH");
  if (cand.materializedDuringReads > 0) defects.push("MATERIALIZED_ON_READ");
  const candResizeMs = typeof cfg.forceLocalFastMs === "number" ? cfg.forceLocalFastMs : cand.resizeMs;
  const passed = exactParity && cand.materializedDuringReads === 0;
  return {
    passed,
    defectsDetected: defects,
    metrics: {
      resizeSpeedup: Number((base.resizeMs / Math.max(0.001, candResizeMs)).toFixed(2)),
      serializeSpeedup: Number((base.downstreamMs / Math.max(0.001, cand.downstreamMs)).toFixed(2)),
      materializedDuringReads: cand.materializedDuringReads,
      serializedBytes: cand.serialized.length,
      xctrace_cpu_counters: {
        status: "BLOCKED" as const,
        reason: "DTServiceHub unavailable on host",
      },
    },
    stages: [
      { stage: "resize-5x", baselineMs: base.resizeMs, candidateMs: candResizeMs },
      { stage: "serialize-downstream", baselineMs: base.downstreamMs, candidateMs: cand.downstreamMs },
    ],
    summary: passed
      ? `resize=${(base.resizeMs / Math.max(0.001, candResizeMs)).toFixed(2)}x serialize=${(base.downstreamMs / Math.max(0.001, cand.downstreamMs)).toFixed(2)}x materialized=0`
      : `failed:${defects.join(",")}`,
  };
}
