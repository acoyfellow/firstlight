import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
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
} from "./ExperimentTrial.commands.ts";
import {
  BudgetCapExceeded,
  DisplacedWorkOutweighsSavings,
  EvaluatorTamperingDetected,
  InvalidBudgetCap,
  InvalidSeatCost,
  InvalidTrialTransition,
  LifecycleCheckRequired,
  TrialAlreadyForked,
  TrialNotForked,
  UnisolatedForkRejected,
  UnprotectedEvaluatorRejected,
} from "./ExperimentTrial.rejections.ts";

export const ExperimentTrialStatus = Schema.Literals([
  "Forked",
  "Running",
  "Interrupted",
  "Executed",
  "Admitted",
  "Rejected",
]);

export const ExperimentTrialState = Schema.Union([
  Schema.TaggedStruct("Empty", {}),
  Schema.TaggedStruct("Tracked", {
    status: ExperimentTrialStatus,
    budgetCapCents: Schema.Int,
    spentCents: Schema.Int,
    sporeForkIsolated: Schema.Boolean,
    evaluatorProtected: Schema.Boolean,
    localSavedMs: Schema.Int,
    downstreamAddedMs: Schema.Int,
    lifecycleChecked: Schema.Boolean,
    checkpointCount: Schema.Int,
    admittedWithDisplacedDebt: Schema.Boolean,
  }),
]);

export type ExperimentTrialState = typeof ExperimentTrialState.Type;

