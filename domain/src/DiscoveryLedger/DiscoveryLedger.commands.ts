import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import {
  AlreadyGraduated,
  DirtySporeEnvironment,
  InsufficientIndependentRepro,
  InvalidFindingState,
  InvalidFrontierMetrics,
  LedgerAlreadyInitialized,
  MissingReceipts,
  MissingReproAttachment,
  MoonclimbThresholdsUnmet,
  NotDogfoodedByFirstlight,
  RegressionThresholdExceeded,
} from "./DiscoveryLedger.rejections.ts";

export const DiscoveryLedgerId = Schema.String.pipe(Schema.brand("DiscoveryLedgerId"));
export type DiscoveryLedgerId = typeof DiscoveryLedgerId.Type;

export const ChallengeOutcome = Schema.Literals(["Refuted", "Supported"]);
export type ChallengeOutcome = typeof ChallengeOutcome.Type;

export class ProvisionalFindingRecorded extends Domain.Event("ProvisionalFindingRecorded", {
  receiptCount: Schema.Int,
  dogfoodedByFirstlight: Schema.Boolean,
}) {}

export class FindingChallenged extends Domain.Event("FindingChallenged", {
  outcome: ChallengeOutcome,
}) {}

export class FindingReproduced extends Domain.Event("FindingReproduced", {
  cleanSporeEnv: Schema.Boolean,
}) {}

export class FrontierAdvanced extends Domain.Event("FrontierAdvanced", {
  workloadsAt2x: Schema.Int,
  manyAt3x: Schema.Boolean,
  maxRegressionPct: Schema.Int,
  vtPass: Schema.Int,
  usabilityPass: Schema.Int,
}) {}

export class SubstrateFixRecorded extends Domain.Event("SubstrateFixRecorded", {
  reproAttached: Schema.Boolean,
}) {}

export class MoonclimbGraduated extends Domain.Event("MoonclimbGraduated", {
  graduated: Schema.Boolean,
}) {}

export class RecordProvisionalFinding extends Domain.Command("RecordProvisionalFinding", {
  input: {
    id: DiscoveryLedgerId,
    receiptCount: Schema.Int,
    dogfoodedByFirstlight: Schema.Boolean,
  },
  events: [ProvisionalFindingRecorded],
  rejects: [LedgerAlreadyInitialized, MissingReceipts],
}) {}

export class ChallengeFinding extends Domain.Command("ChallengeFinding", {
  input: {
    id: DiscoveryLedgerId,
    outcome: ChallengeOutcome,
  },
  events: [FindingChallenged],
  rejects: [InvalidFindingState],
}) {}

export class ReproduceFinding extends Domain.Command("ReproduceFinding", {
  input: {
    id: DiscoveryLedgerId,
    cleanSporeEnv: Schema.Boolean,
  },
  events: [FindingReproduced],
  rejects: [InvalidFindingState, DirtySporeEnvironment],
}) {}

export class AdvanceFrontier extends Domain.Command("AdvanceFrontier", {
  input: {
    id: DiscoveryLedgerId,
    workloadsAt2x: Schema.Int,
    manyAt3x: Schema.Boolean,
    maxRegressionPct: Schema.Int,
    vtPass: Schema.Int,
    usabilityPass: Schema.Int,
  },
  events: [FrontierAdvanced],
  rejects: [
    InvalidFindingState,
    AlreadyGraduated,
    RegressionThresholdExceeded,
    InvalidFrontierMetrics,
  ],
}) {}

export class RecordSubstrateFix extends Domain.Command("RecordSubstrateFix", {
  input: {
    id: DiscoveryLedgerId,
    reproAttached: Schema.Boolean,
  },
  events: [SubstrateFixRecorded],
  rejects: [InvalidFindingState, MissingReproAttachment],
}) {}

export class GraduateMoonclimb extends Domain.Command("GraduateMoonclimb", {
  input: {
    id: DiscoveryLedgerId,
  },
  events: [MoonclimbGraduated],
  rejects: [
    InvalidFindingState,
    AlreadyGraduated,
    NotDogfoodedByFirstlight,
    InsufficientIndependentRepro,
    MoonclimbThresholdsUnmet,
  ],
}) {}
