import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DiscoveryLedger,
  DiscoveryLedgerModel,
} from "../src/DiscoveryLedger/DiscoveryLedger.aggregate.ts";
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
} from "../src/DiscoveryLedger/DiscoveryLedger.commands.ts";
import {
  DirtySporeEnvironment,
  InvalidFindingState,
  MissingReceipts,
  MissingReproAttachment,
  MoonclimbThresholdsUnmet,
  NotDogfoodedByFirstlight,
  RegressionThresholdExceeded,
} from "../src/DiscoveryLedger/DiscoveryLedger.rejections.ts";

const NodeFsLayer = Layer.mergeAll(
  Path.layer,
  FileSystem.layerNoop({
    exists: (p) => Effect.sync(() => fs.existsSync(p)),
    readFileString: (p) => Effect.sync(() => fs.readFileSync(p, "utf8")),
    realPath: (p) => Effect.sync(() => fs.realpathSync(p)),
  }),
);

const story = Story.make(DiscoveryLedgerModel, {});

const makeId = (raw: string): DiscoveryLedgerId => raw as DiscoveryLedgerId;

describe("DiscoveryLedger Z3 verification", () => {
  it("proves all invariants and transitions inductively with Z3", async () => {
    const report = await Effect.runPromise(
      Verify.aggregate(DiscoveryLedger, {
        source: new URL("../src/DiscoveryLedger/DiscoveryLedger.aggregate.ts", import.meta.url),
        require: {
          proved: [
            "ReceiptsAlwaysPositive",
            "SubstrateFixesNonNegative",
            "CountsNonNegative",
            "SupportedRequiresChallenge",
            "VerifiedRequiresChallengeAndRepro",
            "GraduatedRequiresDogfooding",
            "GraduatedRequiresMoonclimbThresholds",
            "RefutedNeverGraduates",
            "ChallengeCountNeverShrinks",
            "ReceiptsNeverShrink",
            "SubstrateFixesNeverShrink",
            "GraduationIsIrreversible",
            "RefutedIsTerminalStatus",
          ],
        },
      }).pipe(Effect.provide(NodeFsLayer)),
    );

    expect(report.undone).toEqual([]);
    expect(report.rules.length).toBe(13);
    for (const rule of report.rules) {
      expect(rule.standing).toBe("proved");
    }
  });
});

