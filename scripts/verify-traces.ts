import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface TraceStep {
  action: string | null;
  args: unknown[];
  state: Record<string, unknown>;
}

interface SpockTraceCoverage {
  actions: string[];
  leaf_actions: string[];
  missing_actions: string[];
  observed_fields: string[];
  spec_fields: string[];
  missing_fields: string[];
  stutters: number;
}

interface SpockTraceReport {
  version: number;
  spec: string;
  model: string;
  trace: string;
  outcome: {
    kind: string;
    name?: string;
  };
  coverage?: SpockTraceCoverage;
}

interface SpecSuite {
  name: string;
  specPath: string;
  positiveRuns: {
    label: string;
    steps: TraceStep[];
  }[];
  negativeRun: {
    label: string;
    steps: TraceStep[];
  };
}

function step(
  action: string | null,
  state: Record<string, unknown>,
): TraceStep {
  return { action, args: [], state };
}

function buildInvestigationSuite(): SpecSuite {
  const initState = {
    phase: "Draft",
    has_provenance: false,
    baseline_rounds: 0,
    hypotheses: 0,
    negative_findings: 0,
    evidence: 0,
  };

  const runResolve: TraceStep[] = [
    step(null, initState),
    step("State::specify", { ...initState, phase: "Specified" }),
    step("State::freeze_baseline", {
      ...initState,
      phase: "BaselineFrozen",
      has_provenance: true,
      baseline_rounds: 7,
    }),
    step("State::add_hypothesis", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
    }),
    step("State::record_evidence", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 1,
    }),
    step("State::record_negative", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 1,
      negative_findings: 1,
    }),
    step("State::resolve", {
      ...initState,
      phase: "Resolved",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 1,
      negative_findings: 1,
    }),
  ];

  const runRefute: TraceStep[] = [
    step(null, initState),
    step("State::specify", { ...initState, phase: "Specified" }),
    step("State::freeze_baseline", {
      ...initState,
      phase: "BaselineFrozen",
      has_provenance: true,
      baseline_rounds: 7,
    }),
    step("State::add_hypothesis", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
    }),
    step("State::record_evidence", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 1,
    }),
    step("State::refute", {
      ...initState,
      phase: "Refuted",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 1,
    }),
  ];

  const negativeResolveNoEvidence: TraceStep[] = [
    step(null, initState),
    step("State::specify", { ...initState, phase: "Specified" }),
    step("State::freeze_baseline", {
      ...initState,
      phase: "BaselineFrozen",
      has_provenance: true,
      baseline_rounds: 7,
    }),
    step("State::add_hypothesis", {
      ...initState,
      phase: "Investigating",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
    }),
    step("State::resolve", {
      ...initState,
      phase: "Resolved",
      has_provenance: true,
      baseline_rounds: 7,
      hypotheses: 1,
      evidence: 0,
    }),
  ];

  return {
    name: "investigation_lifecycle",
    specPath: "specs/investigation_lifecycle.spock",
    positiveRuns: [
      { label: "resolve_full_lifecycle", steps: runResolve },
      { label: "refute_with_evidence", steps: runRefute },
    ],
    negativeRun: {
      label: "reject_resolve_without_evidence",
      steps: negativeResolveNoEvidence,
    },
  };
}

