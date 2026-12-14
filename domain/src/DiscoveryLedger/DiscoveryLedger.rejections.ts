import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class LedgerAlreadyInitialized extends Domain.Rejection("LedgerAlreadyInitialized", {
  reason: Schema.String,
}) {}

export class InvalidFindingState extends Domain.Rejection("InvalidFindingState", {
  expected: Schema.String,
  actual: Schema.String,
}) {}

export class MissingReceipts extends Domain.Rejection("MissingReceipts", {
  receiptCount: Schema.Int,
}) {}

export class DirtySporeEnvironment extends Domain.Rejection("DirtySporeEnvironment", {
  reason: Schema.String,
}) {}

export class RegressionThresholdExceeded extends Domain.Rejection("RegressionThresholdExceeded", {
  maxRegressionPct: Schema.Int,
}) {}

export class InvalidFrontierMetrics extends Domain.Rejection("InvalidFrontierMetrics", {
  reason: Schema.String,
}) {}

export class MissingReproAttachment extends Domain.Rejection("MissingReproAttachment", {
  reason: Schema.String,
}) {}

export class AlreadyGraduated extends Domain.Rejection("AlreadyGraduated", {
  reason: Schema.String,
}) {}

export class NotDogfoodedByFirstlight extends Domain.Rejection("NotDogfoodedByFirstlight", {
  reason: Schema.String,
}) {}

export class InsufficientIndependentRepro extends Domain.Rejection("InsufficientIndependentRepro", {
  independentReproCount: Schema.Int,
}) {}

export class MoonclimbThresholdsUnmet extends Domain.Rejection("MoonclimbThresholdsUnmet", {
  reason: Schema.String,
}) {}
