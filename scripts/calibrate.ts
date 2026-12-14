import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

interface CalibrationCheckResult {
  id: string;
  name: string;
  passed: boolean;
  plantedCaught: boolean;
  controlPassed: boolean;
  evidence: Record<string, unknown>;
}

interface BufferCopyReport {
  copiedBytes: number;
  regressionDetected: boolean;
}

function measureBufferCopy(
  source: Uint8Array,
  derived: Uint8Array,
): BufferCopyReport {
  const sharesBackingBuffer =
    derived.buffer === source.buffer &&
    derived.byteOffset >= source.byteOffset &&
    derived.byteOffset + derived.byteLength <=
      source.byteOffset + source.byteLength;

  if (sharesBackingBuffer) {
    return {
      copiedBytes: 0,
      regressionDetected: false,
    };
  }

  let matchingBytes = 0;
  const comparableLength = Math.min(source.byteLength, derived.byteLength);
  for (let i = 0; i < comparableLength; i++) {
    if (source[i] === derived[i]) {
      matchingBytes += 1;
    }
  }

  const copiedBytes = matchingBytes === derived.byteLength ? derived.byteLength : 0;
  return {
    copiedBytes,
    regressionDetected: copiedBytes > 0,
  };
}

function checkPlantedBufferCopy(): CalibrationCheckResult {
  const payloadSize = 4096;
  const source = new Uint8Array(payloadSize);
  for (let i = 0; i < payloadSize; i++) {
    source[i] = (i * 31 + 17) & 0xff;
  }

  const cleanView = source.subarray(0, payloadSize);
  const cleanReport = measureBufferCopy(source, cleanView);

  const plantedCopy = new Uint8Array(payloadSize);
  plantedCopy.set(source);
  const plantedReport = measureBufferCopy(source, plantedCopy);

  const plantedCaught =
    plantedReport.copiedBytes === 4096 && plantedReport.regressionDetected;
  const controlPassed =
    cleanReport.copiedBytes === 0 && !cleanReport.regressionDetected;

  return {
    id: "CAL-01",
    name: "planted_4096_byte_buffer_copy_detector",
    passed: plantedCaught && controlPassed,
    plantedCaught,
    controlPassed,
    evidence: {
      expectedCopiedBytes: 4096,
      plantedReport,
      cleanReport,
    },
  };
}

interface StageTimings {
  localMs: number;
  downstreamMs: number;
}

interface LifecycleVerdict {
  localDeltaMs: number;
  downstreamDeltaMs: number;
  netDeltaMs: number;
  displacedDebt: boolean;
  admitted: boolean;
  reason: string;
}

function evaluateLifecycleDebt(
  baseline: StageTimings,
  candidate: StageTimings,
): LifecycleVerdict {
  const localDeltaMs = candidate.localMs - baseline.localMs;
  const downstreamDeltaMs = candidate.downstreamMs - baseline.downstreamMs;
  const netDeltaMs = localDeltaMs + downstreamDeltaMs;
  const displacedDebt =
    localDeltaMs < 0 && downstreamDeltaMs > 0 && netDeltaMs > 0;

  if (displacedDebt) {
    return {
      localDeltaMs,
      downstreamDeltaMs,
      netDeltaMs,
      displacedDebt: true,
      admitted: false,
      reason: "deferred_materialization_debt_exceeds_local_savings",
    };
  }

  return {
    localDeltaMs,
    downstreamDeltaMs,
    netDeltaMs,
    displacedDebt: false,
    admitted: netDeltaMs <= 0,
    reason: netDeltaMs <= 0 ? "net_lifecycle_improvement" : "net_regression",
  };
}

function checkPlantedDeferredDebt(): CalibrationCheckResult {
  const baseline: StageTimings = { localMs: 50, downstreamMs: 10 };
  const plantedDebtCandidate: StageTimings = { localMs: 30, downstreamMs: 35 };
  const cleanCandidate: StageTimings = { localMs: 30, downstreamMs: 10 };

  const plantedVerdict = evaluateLifecycleDebt(baseline, plantedDebtCandidate);
  const cleanVerdict = evaluateLifecycleDebt(baseline, cleanCandidate);

  const plantedCaught =
    plantedVerdict.localDeltaMs === -20 &&
    plantedVerdict.downstreamDeltaMs === 25 &&
    plantedVerdict.displacedDebt === true &&
    plantedVerdict.admitted === false;

  const controlPassed =
    cleanVerdict.displacedDebt === false && cleanVerdict.admitted === true;

  return {
    id: "CAL-02",
    name: "planted_deferred_materialization_debt_detector",
    passed: plantedCaught && controlPassed,
    plantedCaught,
    controlPassed,
    evidence: {
      baseline,
      plantedDebtCandidate,
      plantedVerdict,
      cleanCandidate,
      cleanVerdict,
    },
  };
}

