import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import {
  InsufficientBaselineSamples,
  InvalidInvestigationSpec,
  InvalidLifecycleTransition,
  InvestigationAlreadyOpened,
  InvestigationNotOpened,
  MissingEvidence,
  MissingProvenance,
  UnfalsifiableHypothesis,
} from "./Investigation.rejections.ts";

export const InvestigationId = Schema.String.pipe(Schema.brand("InvestigationId"));
export type InvestigationId = typeof InvestigationId.Type;

export const ResolutionOutcome = Schema.Literals(["Resolved", "Refuted"]);
export type ResolutionOutcome = typeof ResolutionOutcome.Type;

export class InvestigationOpened extends Domain.Event("InvestigationOpened", {
  subjectRev: Schema.String,
  budgetLimitCents: Schema.Int,
}) {}

export class BaselineFrozen extends Domain.Event("BaselineFrozen", {
  baselineSamples: Schema.Int,
}) {}

export class HypothesisRecorded extends Domain.Event("HypothesisRecorded", {
  hypothesisNumber: Schema.Int,
}) {}

export class NegativeResultRecorded extends Domain.Event("NegativeResultRecorded", {
  evidenceCountDelta: Schema.Int,
}) {}

export class InvestigationResolved extends Domain.Event("InvestigationResolved", {
  outcome: ResolutionOutcome,
}) {}

export class OpenInvestigation extends Domain.Command("OpenInvestigation", {
  input: {
    id: InvestigationId,
    subjectRev: Schema.String,
    budgetLimitCents: Schema.Int,
    falsificationCriteriaPresent: Schema.Boolean,
  },
  events: [InvestigationOpened],
  rejects: [InvestigationAlreadyOpened, InvalidInvestigationSpec],
}) {}

export class FreezeBaseline extends Domain.Command("FreezeBaseline", {
  input: {
    id: InvestigationId,
    baselineSamples: Schema.Int,
    provenanceRecorded: Schema.Boolean,
  },
  events: [BaselineFrozen],
  rejects: [
    InvestigationNotOpened,
    InvalidLifecycleTransition,
    InsufficientBaselineSamples,
    MissingProvenance,
  ],
}) {}

export class RecordHypothesis extends Domain.Command("RecordHypothesis", {
  input: {
    id: InvestigationId,
    falsifiable: Schema.Boolean,
  },
  events: [HypothesisRecorded],
  rejects: [
    InvestigationNotOpened,
    InvalidLifecycleTransition,
    UnfalsifiableHypothesis,
  ],
}) {}

export class RecordNegativeResult extends Domain.Command("RecordNegativeResult", {
  input: {
    id: InvestigationId,
    evidenceCountDelta: Schema.Int,
  },
  events: [NegativeResultRecorded],
  rejects: [
    InvestigationNotOpened,
    InvalidLifecycleTransition,
    MissingEvidence,
  ],
}) {}

export class ResolveInvestigation extends Domain.Command("ResolveInvestigation", {
  input: {
    id: InvestigationId,
    outcome: ResolutionOutcome,
  },
  events: [InvestigationResolved],
  rejects: [
    InvestigationNotOpened,
    InvalidLifecycleTransition,
    MissingEvidence,
  ],
}) {}
