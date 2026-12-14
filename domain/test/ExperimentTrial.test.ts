import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ExperimentTrial,
  ExperimentTrialModel,
} from "../src/ExperimentTrial/ExperimentTrial.aggregate.ts";
import {
  AdmitTrial,
  CompleteExecution,
  DispatchSeat,
  ExecutionCompleted,
  ExperimentTrialId,
  ForkSporeExperiment,
  InterruptAndCheckpoint,
  RejectTrial,
  SeatDispatched,
  SporeExperimentForked,
  TrialAdmitted,
  TrialInterruptedAndCheckpointed,
  TrialRejected,
} from "../src/ExperimentTrial/ExperimentTrial.commands.ts";
import {
  BudgetCapExceeded,
  DisplacedWorkOutweighsSavings,
  EvaluatorTamperingDetected,
  LifecycleCheckRequired,
  UnisolatedForkRejected,
  UnprotectedEvaluatorRejected,
} from "../src/ExperimentTrial/ExperimentTrial.rejections.ts";

const NodeFsLayer = Layer.mergeAll(
  Path.layer,
  FileSystem.layerNoop({
    exists: (p) => Effect.sync(() => fs.existsSync(p)),
    readFileString: (p) => Effect.sync(() => fs.readFileSync(p, "utf8")),
    realPath: (p) => Effect.sync(() => fs.realpathSync(p)),
  }),
);

const story = Story.make(ExperimentTrialModel, {});
const makeId = (raw: string): ExperimentTrialId =>
  Schema.decodeUnknownSync(ExperimentTrialId)(raw);