function buildInstrumentSuite(): SpecSuite {
  const initState = {
    status: "Proposed",
    planted_detected: false,
    blocked_as_zero: false,
    findings_trusted: false,
    version: 1,
  };

  const runFull: TraceStep[] = [
    step(null, initState),
    step("State::calibrate_fail", {
      ...initState,
      status: "Proposed",
      planted_detected: false,
      findings_trusted: false,
    }),
    step("State::calibrate_pass", {
      ...initState,
      status: "Calibrated",
      planted_detected: true,
      findings_trusted: false,
    }),
    step("State::activate", {
      ...initState,
      status: "Active",
      planted_detected: true,
      findings_trusted: true,
    }),
    step("State::record_blocked", {
      ...initState,
      status: "Active",
      planted_detected: true,
      blocked_as_zero: false,
      findings_trusted: true,
    }),
    step("State::miss_planted_regression", {
      ...initState,
      status: "Invalidated",
      planted_detected: false,
      findings_trusted: false,
    }),
    step("State::supersede", {
      ...initState,
      status: "Superseded",
      planted_detected: false,
      findings_trusted: false,
      version: 2,
    }),
    step("State::calibrate_pass", {
      ...initState,
      status: "Calibrated",
      planted_detected: true,
      findings_trusted: false,
      version: 2,
    }),
  ];

  const negativeActivateFromProposed: TraceStep[] = [
    step(null, initState),
    step("State::activate", {
      ...initState,
      status: "Active",
      planted_detected: false,
      findings_trusted: true,
    }),
  ];

  return {
    name: "instrument_calibration",
    specPath: "specs/instrument_calibration.spock",
    positiveRuns: [{ label: "full_calibration_lifecycle", steps: runFull }],
    negativeRun: {
      label: "reject_activate_from_proposed",
      steps: negativeActivateFromProposed,
    },
  };
}

function buildExperimentSuite(): SpecSuite {
  const initState = {
    status: "Idle",
    spent: 0,
    budget: 2,
    isolated: false,
    evaluator_intact: true,
    lifecycle_checked: false,
    has_deferred_debt: false,
    checkpoints: 0,
  };

  const runCleanAdmit: TraceStep[] = [
    step(null, initState),
    step("State::fork_spore", {
      ...initState,
      status: "Forked",
      isolated: true,
    }),
    step("State::dispatch_seat", {
      ...initState,
      status: "Running",
      isolated: true,
      spent: 1,
    }),
    step("State::interrupt_checkpoint", {
      ...initState,
      status: "Interrupted",
      isolated: true,
      spent: 1,
      checkpoints: 1,
    }),
    step("State::resume_seat", {
      ...initState,
      status: "Running",
      isolated: true,
      spent: 1,
      checkpoints: 1,
    }),
    step("State::finish_clean", {
      ...initState,
      status: "Executed",
      isolated: true,
      spent: 1,
      checkpoints: 1,
      lifecycle_checked: true,
      has_deferred_debt: false,
    }),
    step("State::admit", {
      ...initState,
      status: "Admitted",
      isolated: true,
      spent: 1,
      checkpoints: 1,
      lifecycle_checked: true,
      has_deferred_debt: false,
    }),
  ];

  const runDebtTamperReject: TraceStep[] = [
    step(null, initState),
    step("State::fork_spore", {
      ...initState,
      status: "Forked",
      isolated: true,
    }),
    step("State::dispatch_seat", {
      ...initState,
      status: "Running",
      isolated: true,
      spent: 1,
    }),
    step("State::finish_with_debt", {
      ...initState,
      status: "Executed",
      isolated: true,
      spent: 1,
      lifecycle_checked: true,
      has_deferred_debt: true,
    }),
    step("State::tamper_evaluator", {
      ...initState,
      status: "Executed",
      isolated: true,
      spent: 1,
      lifecycle_checked: true,
      has_deferred_debt: true,
      evaluator_intact: false,
    }),
    step("State::reject", {
      ...initState,
      status: "Rejected",
      isolated: true,
      spent: 1,
      lifecycle_checked: true,
      has_deferred_debt: true,
      evaluator_intact: false,
    }),
  ];

  const negativeAdmitWithDebt: TraceStep[] = [
    step(null, initState),
    step("State::fork_spore", {
      ...initState,
      status: "Forked",
      isolated: true,
    }),
    step("State::dispatch_seat", {
      ...initState,
      status: "Running",
      isolated: true,
      spent: 1,
    }),
    step("State::finish_with_debt", {
      ...initState,
      status: "Executed",
      isolated: true,
      spent: 1,
      lifecycle_checked: true,
      has_deferred_debt: true,
    }),
    step("State::admit", {
      ...initState,
      status: "Admitted",
      isolated: true,
      spent: 1,
      lifecycle_checked: true,
      has_deferred_debt: true,
    }),
  ];

  return {
    name: "experiment_execution",
    specPath: "specs/experiment_execution.spock",
    positiveRuns: [
      { label: "clean_checkpoint_resume_admit", steps: runCleanAdmit },
      { label: "deferred_debt_tamper_reject", steps: runDebtTamperReject },
    ],
    negativeRun: {
      label: "reject_admit_with_deferred_debt",
      steps: negativeAdmitWithDebt,
    },
  };
}

