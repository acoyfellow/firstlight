import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InvestigationAlreadyOpened extends Domain.Rejection(
  "InvestigationAlreadyOpened",
  { reason: Schema.String },
) {}

export class InvestigationNotOpened extends Domain.Rejection(
  "InvestigationNotOpened",
  { reason: Schema.String },
) {}

export class InvalidInvestigationSpec extends Domain.Rejection(
  "InvalidInvestigationSpec",
  { reason: Schema.String },
) {}

export class InvalidLifecycleTransition extends Domain.Rejection(
  "InvalidLifecycleTransition",
  { fromStatus: Schema.String, attemptedAction: Schema.String },
) {}

export class InsufficientBaselineSamples extends Domain.Rejection(
  "InsufficientBaselineSamples",
  { samples: Schema.Int, required: Schema.Int },
) {}

export class MissingProvenance extends Domain.Rejection(
  "MissingProvenance",
  { reason: Schema.String },
) {}

export class UnfalsifiableHypothesis extends Domain.Rejection(
  "UnfalsifiableHypothesis",
  { reason: Schema.String },
) {}

export class MissingEvidence extends Domain.Rejection(
  "MissingEvidence",
  { reason: Schema.String },
) {}
