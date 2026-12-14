import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  Investigation,
  InvestigationModel,
} from "../src/Investigation/Investigation.aggregate.ts";
import {
  BaselineFrozen,
  FreezeBaseline,
  HypothesisRecorded,
  InvestigationOpened,
  InvestigationResolved,
  NegativeResultRecorded,
  OpenInvestigation,
  RecordHypothesis,
  RecordNegativeResult,
  ResolveInvestigation,
} from "../src/Investigation/Investigation.commands.ts";
import {
  InsufficientBaselineSamples,
  InvalidInvestigationSpec,
  InvalidLifecycleTransition,
  InvestigationAlreadyOpened,
  MissingEvidence,
  MissingProvenance,
  UnfalsifiableHypothesis,
} from "../src/Investigation/Investigation.rejections.ts";

const NodeFsLayer = Layer.mergeAll(
  Path.layer,
  FileSystem.layerNoop({
    exists: (p) => Effect.sync(() => fs.existsSync(p)),
    readFileString: (p) => Effect.sync(() => fs.readFileSync(p, "utf8")),
    realPath: (p) => Effect.sync(() => fs.realpathSync(p)),
  }),
);

const story = Story.make(InvestigationModel, {});

const requiredProvedRules = [
  "NoConclusionWithoutEvidence",
  "PositiveBudgetWhenActive",
  "NonEmptySubjectWhenActive",
  "BaselineRequiredBeforeInvestigating",
  "NonNegativeCounters",
  "ConclusionMatchesTerminalStatus",
  "NegativeKnowledgePreservedWhenActive",
  "ActiveNeverReturnsToEmpty",
  "NegativeKnowledgeNeverLost",
  "EvidenceCountNeverShrinks",
  "RejectedHypothesesNeverShrink",
  "HypothesisCountNeverShrinks",
  "TerminalStatusNeverReopens",
];