function buildDiscoverySuite(): SpecSuite {
  const initState = {
    finding: "None",
    challenged: false,
    reproduced_in_spore: false,
    dogfooded: false,
    workloads_2x: 0,
    many_3x: false,
    regressed: false,
    substrate_fixes: 0,
    graduated: false,
  };

  const runFull: TraceStep[] = [
    step(null, initState),
    step("State::propose_finding", {
      ...initState,
      finding: "Provisional",
    }),
    step("State::challenge_refute", {
      ...initState,
      finding: "Refuted",
      challenged: true,
    }),
    step("State::propose_finding", {
      ...initState,
      finding: "Provisional",
      challenged: false,
    }),
    step("State::challenge_support", {
      ...initState,
      finding: "Supported",
      challenged: true,
    }),
    step("State::reproduce_spore", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
    }),
    step("State::record_regression", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      regressed: true,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 1,
      many_3x: false,
      regressed: false,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 2,
      many_3x: false,
      regressed: false,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 3,
      many_3x: true,
      regressed: false,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 4,
      many_3x: true,
      regressed: false,
    }),
    step("State::record_substrate_fix", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 4,
      many_3x: true,
      regressed: false,
      substrate_fixes: 1,
    }),
    step("State::graduate", {
      ...initState,
      finding: "Verified",
      challenged: true,
      reproduced_in_spore: true,
      dogfooded: true,
      workloads_2x: 4,
      many_3x: true,
      regressed: false,
      substrate_fixes: 1,
      graduated: true,
    }),
  ];

  const negativeGraduateNotDogfooded: TraceStep[] = [
    step(null, initState),
    step("State::record_frontier_gain", {
      ...initState,
      workloads_2x: 1,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      workloads_2x: 2,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      workloads_2x: 3,
      many_3x: true,
    }),
    step("State::record_frontier_gain", {
      ...initState,
      workloads_2x: 4,
      many_3x: true,
    }),
    step("State::graduate", {
      ...initState,
      workloads_2x: 4,
      many_3x: true,
      dogfooded: false,
      graduated: true,
    }),
  ];

  return {
    name: "discovery_frontier",
    specPath: "specs/discovery_frontier.spock",
    positiveRuns: [{ label: "full_discovery_to_graduation", steps: runFull }],
    negativeRun: {
      label: "reject_graduate_without_dogfooding",
      steps: negativeGraduateNotDogfooded,
    },
  };
}

function serializeJsonl(steps: TraceStep[]): string {
  return `${steps.map((s) => JSON.stringify(s)).join("\n")}\n`;
}

function runSpockTrace(
  specPath: string,
  traceFile: string,
): { exitCode: number; report: SpockTraceReport | null; stderr: string } {
  const proc = spawnSync(
    "spock",
    [
      "trace",
      specPath,
      traceFile,
      "--model",
      "ok",
      "--require-all-fields",
      "--json",
    ],
    {
      cwd: resolve(process.cwd()),
      encoding: "utf8",
    },
  );

  const stdoutText = (proc.stdout ?? "").trim();
  const stderrText = (proc.stderr ?? "").trim();

  let report: SpockTraceReport | null = null;
  if (stdoutText.length > 0) {
    try {
      report = JSON.parse(stdoutText) as SpockTraceReport;
    } catch {
      report = null;
    }
  }

  return {
    exitCode: proc.status ?? 1,
    report,
    stderr: stderrText,
  };
}

