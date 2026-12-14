import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InstrumentAlreadyRegistered extends Domain.Rejection(
  "InstrumentAlreadyRegistered",
) {}

export class ObservableNotDefined extends Domain.Rejection(
  "ObservableNotDefined",
  {
    reason: Schema.String,
  },
) {}

export class InstrumentNotRegistered extends Domain.Rejection(
  "InstrumentNotRegistered",
) {}

export class InvalidInstrumentStatus extends Domain.Rejection(
  "InvalidInstrumentStatus",
  {
    expected: Schema.String,
    actual: Schema.String,
  },
) {}

export class CalibrationFailed extends Domain.Rejection("CalibrationFailed", {
  reason: Schema.String,
}) {}

export class UncalibratedInstrumentCannotActivate extends Domain.Rejection(
  "UncalibratedInstrumentCannotActivate",
  {
    actualStatus: Schema.String,
  },
) {}

export class BlockedReportedAsZeroRejected extends Domain.Rejection(
  "BlockedReportedAsZeroRejected",
  {
    reason: Schema.String,
  },
) {}

export class InvalidDependentFindingsCount extends Domain.Rejection(
  "InvalidDependentFindingsCount",
  {
    count: Schema.Int,
  },
) {}

export class InvalidReplacementVersion extends Domain.Rejection(
  "InvalidReplacementVersion",
  {
    currentVersion: Schema.Int,
    replacementVersion: Schema.Int,
  },
) {}