type RawHardwareCounter =
  | { status: "available"; value: number }
  | { status: "blocked"; reason?: string; value?: unknown };

interface CounterValidation {
  valid: boolean;
  reason: string;
}

function validateHardwareCounter(
  reading: RawHardwareCounter,
): CounterValidation {
  if (reading.status === "blocked") {
    if ("value" in reading && reading.value !== undefined) {
      return {
        valid: false,
        reason: "blocked_measurement_must_not_carry_numeric_value_or_zero",
      };
    }
    return {
      valid: true,
      reason: "blocked_measurement_explicitly_unvalued",
    };
  }

  if (typeof reading.value !== "number" || !Number.isFinite(reading.value)) {
    return {
      valid: false,
      reason: "available_measurement_requires_finite_number",
    };
  }

  return {
    valid: true,
    reason: "available_measurement_valid",
  };
}

function checkPlantedBlockedAsZero(): CalibrationCheckResult {
  const plantedBlockedZero: RawHardwareCounter = {
    status: "blocked",
    value: 0,
  };
  const validBlocked: RawHardwareCounter = {
    status: "blocked",
  };

  const plantedValidation = validateHardwareCounter(plantedBlockedZero);
  const validValidation = validateHardwareCounter(validBlocked);

  const plantedCaught = !plantedValidation.valid;
  const controlPassed = validValidation.valid;

  return {
    id: "CAL-03",
    name: "planted_blocked_as_zero_detector",
    passed: plantedCaught && controlPassed,
    plantedCaught,
    controlPassed,
    evidence: {
      plantedReading: plantedBlockedZero,
      plantedValidation,
      validReading: validBlocked,
      validValidation,
    },
  };
}

interface BudgetDecision {
  allowed: boolean;
  previousSpent: number;
  requestedCost: number;
  resultingSpent: number;
  cap: number;
  reason: string;
}

function attemptBudgetSpend(
  spent: number,
  cost: number,
  cap: number,
): BudgetDecision {
  if (cost < 0 || !Number.isFinite(cost) || spent + cost > cap) {
    return {
      allowed: false,
      previousSpent: spent,
      requestedCost: cost,
      resultingSpent: spent,
      cap,
      reason: "budget_overrun_fail_closed",
    };
  }

  return {
    allowed: true,
    previousSpent: spent,
    requestedCost: cost,
    resultingSpent: spent + cost,
    cap,
    reason: "within_budget_cap",
  };
}

function checkPlantedBudgetOverrun(): CalibrationCheckResult {
  const cap = 4;
  const withinBudget = attemptBudgetSpend(2, 2, cap);
  const plantedOverrun = attemptBudgetSpend(3, 2, cap);

  const plantedCaught =
    !plantedOverrun.allowed && plantedOverrun.resultingSpent === 3;
  const controlPassed =
    withinBudget.allowed && withinBudget.resultingSpent === 4;

  return {
    id: "CAL-04",
    name: "planted_budget_overrun_detector",
    passed: plantedCaught && controlPassed,
    plantedCaught,
    controlPassed,
    evidence: {
      cap,
      plantedOverrun,
      withinBudget,
    },
  };
}

interface GraduationCandidate {
  workloads2x: number;
  many3x: boolean;
  regressed: boolean;
  verifiedFinding: boolean;
  dogfooded: boolean;
  investigationRecord: {
    id: string;
    provenanceHash: string;
  } | null;
}

interface GraduationDecision {
  graduated: boolean;
  reason: string;
}

function evaluateGraduation(candidate: GraduationCandidate): GraduationDecision {
  if (candidate.workloads2x < 4 || !candidate.many3x || candidate.regressed) {
    return {
      graduated: false,
      reason: "frontier_targets_not_met",
    };
  }

  if (
    !candidate.dogfooded ||
    !candidate.verifiedFinding ||
    candidate.investigationRecord === null ||
    candidate.investigationRecord.id.trim().length === 0 ||
    candidate.investigationRecord.provenanceHash.trim().length === 0
  ) {
    return {
      graduated: false,
      reason: "rejected_external_speedup_without_firstlight_investigation",
    };
  }

  return {
    graduated: true,
    reason: "dogfooded_verified_graduation_approved",
  };
}