describe("Investigation aggregate", () => {
  it("proves all invariants and transitions with Z3", async () => {
    const report = await Effect.runPromise(
      Verify.aggregate(Investigation, {
        source: new URL(
          "../src/Investigation/Investigation.aggregate.ts",
          import.meta.url,
        ),
        require: { proved: requiredProvedRules },
      }).pipe(Effect.provide(NodeFsLayer)),
    );

    expect(report.undone).toEqual([]);
    expect(report.rules.length).toBe(requiredProvedRules.length);
    for (const rule of report.rules) {
      expect(rule.standing).toBe("proved");
    }
  }, 60_000);

  it("completes the full happy path lifecycle and preserves negative knowledge", async () => {
    const inv = Investigation.ref("inv-happy-1");

    await Effect.runPromise(
      story(
        Story.when(
          new OpenInvestigation({
            id: inv.id,
            subjectRev: "git:abc1234",
            budgetLimitCents: 5000,
            falsificationCriteriaPresent: true,
          }),
        ),
        Story.then(
          inv,
          new InvestigationOpened({
            subjectRev: "git:abc1234",
            budgetLimitCents: 5000,
          }),
        ),
        Story.when(
          new FreezeBaseline({
            id: inv.id,
            baselineSamples: 10,
            provenanceRecorded: true,
          }),
        ),
        Story.then(inv, new BaselineFrozen({ baselineSamples: 10 })),
        Story.when(
          new RecordHypothesis({
            id: inv.id,
            falsifiable: true,
          }),
        ),
        Story.then(inv, new HypothesisRecorded({ hypothesisNumber: 1 })),
        Story.when(
          new RecordNegativeResult({
            id: inv.id,
            evidenceCountDelta: 3,
          }),
        ),
        Story.then(inv, new NegativeResultRecorded({ evidenceCountDelta: 3 })),
        Story.when(
          new ResolveInvestigation({
            id: inv.id,
            outcome: "Resolved",
          }),
        ),
        Story.then(inv, new InvestigationResolved({ outcome: "Resolved" })),
        Story.state(inv, {
          _tag: "Active",
          status: "Resolved",
          subjectRev: "git:abc1234",
          budgetLimitCents: 5000,
          baselineSamples: 10,
          hypothesisCount: 1,
          rejectedHypotheses: 1,
          evidenceCount: 3,
          negativeKnowledgePreserved: true,
          conclusionAccepted: true,
        }),
      ),
    );
  });

  it("rejects opening with zero budget, empty subject, or missing falsification criteria", async () => {
    const inv = Investigation.ref("inv-bad-open");

    await Effect.runPromise(
      story(
        Story.when(
          new OpenInvestigation({
            id: inv.id,
            subjectRev: "git:abc1234",
            budgetLimitCents: 0,
            falsificationCriteriaPresent: true,
          }),
        ),
        Story.rejected(
          new InvalidInvestigationSpec({
            reason: "budgetLimitCents must be positive",
          }),
        ),
        Story.when(
          new OpenInvestigation({
            id: inv.id,
            subjectRev: "",
            budgetLimitCents: 1000,
            falsificationCriteriaPresent: true,
          }),
        ),
        Story.rejected(
          new InvalidInvestigationSpec({
            reason: "subjectRev must be non-empty",
          }),
        ),
        Story.when(
          new OpenInvestigation({
            id: inv.id,
            subjectRev: "git:abc1234",
            budgetLimitCents: 1000,
            falsificationCriteriaPresent: false,
          }),
        ),
        Story.rejected(
          new InvalidInvestigationSpec({
            reason: "falsification criteria must be present",
          }),
        ),
      ),
    );
  });

  it("rejects freezing baseline with fewer than 7 samples or missing provenance", async () => {
    const inv = Investigation.ref("inv-bad-baseline");

    await Effect.runPromise(
      story(
        Story.given(
          inv,
          new InvestigationOpened({
            subjectRev: "git:def5678",
            budgetLimitCents: 2500,
          }),
        ),
        Story.when(
          new FreezeBaseline({
            id: inv.id,
            baselineSamples: 6,
            provenanceRecorded: true,
          }),
        ),
        Story.rejected(
          new InsufficientBaselineSamples({
            samples: 6,
            required: 7,
          }),
        ),
        Story.when(
          new FreezeBaseline({
            id: inv.id,
            baselineSamples: 7,
            provenanceRecorded: false,
          }),
        ),
        Story.rejected(
          new MissingProvenance({
            reason: "Baseline provenance must be recorded",
          }),
        ),
      ),
    );
  });

  it("rejects resolving without evidence and rejects unfalsifiable hypotheses", async () => {
    const inv = Investigation.ref("inv-no-evidence");

    await Effect.runPromise(
      story(
        Story.given(
          inv,
          new InvestigationOpened({
            subjectRev: "git:999aaaa",
            budgetLimitCents: 3000,
          }),
          new BaselineFrozen({ baselineSamples: 7 }),
        ),
        Story.when(
          new RecordHypothesis({
            id: inv.id,
            falsifiable: false,
          }),
        ),
        Story.rejected(
          new UnfalsifiableHypothesis({
            reason: "Hypothesis must be falsifiable",
          }),
        ),
        Story.when(
          new RecordHypothesis({
            id: inv.id,
            falsifiable: true,
          }),
        ),
        Story.then(inv, new HypothesisRecorded({ hypothesisNumber: 1 })),
        Story.when(
          new ResolveInvestigation({
            id: inv.id,
            outcome: "Refuted",
          }),
        ),
        Story.rejected(
          new MissingEvidence({
            reason: "Cannot resolve investigation without evidence",
          }),
        ),
      ),
    );
  });

  it("rejects reopening or mutating a resolved investigation", async () => {
    const inv = Investigation.ref("inv-terminal");

    await Effect.runPromise(
      story(
        Story.given(
          inv,
          new InvestigationOpened({
            subjectRev: "git:deadbeef",
            budgetLimitCents: 4000,
          }),
          new BaselineFrozen({ baselineSamples: 8 }),
          new HypothesisRecorded({ hypothesisNumber: 1 }),
          new NegativeResultRecorded({ evidenceCountDelta: 2 }),
          new InvestigationResolved({ outcome: "Refuted" }),
        ),
        Story.when(
          new OpenInvestigation({
            id: inv.id,
            subjectRev: "git:newrev",
            budgetLimitCents: 4000,
            falsificationCriteriaPresent: true,
          }),
        ),
        Story.rejected(
          new InvestigationAlreadyOpened({
            reason: "Investigation is already active",
          }),
        ),
        Story.when(
          new RecordNegativeResult({
            id: inv.id,
            evidenceCountDelta: 1,
          }),
        ),
        Story.rejected(
          new InvalidLifecycleTransition({
            fromStatus: "Refuted",
            attemptedAction: "RecordNegativeResult",
          }),
        ),
      ),
    );
  });
});
