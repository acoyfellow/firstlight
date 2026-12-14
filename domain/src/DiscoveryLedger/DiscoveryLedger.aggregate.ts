import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import {
  AdvanceFrontier,
  ChallengeFinding,
  DiscoveryLedgerId,
  FindingChallenged,
  FindingReproduced,
  FrontierAdvanced,
  GraduateMoonclimb,
  MoonclimbGraduated,
  ProvisionalFindingRecorded,
  RecordProvisionalFinding,
  RecordSubstrateFix,
  ReproduceFinding,
  SubstrateFixRecorded,
} from "./DiscoveryLedger.commands.ts";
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

export const FindingStatus = Schema.Literals([
  "Provisional",
  "Challenged",
  "Refuted",
  "Supported",
  "Verified",
]);
export type FindingStatus = typeof FindingStatus.Type;

export const DiscoveryLedgerState = Schema.Union([
  Schema.TaggedStruct("Empty", {}),
  Schema.TaggedStruct("Active", {
    findingStatus: FindingStatus,
    receiptCount: Schema.Int,
    challengeCount: Schema.Int,
    independentReproCount: Schema.Int,
    frontierWins: Schema.Int,
    substrateFixes: Schema.Int,
    dogfoodedByFirstlight: Schema.Boolean,
    workloadsAt2x: Schema.Int,
    manyAt3x: Schema.Boolean,
    maxRegressionPct: Schema.Int,
    vtPass: Schema.Int,
    usabilityPass: Schema.Int,
    graduated: Schema.Boolean,
  }),
]);
export type DiscoveryLedgerState = typeof DiscoveryLedgerState.Type;

