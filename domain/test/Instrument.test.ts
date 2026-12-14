import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { Instrument, InstrumentModel } from "../src/Instrument/Instrument.aggregate.ts";
import {
  ActivateInstrument,
  BlockedCounterRecorded,
  CalibrateInstrument,
  InstrumentActivated,
  InstrumentCalibrated,
  InstrumentId,
  InstrumentInvalidated,
  InstrumentProposed,
  InstrumentSuperseded,
  InvalidateInstrument,
  ProposeInstrument,
  RecordBlockedCounter,
  SupersedeInstrument,
} from "../src/Instrument/Instrument.commands.ts";
import {
  BlockedReportedAsZeroRejected,
  CalibrationFailed,
  InvalidDependentFindingsCount,
  InvalidReplacementVersion,
  ObservableNotDefined,
  UncalibratedInstrumentCannotActivate,
} from "../src/Instrument/Instrument.rejections.ts";

const NodeFsLayer = Layer.mergeAll(
  Path.layer,
  FileSystem.layerNoop({
    exists: (p) => Effect.sync(() => fs.existsSync(p)),
    readFileString: (p) => Effect.sync(() => fs.readFileSync(p, "utf8")),
    realPath: (p) => Effect.sync(() => fs.realpathSync(p)),
  }),
);

const story = Story.make(InstrumentModel, {});
const makeId = (raw: string) => raw as InstrumentId;

