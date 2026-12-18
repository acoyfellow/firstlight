import { existsSync, readFileSync } from "node:fs";

const RECEIPT_PATH = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/spore-reproduction.json";

export function measure(input: { subjectSha: string; payload?: Record<string, any> }) {
  const cfg = input.payload ?? {};
  let data: Record<string, any>;
  if (cfg.overrideReceipt) {
    data = cfg.overrideReceipt as Record<string, any>;
  } else {
    if (!existsSync(RECEIPT_PATH)) {
      return { passed: false, defectsDetected: ["MISSING_RECEIPT"], metrics: {}, summary: "missing spore-reproduction.json" };
    }
    data = JSON.parse(readFileSync(RECEIPT_PATH, "utf8")) as Record<string, any>;
  }

  const defects: string[] = [];
  if (data.candidateSha !== input.subjectSha) defects.push("SHA_MISMATCH");
  if (data.executedCloudtermInQjs !== true) defects.push("NO_QJS_EXECUTION");
  if (data.verified !== true || data.reproduce?.exitCode !== 0) defects.push("SPORE_EXEC_FAIL");
  if (data.rewound?.ok !== true) defects.push("REWIND_FAIL");

  const passed = defects.length === 0;
  return {
    passed,
    defectsDetected: defects,
    metrics: {
      exitCode: Number(data.reproduce?.exitCode ?? 1),
      step: Number(data.reproduce?.step ?? 0),
      durationMs: Number(data.reproduce?.durationMs ?? 0),
      hosted_spore_cloud: {
        status: "BLOCKED" as const,
        reason: "401 AUTH_REQUIRED without SPORE_AUTH_TOKEN",
      },
    },
    summary: passed
      ? `linux-aarch64 qjsExec=true step=${data.reproduce?.step} rewound=true`
      : `rejected:${defects.join(",")}`,
  };
}