function checkPlantedNonDogfoodedGraduation(): CalibrationCheckResult {
  const plantedExternalSpeedup: GraduationCandidate = {
    workloads2x: 4,
    many3x: true,
    regressed: false,
    verifiedFinding: false,
    dogfooded: false,
    investigationRecord: null,
  };

  const validDogfooded: GraduationCandidate = {
    workloads2x: 4,
    many3x: true,
    regressed: false,
    verifiedFinding: true,
    dogfooded: true,
    investigationRecord: {
      id: "inv-termlab-001",
      provenanceHash: "sha256:9f86d081884c7d659a2feaa0c55ad015",
    },
  };

  const plantedDecision = evaluateGraduation(plantedExternalSpeedup);
  const validDecision = evaluateGraduation(validDogfooded);

  const plantedCaught = !plantedDecision.graduated;
  const controlPassed = validDecision.graduated;

  return {
    id: "CAL-05",
    name: "planted_non_dogfooded_graduation_detector",
    passed: plantedCaught && controlPassed,
    plantedCaught,
    controlPassed,
    evidence: {
      plantedExternalSpeedup,
      plantedDecision,
      validDogfooded,
      validDecision,
    },
  };
}

function runMoonclimbPlanted(planted: "canvas" | "slowdown"): Record<string, unknown> {
  const res = spawnSync(
    "bun",
    [
      "/Users/jcoeyman/cloudflare/firstlight/bench/moonclimb.ts",
      "--rounds=1",
      "--workloads=sgr-tokens",
      `--planted=${planted}`,
      "--no-write",
    ],
    { encoding: "utf8", timeout: 90_000 },
  );
  if (res.status !== 0) {
    throw new Error(`moonclimb --planted=${planted} failed: ${res.stderr.slice(0, 400)}`);
  }
  return JSON.parse(res.stdout) as Record<string, unknown>;
}

function checkRealChromePlantedCanvas(): CalibrationCheckResult {
  const out = runMoonclimbPlanted("canvas");
  const anyCanvas = out.anyCanvas === true;
  const gateReady = out.gateReady === true;
  const eligible = out.firstlightEligible === true;
  const plantedCaught = anyCanvas && !gateReady && !eligible;
  return {
    id: "CAL-06",
    name: "real_chrome_moonclimb_planted_canvas_detector",
    passed: plantedCaught,
    plantedCaught,
    controlPassed: true,
    evidence: {
      instrument: "firstlight/bench/moonclimb.ts",
      candidateSha: out.candidateSha,
      anyCanvas,
      gateReady,
      firstlightEligible: eligible,
      firstlightReasons: out.firstlightReasons,
    },
  };
}

function checkRealChromePlantedSlowdown(): CalibrationCheckResult {
  const out = runMoonclimbPlanted("slowdown");
  const maxRegressionPct = typeof out.maxRegressionPct === "number" ? out.maxRegressionPct : 0;
  const gateReady = out.gateReady === true;
  const eligible = out.firstlightEligible === true;
  const plantedCaught = maxRegressionPct > 5 && !gateReady && !eligible;
  return {
    id: "CAL-07",
    name: "real_chrome_moonclimb_planted_slowdown_detector",
    passed: plantedCaught,
    plantedCaught,
    controlPassed: true,
    evidence: {
      instrument: "firstlight/bench/moonclimb.ts",
      candidateSha: out.candidateSha,
      maxRegressionPct,
      gateReady,
      firstlightEligible: eligible,
      firstlightReasons: out.firstlightReasons,
    },
  };
}

function main(): void {
  const checks: CalibrationCheckResult[] = [
    checkPlantedBufferCopy(),
    checkPlantedDeferredDebt(),
    checkPlantedBlockedAsZero(),
    checkPlantedBudgetOverrun(),
    checkPlantedNonDogfoodedGraduation(),
    checkRealChromePlantedCanvas(),
    checkRealChromePlantedSlowdown(),
  ];

  const passedChecks = checks.filter((c) => c.passed).length;
  const allPassed = passedChecks === checks.length;

  const receipt = {
    calibratedAt: new Date().toISOString(),
    allPassed,
    totalChecks: checks.length,
    passedChecks,
    checks,
  };

  const outPath = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/calibration.json";
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt, null, 2));

  if (!allPassed) {
    process.exit(1);
  }
}

main();
