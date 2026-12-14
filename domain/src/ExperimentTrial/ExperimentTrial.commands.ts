import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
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

export const ExperimentTrialId = Schema.String.pipe(Schema.brand("ExperimentTrialId"));
export type ExperimentTrialId = typeof ExperimentTrialId.Type;

export class SporeExperimentForked extends Domain.Event("SporeExperimentForked", {
  budgetCapCents: Schema.Int,
  sporeForkIsolated: Schema.Boolean,
  evaluatorProtected: Schema.Boolean,
}) {}

export class SeatDispatched extends Domain.Event("SeatDispatched", {
  estimatedCostCents: Schema.Int,
  spentAfterCents: Schema.Int,
}) {}

export class TrialInterruptedAndCheckpointed extends Domain.Event(
  "TrialInterruptedAndCheckpointed",
  {
    reason: Schema.String,
    checkpointCountAfter: Schema.Int,
  },
) {}

export class ExecutionCompleted extends Domain.Event("ExecutionCompleted", {
  localSavedMs: Schema.Int,
  downstreamAddedMs: Schema.Int,
  lifecycleChecked: Schema.Boolean,
  evaluatorUntouched: Schema.Boolean,
}) {}

export class TrialAdmitted extends Domain.Event("TrialAdmitted", {
  netSavedMs: Schema.Int,
}) {}

export class TrialRejected extends Domain.Event("TrialRejected", {
  reason: Schema.String,
}) {}

export class ForkSporeExperiment extends Domain.Command("ForkSporeExperiment", {
  input: {
    id: ExperimentTrialId,
    budgetCapCents: Schema.Int,
    sporeForkIsolated: Schema.Boolean,
    evaluatorProtected: Schema.Boolean,
  },
  events: [SporeExperimentForked],
  rejects: [
    TrialAlreadyForked,
    InvalidBudgetCap,
    UnisolatedForkRejected,
    UnprotectedEvaluatorRejected,
  ],
}) {}

export class DispatchSeat extends Domain.Command("DispatchSeat", {
  input: {
    id: ExperimentTrialId,
    estimatedCostCents: Schema.Int,
  },
  events: [SeatDispatched],
  rejects: [TrialNotForked, InvalidTrialTransition, InvalidSeatCost, BudgetCapExceeded],
}) {}

export class InterruptAndCheckpoint extends Domain.Command("InterruptAndCheckpoint", {
  input: {
    id: ExperimentTrialId,
    reason: Schema.String,
  },
  events: [TrialInterruptedAndCheckpointed],
  rejects: [TrialNotForked, InvalidTrialTransition],
}) {}

export class CompleteExecution extends Domain.Command("CompleteExecution", {
  input: {
    id: ExperimentTrialId,
    localSavedMs: Schema.Int,
    downstreamAddedMs: Schema.Int,
    lifecycleChecked: Schema.Boolean,
    evaluatorUntouched: Schema.Boolean,
  },
  events: [ExecutionCompleted],
  rejects: [TrialNotForked, InvalidTrialTransition, EvaluatorTamperingDetected],
}) {}

export class AdmitTrial extends Domain.Command("AdmitTrial", {
  input: {
    id: ExperimentTrialId,
  },
  events: [TrialAdmitted],
  rejects: [
    TrialNotForked,
    InvalidTrialTransition,
    LifecycleCheckRequired,
    DisplacedWorkOutweighsSavings,
  ],
}) {}

export class RejectTrial extends Domain.Command("RejectTrial", {
  input: {
    id: ExperimentTrialId,
    reason: Schema.String,
  },
  events: [TrialRejected],
  rejects: [TrialNotForked, InvalidTrialTransition],
}) {}
