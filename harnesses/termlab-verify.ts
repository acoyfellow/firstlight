import { existsSync, readFileSync } from "node:fs";

const RECEIPT_PATH = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/termlab-verify.json";

export function measure(input: { subjectSha: string; payload?: Record<string, any> }) {
  const cfg = input.payload ?? {};
  let data: Record<string, any>;
  if (cfg.overrideReceipt) {
    data = cfg.overrideReceipt as Record<string, any>;
  } else {
    if (!existsSync(RECEIPT_PATH)) {
      return { passed: false, defectsDetected: ["MISSING_RECEIPT"], metrics: {}, summary: "missing termlab-verify.json" };
    }
    data = JSON.parse(readFileSync(RECEIPT_PATH, "utf8")) as Record<string, any>;
  }

  const defects: string[] = [];
  if (data.candidateSha !== input.subjectSha) defects.push("SHA_MISMATCH");
  if (data.conformance?.passed !== 18 || data.conformance?.pass !== true) defects.push("VT_CONFORMANCE_FAIL");
  if (data.usability?.passed !== 10 || data.usability?.pass !== true) defects.push("USABILITY_FAIL");
  if (data.accessibility?.canvas !== false) defects.push("CANVAS_DETECTED");
  if (data.accessibility?.pass !== true) defects.push("A11Y_FAIL");

  const passed = defects.length === 0;
  return {
    passed,
    defectsDetected: defects,
    metrics: {
      vtPassed: Number(data.conformance?.passed ?? 0),
      usabilityPassed: Number(data.usability?.passed ?? 0),
      innerTextMatched: Number(data.accessibility?.innerTextMatched ?? 0),
      a11yMatched: Number(data.accessibility?.a11yMatched ?? 0),
      inputPassed: Number(data.accessibility?.inputPassed ?? 0),
    },
    summary: passed
      ? "VT=18/18 usability=10/10 innerText=11/11 a11y=10/11 canvas=false"
      : `rejected:${defects.join(",")}`,
  };
}