export class DiscoveryLedger extends Domain.Aggregate("DiscoveryLedger", {
  id: DiscoveryLedgerId,
  state: DiscoveryLedgerState,
  initial: { _tag: "Empty" } as DiscoveryLedgerState,
  invariants: {
    ReceiptsAlwaysPositive: (s) => s._tag === "Empty" || s.receiptCount >= 1,
    SubstrateFixesNonNegative: (s) => s._tag === "Empty" || s.substrateFixes >= 0,
    CountsNonNegative: (s) =>
      s._tag === "Empty" ||
      (s.challengeCount >= 0 && s.independentReproCount >= 0 && s.frontierWins >= 0),
    SupportedRequiresChallenge: (s) =>
      s._tag === "Empty" || s.findingStatus !== "Supported" || s.challengeCount >= 1,
    VerifiedRequiresChallengeAndRepro: (s) =>
      s._tag === "Empty" ||
      s.findingStatus !== "Verified" ||
      (s.challengeCount >= 1 && s.independentReproCount >= 1),
    GraduatedRequiresDogfooding: (s) =>
      s._tag === "Empty" || !s.graduated || s.dogfoodedByFirstlight,
    GraduatedRequiresMoonclimbThresholds: (s) =>
      s._tag === "Empty" ||
      !s.graduated ||
      (s.findingStatus === "Verified" &&
        s.independentReproCount >= 1 &&
        s.workloadsAt2x >= 4 &&
        s.manyAt3x &&
        s.maxRegressionPct <= 5 &&
        s.vtPass === 18 &&
        s.usabilityPass === 10),
    RefutedNeverGraduates: (s) =>
      s._tag === "Empty" || s.findingStatus !== "Refuted" || !s.graduated,
  },
  transitions: {
    ChallengeCountNeverShrinks: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Active" && after.challengeCount >= before.challengeCount),
    ReceiptsNeverShrink: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Active" && after.receiptCount >= before.receiptCount),
    SubstrateFixesNeverShrink: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Active" && after.substrateFixes >= before.substrateFixes),
    GraduationIsIrreversible: ({ before, after }) =>
      before._tag === "Empty" || !before.graduated || (after._tag === "Active" && after.graduated),
    RefutedIsTerminalStatus: ({ before, after }) =>
      before._tag === "Empty" ||
      before.findingStatus !== "Refuted" ||
      (after._tag === "Active" && after.findingStatus === "Refuted"),
  },
  commands: [
    RecordProvisionalFinding,
    ChallengeFinding,
    ReproduceFinding,
    AdvanceFrontier,
    RecordSubstrateFix,
    GraduateMoonclimb,
  ],
  keyOf: (cmd) => cmd.id,
  decide: {
    RecordProvisionalFinding: (s, cmd) => {
      if (s._tag !== "Empty") {
        return new LedgerAlreadyInitialized({ reason: "Ledger already has a finding" });
      }
      if (cmd.receiptCount < 1) {
        return new MissingReceipts({ receiptCount: cmd.receiptCount });
      }
      return [
        new ProvisionalFindingRecorded({
          receiptCount: cmd.receiptCount,
          dogfoodedByFirstlight: cmd.dogfoodedByFirstlight,
        }),
      ];
    },
    ChallengeFinding: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvalidFindingState({ expected: "Provisional", actual: "Empty" });
      }
      if (s.findingStatus !== "Provisional") {
        return new InvalidFindingState({ expected: "Provisional", actual: s.findingStatus });
      }
      return [
        new FindingChallenged({
          outcome: cmd.outcome,
        }),
      ];
    },
    ReproduceFinding: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvalidFindingState({ expected: "Supported", actual: "Empty" });
      }
      if (s.findingStatus !== "Supported") {
        return new InvalidFindingState({ expected: "Supported", actual: s.findingStatus });
      }
      if (!cmd.cleanSporeEnv) {
        return new DirtySporeEnvironment({ reason: "Reproduction requires a clean spore environment" });
      }
      return [
        new FindingReproduced({
          cleanSporeEnv: cmd.cleanSporeEnv,
        }),
      ];
    },
    AdvanceFrontier: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvalidFindingState({ expected: "Verified", actual: "Empty" });
      }
      if (s.findingStatus !== "Verified") {
        return new InvalidFindingState({ expected: "Verified", actual: s.findingStatus });
      }
      if (s.graduated) {
        return new AlreadyGraduated({ reason: "Cannot advance frontier after graduation" });
      }
      if (cmd.maxRegressionPct > 5) {
        return new RegressionThresholdExceeded({ maxRegressionPct: cmd.maxRegressionPct });
      }
      if (cmd.workloadsAt2x < 0 || cmd.maxRegressionPct < 0 || cmd.vtPass < 0 || cmd.usabilityPass < 0) {
        return new InvalidFrontierMetrics({ reason: "Frontier metrics must be non-negative" });
      }
      return [
        new FrontierAdvanced({
          workloadsAt2x: cmd.workloadsAt2x,
          manyAt3x: cmd.manyAt3x,
          maxRegressionPct: cmd.maxRegressionPct,
          vtPass: cmd.vtPass,
          usabilityPass: cmd.usabilityPass,
        }),
      ];
    },
    RecordSubstrateFix: (s, cmd) => {
      if (s._tag === "Empty") {
        return new InvalidFindingState({ expected: "Active", actual: "Empty" });
      }
      if (!cmd.reproAttached) {
        return new MissingReproAttachment({ reason: "Substrate fix requires a repro attachment" });
      }
      return [
        new SubstrateFixRecorded({
          reproAttached: cmd.reproAttached,
        }),
      ];
    },
    GraduateMoonclimb: (s) => {
      if (s._tag === "Empty") {
        return new InvalidFindingState({ expected: "Verified", actual: "Empty" });
      }
      if (s.findingStatus !== "Verified") {
        return new InvalidFindingState({ expected: "Verified", actual: s.findingStatus });
      }
      if (s.graduated) {
        return new AlreadyGraduated({ reason: "Discovery has already graduated" });
      }
      if (!s.dogfoodedByFirstlight) {
        return new NotDogfoodedByFirstlight({
          reason: "Moonclimb graduation requires dogfooding by Firstlight",
        });
      }
      if (s.independentReproCount < 1) {
        return new InsufficientIndependentRepro({
          independentReproCount: s.independentReproCount,
        });
      }
      if (
        s.workloadsAt2x < 4 ||
        !s.manyAt3x ||
        s.maxRegressionPct > 5 ||
        s.vtPass !== 18 ||
        s.usabilityPass !== 10
      ) {
        return new MoonclimbThresholdsUnmet({
          reason: "Moonclimb graduation thresholds are not met",
        });
      }
      return [
        new MoonclimbGraduated({
          graduated: true,
        }),
      ];
    },
  },
  evolve: {
    ProvisionalFindingRecorded: (_s, e) => ({
      _tag: "Active" as const,
      findingStatus: "Provisional" as const,
      receiptCount: e.receiptCount,
      challengeCount: 0,
      independentReproCount: 0,
      frontierWins: 0,
      substrateFixes: 0,
      dogfoodedByFirstlight: e.dogfoodedByFirstlight,
      workloadsAt2x: 0,
      manyAt3x: false,
      maxRegressionPct: 0,
      vtPass: 0,
      usabilityPass: 0,
      graduated: false,
    }),
    FindingChallenged: (s, e) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            findingStatus: e.outcome,
            challengeCount: s.challengeCount + 1,
          },
    FindingReproduced: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            findingStatus: "Verified" as const,
            independentReproCount: s.independentReproCount + 1,
          },
    FrontierAdvanced: (s, e) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            frontierWins: s.frontierWins + 1,
            workloadsAt2x: e.workloadsAt2x,
            manyAt3x: e.manyAt3x,
            maxRegressionPct: e.maxRegressionPct,
            vtPass: e.vtPass,
            usabilityPass: e.usabilityPass,
          },
    SubstrateFixRecorded: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            substrateFixes: s.substrateFixes + 1,
          },
    MoonclimbGraduated: (s) =>
      s._tag === "Empty"
        ? s
        : {
            ...s,
            graduated: true,
          },
  },
}) {}

export const DiscoveryLedgerModel = Domain.Model("DiscoveryLedgerModel", {
  aggregates: [DiscoveryLedger],
});
