import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import {
  BaselineFrozen,
  FreezeBaseline,
  HypothesisRecorded,
  InvestigationId,
  InvestigationOpened,
  InvestigationResolved,
  NegativeResultRecorded,
  OpenInvestigation,
  RecordHypothesis,
  RecordNegativeResult,
  ResolveInvestigation,
} from "./Investigation.commands.ts";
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

export const InvestigationStatus = Schema.Literals([
  "Specified",
  "BaselineFrozen",
  "Investigating",
  "Resolved",
  "Refuted",
]);

export const InvestigationState = Schema.Union([
  Schema.TaggedStruct("Empty", {}),
  Schema.TaggedStruct("Active", {
    status: InvestigationStatus,
    subjectRev: Schema.String,
    budgetLimitCents: Schema.Int,
    baselineSamples: Schema.Int,
    hypothesisCount: Schema.Int,
    rejectedHypotheses: Schema.Int,
    evidenceCount: Schema.Int,
    negativeKnowledgePreserved: Schema.Boolean,
    conclusionAccepted: Schema.Boolean,
  }),
]);

export class Investigation extends Domain.Aggregate("Investigation", {
  id: InvestigationId,
  state: InvestigationState,
  initial: { _tag: "Empty" },
  invariants: {
    NoConclusionWithoutEvidence: (s) =>
      s._tag !== "Active" ||
      !s.conclusionAccepted ||
      (s.evidenceCount > 0 && s.hypothesisCount > 0),
    PositiveBudgetWhenActive: (s) =>
      s._tag !== "Active" || s.budgetLimitCents > 0,
    NonEmptySubjectWhenActive: (s) =>
      s._tag !== "Active" || s.subjectRev !== "",
    BaselineRequiredBeforeInvestigating: (s) =>
      s._tag !== "Active" ||
      s.status === "Specified" ||
      s.baselineSamples >= 7,
    NonNegativeCounters: (s) =>
      s._tag !== "Active" ||
      (s.baselineSamples >= 0 &&
        s.hypothesisCount >= 0 &&
        s.rejectedHypotheses >= 0 &&
        s.evidenceCount >= 0),
    ConclusionMatchesTerminalStatus: (s) =>
      s._tag !== "Active" ||
      s.conclusionAccepted === (s.status === "Resolved" || s.status === "Refuted"),
    NegativeKnowledgePreservedWhenActive: (s) =>
      s._tag !== "Active" || s.negativeKnowledgePreserved,
  },
  transitions: {
    ActiveNeverReturnsToEmpty: ({ before, after }) =>
      before._tag !== "Active" || after._tag === "Active",
    NegativeKnowledgeNeverLost: ({ before, after }) =>
      before._tag !== "Active" ||
      !before.negativeKnowledgePreserved ||
      (after._tag === "Active" && after.negativeKnowledgePreserved),
    EvidenceCountNeverShrinks: ({ before, after }) =>
      before._tag !== "Active" ||
      (after._tag === "Active" && after.evidenceCount >= before.evidenceCount),
    RejectedHypothesesNeverShrink: ({ before, after }) =>
      before._tag !== "Active" ||
      (after._tag === "Active" &&
        after.rejectedHypotheses >= before.rejectedHypotheses),
    HypothesisCountNeverShrinks: ({ before, after }) =>
      before._tag !== "Active" ||
      (after._tag === "Active" &&
        after.hypothesisCount >= before.hypothesisCount),
    TerminalStatusNeverReopens: ({ before, after }) =>
      before._tag !== "Active" ||
      (before.status !== "Resolved" && before.status !== "Refuted") ||
      (after._tag === "Active" && after.status === before.status),
  },
  commands: [
    OpenInvestigation,
    FreezeBaseline,
    RecordHypothesis,
    RecordNegativeResult,
    ResolveInvestigation,
  ],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenInvestigation: (s, cmd) => {
      if (s._tag !== "Empty") {
        return new InvestigationAlreadyOpened({
          reason: "Investigation is already active",
        });
      }
      if (cmd.subjectRev === "") {
        return new InvalidInvestigationSpec({
          reason: "subjectRev must be non-empty",
        });
      }
      if (cmd.budgetLimitCents <= 0) {
        return new InvalidInvestigationSpec({
          reason: "budgetLimitCents must be positive",
        });
      }
      if (!cmd.falsificationCriteriaPresent) {
        return new InvalidInvestigationSpec({
          reason: "falsification criteria must be present",
        });
      }
      return [
        new InvestigationOpened({
          subjectRev: cmd.subjectRev,
          budgetLimitCents: cmd.budgetLimitCents,
        }),
      ];
    },
    FreezeBaseline: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvestigationNotOpened({
          reason: "Investigation has not been opened",
        });
      }
      if (s.status !== "Specified") {
        return new InvalidLifecycleTransition({
          fromStatus: s.status,
          attemptedAction: "FreezeBaseline",
        });
      }
      if (cmd.baselineSamples < 7) {
        return new InsufficientBaselineSamples({
          samples: cmd.baselineSamples,
          required: 7,
        });
      }
      if (!cmd.provenanceRecorded) {
        return new MissingProvenance({
          reason: "Baseline provenance must be recorded",
        });
      }
      return [new BaselineFrozen({ baselineSamples: cmd.baselineSamples })];
    },
    RecordHypothesis: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvestigationNotOpened({
          reason: "Investigation has not been opened",
        });
      }
      if (s.status !== "BaselineFrozen" && s.status !== "Investigating") {
        return new InvalidLifecycleTransition({
          fromStatus: s.status,
          attemptedAction: "RecordHypothesis",
        });
      }
      if (!cmd.falsifiable) {
        return new UnfalsifiableHypothesis({
          reason: "Hypothesis must be falsifiable",
        });
      }
      return [
        new HypothesisRecorded({
          hypothesisNumber: s.hypothesisCount + 1,
        }),
      ];
    },
    RecordNegativeResult: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvestigationNotOpened({
          reason: "Investigation has not been opened",
        });
      }
      if (s.status !== "Investigating") {
        return new InvalidLifecycleTransition({
          fromStatus: s.status,
          attemptedAction: "RecordNegativeResult",
        });
      }
      if (cmd.evidenceCountDelta <= 0) {
        return new MissingEvidence({
          reason: "evidenceCountDelta must be positive",
        });
      }
      return [
        new NegativeResultRecorded({
          evidenceCountDelta: cmd.evidenceCountDelta,
        }),
      ];
    },
    ResolveInvestigation: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvestigationNotOpened({
          reason: "Investigation has not been opened",
        });
      }
      if (s.status !== "Investigating") {
        return new InvalidLifecycleTransition({
          fromStatus: s.status,
          attemptedAction: "ResolveInvestigation",
        });
      }
      if (s.evidenceCount <= 0) {
        return new MissingEvidence({
          reason: "Cannot resolve investigation without evidence",
        });
      }
      if (s.hypothesisCount <= 0) {
        return new MissingEvidence({
          reason: "Cannot resolve investigation without a hypothesis",
        });
      }
      return [new InvestigationResolved({ outcome: cmd.outcome })];
    },
  },
  evolve: {
    InvestigationOpened: (_s, e) => ({
      _tag: "Active" as const,
      status: "Specified" as const,
      subjectRev: e.subjectRev,
      budgetLimitCents: e.budgetLimitCents,
      baselineSamples: 0,
      hypothesisCount: 0,
      rejectedHypotheses: 0,
      evidenceCount: 0,
      negativeKnowledgePreserved: true,
      conclusionAccepted: false,
    }),
    BaselineFrozen: (s, e) =>
      s._tag === "Active"
        ? {
            ...s,
            status: "BaselineFrozen" as const,
            baselineSamples: e.baselineSamples,
          }
        : s,
    HypothesisRecorded: (s, _e) =>
      s._tag === "Active"
        ? {
            ...s,
            status: "Investigating" as const,
            hypothesisCount: s.hypothesisCount + 1,
          }
        : s,
    NegativeResultRecorded: (s, e) =>
      s._tag === "Active"
        ? {
            ...s,
            rejectedHypotheses: s.rejectedHypotheses + 1,
            evidenceCount: s.evidenceCount + e.evidenceCountDelta,
            negativeKnowledgePreserved: true,
          }
        : s,
    InvestigationResolved: (s, e) =>
      s._tag === "Active"
        ? {
            ...s,
            status: e.outcome,
            conclusionAccepted: true,
          }
        : s,
  },
}) {}

export const InvestigationModel = Domain.Model("InvestigationModel", {
  aggregates: [Investigation],
});