export class ExperimentTrial extends Domain.Aggregate("ExperimentTrial", {
  id: ExperimentTrialId,
  state: ExperimentTrialState,
  initial: { _tag: "Empty" },
  invariants: {
    SpentNeverExceedsBudgetCap: (s) =>
      s._tag === "Empty" ||
      (s.budgetCapCents > 0 && s.spentCents >= 0 && s.spentCents <= s.budgetCapCents),
    AlwaysSporeIsolated: (s) => s._tag === "Empty" || s.sporeForkIsolated,
    EvaluatorAlwaysProtected: (s) => s._tag === "Empty" || s.evaluatorProtected,
    NeverAdmittedWithDisplacedDebt: (s) =>
      s._tag === "Empty" ||
      (!s.admittedWithDisplacedDebt &&
        (s.status !== "Admitted" || s.localSavedMs > s.downstreamAddedMs)),
    AdmittedRequiresLifecycleCheck: (s) =>
      s._tag === "Empty" || s.status !== "Admitted" || s.lifecycleChecked,
    CheckpointCountNonNegative: (s) => s._tag === "Empty" || s.checkpointCount >= 0,
  },
  transitions: {
    SpentNeverShrinks: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Tracked" && after.spentCents >= before.spentCents),
    CheckpointCountNeverShrinks: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Tracked" && after.checkpointCount >= before.checkpointCount),
    BudgetCapImmutable: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Tracked" && after.budgetCapCents === before.budgetCapCents),
  },
  commands: [
    ForkSporeExperiment,
    DispatchSeat,
    InterruptAndCheckpoint,
    CompleteExecution,
    AdmitTrial,
    RejectTrial,
  ],
  keyOf: (cmd) => cmd.id,
  decide: {
    ForkSporeExperiment: (s, cmd) => {
      if (s._tag !== "Empty") {
        return new TrialAlreadyForked({ reason: "trial has already been forked" });
      }
      if (cmd.budgetCapCents <= 0) {
        return new InvalidBudgetCap({ budgetCapCents: cmd.budgetCapCents });
      }
      if (!cmd.sporeForkIsolated) {
        return new UnisolatedForkRejected({
          reason: "experiment must run inside an isolated spore fork",
        });
      }
      if (!cmd.evaluatorProtected) {
        return new UnprotectedEvaluatorRejected({
          reason: "evaluator must be protected before forking an experiment",
        });
      }
      return [
        new SporeExperimentForked({
          budgetCapCents: cmd.budgetCapCents,
          sporeForkIsolated: cmd.sporeForkIsolated,
          evaluatorProtected: cmd.evaluatorProtected,
        }),
      ];
    },
    DispatchSeat: (s, cmd) => {
      if (s._tag === "Empty") {
        return new TrialNotForked({ reason: "cannot dispatch seat before forking trial" });
      }
      if (s.status !== "Forked" && s.status !== "Interrupted") {
        return new InvalidTrialTransition({
          currentStatus: s.status,
          attemptedCommand: "DispatchSeat",
        });
      }
      if (cmd.estimatedCostCents <= 0) {
        return new InvalidSeatCost({ estimatedCostCents: cmd.estimatedCostCents });
      }
      if (s.spentCents + cmd.estimatedCostCents > s.budgetCapCents) {
        return new BudgetCapExceeded({
          spentCents: s.spentCents,
          estimatedCostCents: cmd.estimatedCostCents,
          budgetCapCents: s.budgetCapCents,
        });
      }
      return [
        new SeatDispatched({
          estimatedCostCents: cmd.estimatedCostCents,
          spentAfterCents: s.spentCents + cmd.estimatedCostCents,
        }),
      ];
    },
    InterruptAndCheckpoint: (s, cmd) => {
      if (s._tag === "Empty") {
        return new TrialNotForked({ reason: "cannot interrupt trial before forking" });
      }
      if (s.status !== "Running") {
        return new InvalidTrialTransition({
          currentStatus: s.status,
          attemptedCommand: "InterruptAndCheckpoint",
        });
      }
      return [
        new TrialInterruptedAndCheckpointed({
          reason: cmd.reason,
          checkpointCountAfter: s.checkpointCount + 1,
        }),
      ];
    },
    CompleteExecution: (s, cmd) => {
      if (s._tag === "Empty") {
        return new TrialNotForked({ reason: "cannot complete execution before forking" });
      }
      if (s.status !== "Running") {
        return new InvalidTrialTransition({
          currentStatus: s.status,
          attemptedCommand: "CompleteExecution",
        });
      }
      if (!cmd.evaluatorUntouched) {
        return new EvaluatorTamperingDetected({
          reason: "evaluator was modified or compromised during execution",
        });
      }
      return [
        new ExecutionCompleted({
          localSavedMs: cmd.localSavedMs,
          downstreamAddedMs: cmd.downstreamAddedMs,
          lifecycleChecked: cmd.lifecycleChecked,
          evaluatorUntouched: cmd.evaluatorUntouched,
        }),
      ];
    },
    AdmitTrial: (s) => {
      if (s._tag === "Empty") {
        return new TrialNotForked({ reason: "cannot admit trial before forking" });
      }
      if (s.status !== "Executed") {
        return new InvalidTrialTransition({
          currentStatus: s.status,
          attemptedCommand: "AdmitTrial",
        });
      }
      if (!s.lifecycleChecked) {
        return new LifecycleCheckRequired({
          reason: "full lifecycle check is required before admitting trial",
        });
      }
      if (s.localSavedMs <= s.downstreamAddedMs) {
        return new DisplacedWorkOutweighsSavings({
          localSavedMs: s.localSavedMs,
          downstreamAddedMs: s.downstreamAddedMs,
        });
      }
      return [
        new TrialAdmitted({
          netSavedMs: s.localSavedMs - s.downstreamAddedMs,
        }),
      ];
    },
    RejectTrial: (s, cmd) => {
      if (s._tag === "Empty") {
        return new TrialNotForked({ reason: "cannot reject trial before forking" });
      }
      if (s.status !== "Executed" && s.status !== "Running") {
        return new InvalidTrialTransition({
          currentStatus: s.status,
          attemptedCommand: "RejectTrial",
        });
      }
      return [
        new TrialRejected({
          reason: cmd.reason,
        }),
      ];
    },
  },
  evolve: {
    SporeExperimentForked: (_s, e) => ({
      _tag: "Tracked" as const,
      status: "Forked" as const,
      budgetCapCents: e.budgetCapCents,
      spentCents: 0,
      sporeForkIsolated: e.sporeForkIsolated,
      evaluatorProtected: e.evaluatorProtected,
      localSavedMs: 0,
      downstreamAddedMs: 0,
      lifecycleChecked: false,
      checkpointCount: 0,
      admittedWithDisplacedDebt: false,
    }),
    SeatDispatched: (s, e) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            status: "Running" as const,
            spentCents: s.spentCents + e.estimatedCostCents,
          },
    TrialInterruptedAndCheckpointed: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            status: "Interrupted" as const,
            checkpointCount: s.checkpointCount + 1,
          },
    ExecutionCompleted: (s, e) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            status: "Executed" as const,
            localSavedMs: e.localSavedMs,
            downstreamAddedMs: e.downstreamAddedMs,
            lifecycleChecked: e.lifecycleChecked,
            admittedWithDisplacedDebt: false,
          },
    TrialAdmitted: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            status: "Admitted" as const,
            admittedWithDisplacedDebt: false,
          },
    TrialRejected: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            status: "Rejected" as const,
            admittedWithDisplacedDebt: false,
          },
  },
}) {}

export const ExperimentTrialModel = Domain.Model("ExperimentTrialModel", {
  aggregates: [ExperimentTrial],
});