describe("DiscoveryLedger stories", () => {
  it("supports falsification from provisional to refuted as a valid terminal finding", async () => {
    const ledger = DiscoveryLedger.ref(makeId("ledger-refuted-1"));

    await Effect.runPromise(
      story(
        Story.when(
          new RecordProvisionalFinding({
            id: ledger.id,
            receiptCount: 2,
            dogfoodedByFirstlight: true,
          }),
        ),
        Story.then(
          ledger,
          new ProvisionalFindingRecorded({
            receiptCount: 2,
            dogfoodedByFirstlight: true,
          }),
        ),
        Story.when(
          new ChallengeFinding({
            id: ledger.id,
            outcome: "Refuted",
          }),
        ),
        Story.then(
          ledger,
          new FindingChallenged({
            outcome: "Refuted",
          }),
        ),
        Story.when(
          new RecordSubstrateFix({
            id: ledger.id,
            reproAttached: true,
          }),
        ),
        Story.then(
          ledger,
          new SubstrateFixRecorded({
            reproAttached: true,
          }),
        ),
        Story.state(ledger, {
          _tag: "Active",
          findingStatus: "Refuted",
          receiptCount: 2,
          challengeCount: 1,
          independentReproCount: 0,
          frontierWins: 0,
          substrateFixes: 1,
          dogfoodedByFirstlight: true,
          workloadsAt2x: 0,
          manyAt3x: false,
          maxRegressionPct: 0,
          vtPass: 0,
          usabilityPass: 0,
          graduated: false,
        }),
        Story.when(
          new GraduateMoonclimb({
            id: ledger.id,
          }),
        ),
        Story.rejected(
          new InvalidFindingState({
            expected: "Verified",
            actual: "Refuted",
          }),
        ),
      ),
    );
  });

  it("advances a dogfooded finding through challenge, reproduction, frontier win, substrate fix, and moonclimb graduation", async () => {
    const ledger = DiscoveryLedger.ref(makeId("ledger-graduated-1"));

    await Effect.runPromise(
      story(
        Story.when(
          new RecordProvisionalFinding({
            id: ledger.id,
            receiptCount: 3,
            dogfoodedByFirstlight: true,
          }),
        ),
        Story.then(
          ledger,
          new ProvisionalFindingRecorded({
            receiptCount: 3,
            dogfoodedByFirstlight: true,
          }),
        ),
        Story.when(
          new ChallengeFinding({
            id: ledger.id,
            outcome: "Supported",
          }),
        ),
        Story.then(
          ledger,
          new FindingChallenged({
            outcome: "Supported",
          }),
        ),
        Story.when(
          new ReproduceFinding({
            id: ledger.id,
            cleanSporeEnv: true,
          }),
        ),
        Story.then(
          ledger,
          new FindingReproduced({
            cleanSporeEnv: true,
          }),
        ),
        Story.when(
          new AdvanceFrontier({
            id: ledger.id,
            workloadsAt2x: 5,
            manyAt3x: true,
            maxRegressionPct: 2,
            vtPass: 18,
            usabilityPass: 10,
          }),
        ),
        Story.then(
          ledger,
          new FrontierAdvanced({
            workloadsAt2x: 5,
            manyAt3x: true,
            maxRegressionPct: 2,
            vtPass: 18,
            usabilityPass: 10,
          }),
        ),
        Story.when(
          new RecordSubstrateFix({
            id: ledger.id,
            reproAttached: true,
          }),
        ),
        Story.then(
          ledger,
          new SubstrateFixRecorded({
            reproAttached: true,
          }),
        ),
        Story.when(
          new GraduateMoonclimb({
            id: ledger.id,
          }),
        ),
        Story.then(
          ledger,
          new MoonclimbGraduated({
            graduated: true,
          }),
        ),
        Story.state(ledger, {
          _tag: "Active",
          findingStatus: "Verified",
          receiptCount: 3,
          challengeCount: 1,
          independentReproCount: 1,
          frontierWins: 1,
          substrateFixes: 1,
          dogfoodedByFirstlight: true,
          workloadsAt2x: 5,
          manyAt3x: true,
          maxRegressionPct: 2,
          vtPass: 18,
          usabilityPass: 10,
          graduated: true,
        }),
      ),
    );
  });

  it("rejects graduating an external non-dogfooded candidate", async () => {
    const ledger = DiscoveryLedger.ref(makeId("ledger-no-dogfood-1"));

    await Effect.runPromise(
      story(
        Story.given(
          ledger,
          new ProvisionalFindingRecorded({
            receiptCount: 2,
            dogfoodedByFirstlight: false,
          }),
          new FindingChallenged({ outcome: "Supported" }),
          new FindingReproduced({ cleanSporeEnv: true }),
          new FrontierAdvanced({
            workloadsAt2x: 4,
            manyAt3x: true,
            maxRegressionPct: 3,
            vtPass: 18,
            usabilityPass: 10,
          }),
        ),
        Story.when(new GraduateMoonclimb({ id: ledger.id })),
        Story.rejected(
          new NotDogfoodedByFirstlight({
            reason: "Moonclimb graduation requires dogfooding by Firstlight",
          }),
        ),
      ),
    );
  });

  it("rejects graduating with fewer than 4 workloads at 2x", async () => {
    const ledger = DiscoveryLedger.ref(makeId("ledger-low-workloads-1"));

    await Effect.runPromise(
      story(
        Story.given(
          ledger,
          new ProvisionalFindingRecorded({
            receiptCount: 1,
            dogfoodedByFirstlight: true,
          }),
          new FindingChallenged({ outcome: "Supported" }),
          new FindingReproduced({ cleanSporeEnv: true }),
          new FrontierAdvanced({
            workloadsAt2x: 3,
            manyAt3x: true,
            maxRegressionPct: 1,
            vtPass: 18,
            usabilityPass: 10,
          }),
        ),
        Story.when(new GraduateMoonclimb({ id: ledger.id })),
        Story.rejected(
          new MoonclimbThresholdsUnmet({
            reason: "Moonclimb graduation thresholds are not met",
          }),
        ),
      ),
    );
  });

  it("rejects graduating before independent reproduction", async () => {
    const ledger = DiscoveryLedger.ref(makeId("ledger-no-repro-1"));

    await Effect.runPromise(
      story(
        Story.given(
          ledger,
          new ProvisionalFindingRecorded({
            receiptCount: 2,
            dogfoodedByFirstlight: true,
          }),
          new FindingChallenged({ outcome: "Supported" }),
        ),
        Story.when(new GraduateMoonclimb({ id: ledger.id })),
        Story.rejected(
          new InvalidFindingState({
            expected: "Verified",
            actual: "Supported",
          }),
        ),
      ),
    );
  });

  it("rejects missing receipts, dirty spore env, excessive regression, and unattached repros", async () => {
    const emptyLedger = DiscoveryLedger.ref(makeId("ledger-rejections-1"));

    await Effect.runPromise(
      story(
        Story.when(
          new RecordProvisionalFinding({
            id: emptyLedger.id,
            receiptCount: 0,
            dogfoodedByFirstlight: true,
          }),
        ),
        Story.rejected(new MissingReceipts({ receiptCount: 0 })),
      ),
    );

    const supportedLedger = DiscoveryLedger.ref(makeId("ledger-rejections-2"));

    await Effect.runPromise(
      story(
        Story.given(
          supportedLedger,
          new ProvisionalFindingRecorded({
            receiptCount: 1,
            dogfoodedByFirstlight: true,
          }),
          new FindingChallenged({ outcome: "Supported" }),
        ),
        Story.when(
          new ReproduceFinding({
            id: supportedLedger.id,
            cleanSporeEnv: false,
          }),
        ),
        Story.rejected(
          new DirtySporeEnvironment({
            reason: "Reproduction requires a clean spore environment",
          }),
        ),
        Story.when(
          new RecordSubstrateFix({
            id: supportedLedger.id,
            reproAttached: false,
          }),
        ),
        Story.rejected(
          new MissingReproAttachment({
            reason: "Substrate fix requires a repro attachment",
          }),
        ),
      ),
    );

    const verifiedLedger = DiscoveryLedger.ref(makeId("ledger-rejections-3"));

    await Effect.runPromise(
      story(
        Story.given(
          verifiedLedger,
          new ProvisionalFindingRecorded({
            receiptCount: 1,
            dogfoodedByFirstlight: true,
          }),
          new FindingChallenged({ outcome: "Supported" }),
          new FindingReproduced({ cleanSporeEnv: true }),
        ),
        Story.when(
          new AdvanceFrontier({
            id: verifiedLedger.id,
            workloadsAt2x: 4,
            manyAt3x: true,
            maxRegressionPct: 6,
            vtPass: 18,
            usabilityPass: 10,
          }),
        ),
        Story.rejected(new RegressionThresholdExceeded({ maxRegressionPct: 6 })),
      ),
    );
  });
});
