import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class TrialAlreadyForked extends Domain.Rejection("TrialAlreadyForked", {
  reason: Schema.String,
}) {}

export class TrialNotForked extends Domain.Rejection("TrialNotForked", {
  reason: Schema.String,
}) {}

export class InvalidBudgetCap extends Domain.Rejection("InvalidBudgetCap", {
  budgetCapCents: Schema.Int,
}) {}

export class UnisolatedForkRejected extends Domain.Rejection("UnisolatedForkRejected", {
  reason: Schema.String,
}) {}

export class UnprotectedEvaluatorRejected extends Domain.Rejection("UnprotectedEvaluatorRejected", {
  reason: Schema.String,
}) {}

export class InvalidTrialTransition extends Domain.Rejection("InvalidTrialTransition", {
  currentStatus: Schema.String,
  attemptedCommand: Schema.String,
}) {}

export class InvalidSeatCost extends Domain.Rejection("InvalidSeatCost", {
  estimatedCostCents: Schema.Int,
}) {}

export class BudgetCapExceeded extends Domain.Rejection("BudgetCapExceeded", {
  spentCents: Schema.Int,
  estimatedCostCents: Schema.Int,
  budgetCapCents: Schema.Int,
}) {}

export class EvaluatorTamperingDetected extends Domain.Rejection("EvaluatorTamperingDetected", {
  reason: Schema.String,
}) {}

export class LifecycleCheckRequired extends Domain.Rejection("LifecycleCheckRequired", {
  reason: Schema.String,
}) {}

export class DisplacedWorkOutweighsSavings extends Domain.Rejection("DisplacedWorkOutweighsSavings", {
  localSavedMs: Schema.Int,
  downstreamAddedMs: Schema.Int,
}) {}