describe("ExperimentTrial", () => {
  it("proves all invariants and transitions with Z3", async () => {
    const requiredRules = [
      "SpentNeverExceedsBudgetCap",
      "AlwaysSporeIsolated",
      "EvaluatorAlwaysProtected",
      "NeverAdmittedWithDisplacedDebt",
      "AdmittedRequiresLifecycleCheck",
      "CheckpointCountNonNegative",
      "SpentNeverShrinks",
      "CheckpointCountNeverShrinks",
      "BudgetCapImmutable",
    ];

    const report = await Effect.runPromise(
      Verify.aggregate(ExperimentTrial, {
        source: new URL(
          "../src/ExperimentTrial/ExperimentTrial.aggregate.ts",
          import.meta.url,
        ),
        require: { proved: requiredRules },
      }).pipe(Effect.provide(NodeFsLayer)),
    );

    expect(report.undone).toEqual([]);
    expect(report.rules.length).toBe(requiredRules.length);
    for (const rule of report.rules) {
      expect(rule.standing).toBe("proved");
    }
  }, 60_000);

  it("handles fork, dispatch, interrupt, recover, execute, and rejects displaced debt", async () => {
    const id = makeId("trial-displaced-1");
    const ref = ExperimentTrial.ref(id);

    await Effect.runPromise(
      story(
        Story.when(
          new ForkSporeExperiment({
            id,
            budgetCapCents: 500,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
        ),
        Story.then(
          ref,
          new SporeExperimentForked({
            budgetCapCents: 500,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
        ),
        Story.when(new DispatchSeat({ id, estimatedCostCents: 200 })),
        Story.then(ref, new SeatDispatched({ estimatedCostCents: 200, spentAfterCents: 200 })),
        Story.when(new InterruptAndCheckpoint({ id, reason: "spot preemption" })),
        Story.then(
          ref,
          new TrialInterruptedAndCheckpointed({
            reason: "spot preemption",
            checkpointCountAfter: 1,
          }),
        ),
        Story.when(new DispatchSeat({ id, estimatedCostCents: 150 })),
        Story.then(ref, new SeatDispatched({ estimatedCostCents: 150, spentAfterCents: 350 })),
        Story.when(
          new CompleteExecution({
            id,
            localSavedMs: 40,
            downstreamAddedMs: 75,
            lifecycleChecked: true,
            evaluatorUntouched: true,
          }),
        ),
        Story.then(
          ref,
          new ExecutionCompleted({
            localSavedMs: 40,
            downstreamAddedMs: 75,
            lifecycleChecked: true,
            evaluatorUntouched: true,
          }),
        ),
        Story.when(new AdmitTrial({ id })),
        Story.rejected(
          new DisplacedWorkOutweighsSavings({
            localSavedMs: 40,
            downstreamAddedMs: 75,
          }),
        ),
        Story.when(new RejectTrial({ id, reason: "displaced downstream work exceeded savings" })),
        Story.then(
          ref,
          new TrialRejected({ reason: "displaced downstream work exceeded savings" }),
        ),
        Story.state(ref, {
          _tag: "Tracked",
          status: "Rejected",
          budgetCapCents: 500,
          spentCents: 350,
          sporeForkIsolated: true,
          evaluatorProtected: true,
          localSavedMs: 40,
          downstreamAddedMs: 75,
          lifecycleChecked: true,
          checkpointCount: 1,
          admittedWithDisplacedDebt: false,
        }),
      ),
    );
  });

  it("admits a clean lifecycle win", async () => {
    const id = makeId("trial-clean-win-1");
    const ref = ExperimentTrial.ref(id);

    await Effect.runPromise(
      story(
        Story.when(
          new ForkSporeExperiment({
            id,
            budgetCapCents: 400,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
        ),
        Story.then(
          ref,
          new SporeExperimentForked({
            budgetCapCents: 400,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
        ),
        Story.when(new DispatchSeat({ id, estimatedCostCents: 120 })),
        Story.then(ref, new SeatDispatched({ estimatedCostCents: 120, spentAfterCents: 120 })),
        Story.when(
          new CompleteExecution({
            id,
            localSavedMs: 90,
            downstreamAddedMs: 15,
            lifecycleChecked: true,
            evaluatorUntouched: true,
          }),
        ),
        Story.then(
          ref,
          new ExecutionCompleted({
            localSavedMs: 90,
            downstreamAddedMs: 15,
            lifecycleChecked: true,
            evaluatorUntouched: true,
          }),
        ),
        Story.when(new AdmitTrial({ id })),
        Story.then(ref, new TrialAdmitted({ netSavedMs: 75 })),
        Story.state(ref, {
          _tag: "Tracked",
          status: "Admitted",
          budgetCapCents: 400,
          spentCents: 120,
          sporeForkIsolated: true,
          evaluatorProtected: true,
          localSavedMs: 90,
          downstreamAddedMs: 15,
          lifecycleChecked: true,
          checkpointCount: 0,
          admittedWithDisplacedDebt: false,
        }),
      ),
    );
  });

  it("rejects budget overruns while preserving spent budget", async () => {
    const id = makeId("trial-budget-1");
    const ref = ExperimentTrial.ref(id);

    await Effect.runPromise(
      story(
        Story.given(
          ref,
          new SporeExperimentForked({
            budgetCapCents: 300,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
          new SeatDispatched({ estimatedCostCents: 220, spentAfterCents: 220 }),
          new TrialInterruptedAndCheckpointed({
            reason: "rate limit",
            checkpointCountAfter: 1,
          }),
        ),
        Story.when(new DispatchSeat({ id, estimatedCostCents: 100 })),
        Story.rejected(
          new BudgetCapExceeded({
            spentCents: 220,
            estimatedCostCents: 100,
            budgetCapCents: 300,
          }),
        ),
        Story.state(ref, {
          _tag: "Tracked",
          status: "Interrupted",
          budgetCapCents: 300,
          spentCents: 220,
          sporeForkIsolated: true,
          evaluatorProtected: true,
          localSavedMs: 0,
          downstreamAddedMs: 0,
          lifecycleChecked: false,
          checkpointCount: 1,
          admittedWithDisplacedDebt: false,
        }),
      ),
    );
  });

  it("rejects evaluator tampering and unchecked lifecycle admission", async () => {
    const id = makeId("trial-tamper-1");
    const ref = ExperimentTrial.ref(id);

    await Effect.runPromise(
      story(
        Story.given(
          ref,
          new SporeExperimentForked({
            budgetCapCents: 250,
            sporeForkIsolated: true,
            evaluatorProtected: true,
          }),
          new SeatDispatched({ estimatedCostCents: 80, spentAfterCents: 80 }),
        ),
        Story.when(
          new CompleteExecution({
            id,
            localSavedMs: 100,
            downstreamAddedMs: 0,
            lifecycleChecked: true,
            evaluatorUntouched: false,
          }),
        ),
        Story.rejected(
          new EvaluatorTamperingDetected({
            reason: "evaluator was modified or compromised during execution",
          }),
        ),
        Story.when(
          new CompleteExecution({
            id,
            localSavedMs: 100,
            downstreamAddedMs: 10,
            lifecycleChecked: false,
            evaluatorUntouched: true,
          }),
        ),
        Story.then(
          ref,
          new ExecutionCompleted({
            localSavedMs: 100,
            downstreamAddedMs: 10,
            lifecycleChecked: false,
            evaluatorUntouched: true,
          }),
        ),
        Story.when(new AdmitTrial({ id })),
        Story.rejected(
          new LifecycleCheckRequired({
            reason: "full lifecycle check is required before admitting trial",
          }),
        ),
      ),
    );
  });

  it("rejects unisolated forks and unprotected evaluators", async () => {
    const id = makeId("trial-fork-guard-1");

    await Effect.runPromise(
      story(
        Story.when(
          new ForkSporeExperiment({
            id,
            budgetCapCents: 200,
            sporeForkIsolated: false,
            evaluatorProtected: true,
          }),
        ),
        Story.rejected(
          new UnisolatedForkRejected({
            reason: "experiment must run inside an isolated spore fork",
          }),
        ),
        Story.when(
          new ForkSporeExperiment({
            id,
            budgetCapCents: 200,
            sporeForkIsolated: true,
            evaluatorProtected: false,
          }),
        ),
        Story.rejected(
          new UnprotectedEvaluatorRejected({
            reason: "evaluator must be protected before forking an experiment",
          }),
        ),
      ),
    );
  });
});
