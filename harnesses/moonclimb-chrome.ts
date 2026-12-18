import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const SCRIPT_PATH = "/Users/jcoeyman/cloudflare/firstlight/bench/moonclimb.ts";
const SUMMARY_PATH = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/moonclimb-summary.json";

export function measure(input: { subjectSha: string; payload?: Record<string, any> }) {
  const cfg = input.payload ?? {};
  let data: Record<string, any>;
  if (cfg.planted === "canvas" || cfg.planted === "slowdown") {
    const res = spawnSync(
      "bun",
      [SCRIPT_PATH, "--rounds=1", "--workloads=sgr-tokens", `--planted=${cfg.planted}`, "--no-write"],
      { encoding: "utf8", timeout: 90_000 },
    );
    if (res.status !== 0) {
      return {
        passed: false,
        defectsDetected: ["HARNESS_CRASH"],
        metrics: {},
        summary: `moonclimb --planted=${cfg.planted} exited ${res.status}`,
      };
    }
    data = JSON.parse(res.stdout) as Record<string, any>;
  } else {
    if (!existsSync(SUMMARY_PATH)) {
      return { passed: false, defectsDetected: ["MISSING_RECEIPT"], metrics: {}, summary: "missing moonclimb-summary.json" };
    }
    data = JSON.parse(readFileSync(SUMMARY_PATH, "utf8")) as Record<string, any>;
  }

  const defects: string[] = [];
  if (data.anyCanvas === true) defects.push("CANVAS_DETECTED");
  if (data.allTextInDom === false) defects.push("TEXT_MISSING_FROM_DOM");
  if (typeof data.maxRegressionPct === "number" && data.maxRegressionPct > 5) defects.push("REGRESSION_EXCEEDS_5PCT");
  if (data.candidateSha !== input.subjectSha) defects.push("SHA_MISMATCH");

  const passed =
    defects.length === 0 &&
    data.gateReady === true &&
    Number(data.rounds) >= 7 &&
    Number(data.workloadsAt2x) >= 4 &&
    data.manyAt3x === true;

  return {
    passed,
    defectsDetected: defects,
    metrics: {
      rounds: Number(data.rounds ?? 0),
      workloadsAt2x: Number(data.workloadsAt2x ?? 0),
      manyAt3x: data.manyAt3x === true ? 1 : 0,
      maxRegressionPct: Number(data.maxRegressionPct ?? 999),
      anyCanvas: data.anyCanvas === true ? 1 : 0,
    },
    summary: passed
      ? `rounds=${data.rounds} 2x=${data.workloadsAt2x} many3x=true maxReg=${data.maxRegressionPct}%`
      : `rejected:${defects.join(",") || "gateReady=false"}`,
  };
}