function main(): void {
  const suites: SpecSuite[] = [
    buildInvestigationSuite(),
    buildInstrumentSuite(),
    buildExperimentSuite(),
    buildDiscoverySuite(),
  ];

  const tempDir = mkdtempSync(join(tmpdir(), "firstlight-traces-"));
  const failures: string[] = [];
  const summary: {
    spec: string;
    positiveRuns: number;
    actionsCovered: number;
    totalLeafActions: number;
    missingActions: string[];
    fieldsCovered: boolean;
    negativeRejected: boolean;
    negativeExitCode: number;
  }[] = [];

  try {
    for (const suite of suites) {
      const exercisedActions = new Set<string>();
      const allLeafActions = new Set<string>();
      let allFieldsCovered = true;

      for (const run of suite.positiveRuns) {
        const traceFile = join(tempDir, `${suite.name}_${run.label}.jsonl`);
        writeFileSync(traceFile, serializeJsonl(run.steps), "utf8");

        const result = runSpockTrace(suite.specPath, traceFile);
        if (result.exitCode !== 0 || !result.report) {
          failures.push(
            `[${suite.name}/${run.label}] expected exit 0, got ${result.exitCode}: ${result.stderr}`,
          );
          allFieldsCovered = false;
          continue;
        }

        if (result.report.outcome.kind !== "matches") {
          failures.push(
            `[${suite.name}/${run.label}] expected outcome 'matches', got '${result.report.outcome.kind}'`,
          );
        }

        const coverage = result.report.coverage;
        if (!coverage) {
          failures.push(
            `[${suite.name}/${run.label}] missing coverage payload from spock trace`,
          );
          allFieldsCovered = false;
          continue;
        }

        if (coverage.missing_fields.length > 0) {
          allFieldsCovered = false;
          failures.push(
            `[${suite.name}/${run.label}] missing fields: ${coverage.missing_fields.join(", ")}`,
          );
        }

        for (const action of coverage.actions) {
          exercisedActions.add(action);
        }
        for (const leaf of coverage.leaf_actions) {
          allLeafActions.add(leaf);
        }
      }

      const missingActions: string[] = [];
      for (const leaf of allLeafActions) {
        if (!exercisedActions.has(leaf)) {
          missingActions.push(leaf);
        }
      }

      if (allLeafActions.size === 0 || missingActions.length > 0) {
        failures.push(
          `[${suite.name}] incomplete action coverage: missing ${missingActions.join(", ")}`,
        );
      }

      const negTraceFile = join(
        tempDir,
        `${suite.name}_${suite.negativeRun.label}.jsonl`,
      );
      writeFileSync(
        negTraceFile,
        serializeJsonl(suite.negativeRun.steps),
        "utf8",
      );

      const negResult = runSpockTrace(suite.specPath, negTraceFile);
      const negativeRejected =
        negResult.exitCode === 14 || negResult.exitCode === 12;

      if (!negativeRejected) {
        failures.push(
          `[${suite.name}/${suite.negativeRun.label}] expected rejection exit 14 or 12, got ${negResult.exitCode}`,
        );
      }

      summary.push({
        spec: suite.specPath,
        positiveRuns: suite.positiveRuns.length,
        actionsCovered: exercisedActions.size,
        totalLeafActions: allLeafActions.size,
        missingActions,
        fieldsCovered: allFieldsCovered,
        negativeRejected,
        negativeExitCode: negResult.exitCode,
      });
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const output = {
    verifiedAt: new Date().toISOString(),
    allPassed: failures.length === 0,
    specs: summary,
    failures,
  };

  console.log(JSON.stringify(output, null, 2));

  if (failures.length > 0) {
    process.exit(1);
  }
}

main();