describe("Instrument aggregate", () => {
  it("proves all invariants and transitions with Z3", async () => {
    const report = await Effect.runPromise(
      Verify.aggregate(Instrument, {
        source: new URL(
          "../src/Instrument/Instrument.aggregate.ts",
          import.meta.url,
        ),
        depth: 5,
        require: {
          proved: [
            "BlockedNeverReportedAsZero",
            "BlockedCountNonNegative",
            "VersionPositive",
            "PlantedDetectionsNonNegative",
            "CalibratedOrBeyondHasDetections",
            "PlantedMissesConsistentWithStatus",
            "ActiveAlwaysCalibrated",
            "InvalidatedFlagsDependentFindings",
            "VersionNeverDecreases",
            "ActiveNeverDirectlyFromEmpty",
            "OnlyCalibratedCanActivate",
            "BlockedCountNeverDecreases",
          ],
        },
      }).pipe(Effect.provide(NodeFsLayer)),
    );

    expect(report.undone).toEqual([]);
    expect(report.rules.length).toBeGreaterThanOrEqual(12);
    for (const rule of report.rules) {
      expect(rule.standing).toBe("proved");
    }
  }, 60_000);

  it("executes the full instrument calibration, operation, invalidation, and supersession lifecycle", async () => {
    const id = makeId("inst-perf-counter-1");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.when(new ProposeInstrument({ id, observableDefined: true })),
        Story.then(ref, new InstrumentProposed({ id, version: 1 })),
        Story.when(
          new CalibrateInstrument({
            id,
            plantedDetected: true,
            zeroFalseNegatives: true,
          }),
        ),
        Story.then(ref, new InstrumentCalibrated({ id })),
        Story.when(new ActivateInstrument({ id })),
        Story.then(ref, new InstrumentActivated({ id })),
        Story.when(
          new RecordBlockedCounter({ id, reportedAsBlockedNotZero: true }),
        ),
        Story.then(ref, new BlockedCounterRecorded({ id })),
        Story.when(
          new InvalidateInstrument({ id, dependentFindingsCount: 3 }),
        ),
        Story.then(
          ref,
          new InstrumentInvalidated({ id, dependentFindingsCount: 3 }),
        ),
        Story.when(new SupersedeInstrument({ id, replacementVersion: 2 })),
        Story.then(ref, new InstrumentSuperseded({ id, replacementVersion: 2 })),
        Story.state(ref, {
          _tag: "Registered",
          status: "Superseded",
          version: 2,
          plantedDetections: 1,
          plantedMisses: 1,
          blockedCount: 1,
          blockedReportedAsZero: 0,
          dependentFindingsAtRisk: 3,
        }),
      ),
    );
  });

  it("rejects proposing an instrument without a defined observable", async () => {
    const id = makeId("inst-undefined-obs");

    await Effect.runPromise(
      story(
        Story.when(new ProposeInstrument({ id, observableDefined: false })),
        Story.rejected(
          new ObservableNotDefined({
            reason: "Instrument observable must be explicitly defined",
          }),
        ),
      ),
    );
  });

  it("rejects activating an uncalibrated instrument", async () => {
    const id = makeId("inst-uncalibrated");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.given(ref, new InstrumentProposed({ id, version: 1 })),
        Story.when(new ActivateInstrument({ id })),
        Story.rejected(
          new UncalibratedInstrumentCannotActivate({
            actualStatus: "Proposed",
          }),
        ),
      ),
    );
  });

  it("rejects activating an invalidated instrument", async () => {
    const id = makeId("inst-invalidated");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.given(
          ref,
          new InstrumentProposed({ id, version: 1 }),
          new InstrumentCalibrated({ id }),
          new InstrumentActivated({ id }),
          new InstrumentInvalidated({ id, dependentFindingsCount: 2 }),
        ),
        Story.when(new ActivateInstrument({ id })),
        Story.rejected(
          new UncalibratedInstrumentCannotActivate({
            actualStatus: "Invalidated",
          }),
        ),
      ),
    );
  });

  it("rejects calibration when a planted regression is missed or has false negatives", async () => {
    const id = makeId("inst-bad-calibration");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.given(ref, new InstrumentProposed({ id, version: 1 })),
        Story.when(
          new CalibrateInstrument({
            id,
            plantedDetected: false,
            zeroFalseNegatives: true,
          }),
        ),
        Story.rejected(
          new CalibrationFailed({
            reason:
              "Calibration requires planted regression detection with zero false negatives",
          }),
        ),
        Story.when(
          new CalibrateInstrument({
            id,
            plantedDetected: true,
            zeroFalseNegatives: false,
          }),
        ),
        Story.rejected(
          new CalibrationFailed({
            reason:
              "Calibration requires planted regression detection with zero false negatives",
          }),
        ),
      ),
    );
  });

  it("rejects reporting a blocked measurement as zero", async () => {
    const id = makeId("inst-blocked-zero");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.given(
          ref,
          new InstrumentProposed({ id, version: 1 }),
          new InstrumentCalibrated({ id }),
          new InstrumentActivated({ id }),
        ),
        Story.when(
          new RecordBlockedCounter({ id, reportedAsBlockedNotZero: false }),
        ),
        Story.rejected(
          new BlockedReportedAsZeroRejected({
            reason:
              "Blocked or unavailable measurement must never be reported as 0",
          }),
        ),
      ),
    );
  });

  it("rejects invalidation with zero dependent findings and supersession with non-increasing version", async () => {
    const id = makeId("inst-version-check");
    const ref = Instrument.ref(id);

    await Effect.runPromise(
      story(
        Story.given(
          ref,
          new InstrumentProposed({ id, version: 1 }),
          new InstrumentCalibrated({ id }),
          new InstrumentActivated({ id }),
        ),
        Story.when(
          new InvalidateInstrument({ id, dependentFindingsCount: 0 }),
        ),
        Story.rejected(new InvalidDependentFindingsCount({ count: 0 })),
        Story.when(
          new InvalidateInstrument({ id, dependentFindingsCount: 1 }),
        ),
        Story.then(
          ref,
          new InstrumentInvalidated({ id, dependentFindingsCount: 1 }),
        ),
        Story.when(new SupersedeInstrument({ id, replacementVersion: 1 })),
        Story.rejected(
          new InvalidReplacementVersion({
            currentVersion: 1,
            replacementVersion: 1,
          }),
        ),
      ),
    );
  });
});
