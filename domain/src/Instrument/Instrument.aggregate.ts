import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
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
} from "./Instrument.commands.ts";
import {
  BlockedReportedAsZeroRejected,
  CalibrationFailed,
  InstrumentAlreadyRegistered,
  InstrumentNotRegistered,
  InvalidDependentFindingsCount,
  InvalidInstrumentStatus,
  InvalidReplacementVersion,
  ObservableNotDefined,
  UncalibratedInstrumentCannotActivate,
} from "./Instrument.rejections.ts";

export const InstrumentStatus = Schema.Literals([
  "Proposed",
  "Calibrated",
  "Active",
  "Invalidated",
  "Superseded",
]);

export const InstrumentState = Schema.Union([
  Schema.TaggedStruct("Empty", {}),
  Schema.TaggedStruct("Registered", {
    status: InstrumentStatus,
    version: Schema.Int,
    plantedDetections: Schema.Int,
    plantedMisses: Schema.Int,
    blockedCount: Schema.Int,
    blockedReportedAsZero: Schema.Int,
    dependentFindingsAtRisk: Schema.Int,
  }),
]);

export class Instrument extends Domain.Aggregate("Instrument", {
  id: InstrumentId,
  state: InstrumentState,
  initial: { _tag: "Empty" as const },
  invariants: {
    BlockedNeverReportedAsZero: (s) =>
      s._tag === "Empty" || s.blockedReportedAsZero === 0,
    BlockedCountNonNegative: (s) => s._tag === "Empty" || s.blockedCount >= 0,
    VersionPositive: (s) => s._tag === "Empty" || s.version >= 1,
    PlantedDetectionsNonNegative: (s) =>
      s._tag === "Empty" || s.plantedDetections >= 0,
    CalibratedOrBeyondHasDetections: (s) =>
      s._tag === "Empty" ||
      s.status === "Proposed" ||
      s.plantedDetections >= 1,
    PlantedMissesConsistentWithStatus: (s) =>
      s._tag === "Empty" ||
      (s.status === "Proposed" ||
      s.status === "Calibrated" ||
      s.status === "Active"
        ? s.plantedMisses === 0
        : s.plantedMisses >= 1),
    ActiveAlwaysCalibrated: (s) =>
      s._tag === "Empty" ||
      s.status !== "Active" ||
      (s.plantedDetections >= 1 && s.plantedMisses === 0),
    InvalidatedFlagsDependentFindings: (s) =>
      s._tag === "Empty" ||
      s.status !== "Invalidated" ||
      (s.dependentFindingsAtRisk >= 1 && s.plantedMisses >= 1),
  },
  transitions: {
    VersionNeverDecreases: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Registered" && after.version >= before.version),
    ActiveNeverDirectlyFromEmpty: ({ before, after }) =>
      before._tag !== "Empty" ||
      after._tag === "Empty" ||
      after.status !== "Active",
    OnlyCalibratedCanActivate: ({ before, after }) =>
      !(
        after._tag === "Registered" &&
        after.status === "Active" &&
        !(before._tag === "Registered" && before.status === "Active")
      ) ||
      (before._tag === "Registered" && before.status === "Calibrated"),
    BlockedCountNeverDecreases: ({ before, after }) =>
      before._tag === "Empty" ||
      (after._tag === "Registered" &&
        after.blockedCount >= before.blockedCount),
  },
  commands: [
    ProposeInstrument,
    CalibrateInstrument,
    ActivateInstrument,
    RecordBlockedCounter,
    InvalidateInstrument,
    SupersedeInstrument,
  ],
  keyOf: (cmd) => cmd.id,
  decide: {
    ProposeInstrument: (state, cmd) => {
      if (state._tag !== "Empty") {
        return new InstrumentAlreadyRegistered();
      }
      if (!cmd.observableDefined) {
        return new ObservableNotDefined({
          reason: "Instrument observable must be explicitly defined",
        });
      }
      return [new InstrumentProposed({ id: cmd.id, version: 1 })];
    },
    CalibrateInstrument: (state, cmd) => {
      if (state._tag === "Empty") {
        return new InstrumentNotRegistered();
      }
      if (state.status !== "Proposed") {
        return new InvalidInstrumentStatus({
          expected: "Proposed",
          actual: state.status,
        });
      }
      if (!cmd.plantedDetected || !cmd.zeroFalseNegatives) {
        return new CalibrationFailed({
          reason:
            "Calibration requires planted regression detection with zero false negatives",
        });
      }
      return [new InstrumentCalibrated({ id: cmd.id })];
    },
    ActivateInstrument: (state, cmd) => {
      if (state._tag === "Empty") {
        return new InstrumentNotRegistered();
      }
      if (state.status !== "Calibrated") {
        return new UncalibratedInstrumentCannotActivate({
          actualStatus: state.status,
        });
      }
      return [new InstrumentActivated({ id: cmd.id })];
    },
    RecordBlockedCounter: (state, cmd) => {
      if (state._tag === "Empty") {
        return new InstrumentNotRegistered();
      }
      if (state.status !== "Active") {
        return new InvalidInstrumentStatus({
          expected: "Active",
          actual: state.status,
        });
      }
      if (!cmd.reportedAsBlockedNotZero) {
        return new BlockedReportedAsZeroRejected({
          reason: "Blocked or unavailable measurement must never be reported as 0",
        });
      }
      return [new BlockedCounterRecorded({ id: cmd.id })];
    },
    InvalidateInstrument: (state, cmd) => {
      if (state._tag === "Empty") {
        return new InstrumentNotRegistered();
      }
      if (state.status !== "Active") {
        return new InvalidInstrumentStatus({
          expected: "Active",
          actual: state.status,
        });
      }
      if (cmd.dependentFindingsCount < 1) {
        return new InvalidDependentFindingsCount({
          count: cmd.dependentFindingsCount,
        });
      }
      return [
        new InstrumentInvalidated({
          id: cmd.id,
          dependentFindingsCount: cmd.dependentFindingsCount,
        }),
      ];
    },
    SupersedeInstrument: (state, cmd) => {
      if (state._tag === "Empty") {
        return new InstrumentNotRegistered();
      }
      if (state.status !== "Invalidated") {
        return new InvalidInstrumentStatus({
          expected: "Invalidated",
          actual: state.status,
        });
      }
      if (cmd.replacementVersion <= state.version) {
        return new InvalidReplacementVersion({
          currentVersion: state.version,
          replacementVersion: cmd.replacementVersion,
        });
      }
      return [
        new InstrumentSuperseded({
          id: cmd.id,
          replacementVersion: cmd.replacementVersion,
        }),
      ];
    },
  },
  evolve: {
    InstrumentProposed: (_state, event) => ({
      _tag: "Registered" as const,
      status: "Proposed" as const,
      version: event.version,
      plantedDetections: 0,
      plantedMisses: 0,
      blockedCount: 0,
      blockedReportedAsZero: 0,
      dependentFindingsAtRisk: 0,
    }),
    InstrumentCalibrated: (state) => {
      if (state._tag === "Empty") {
        return state;
      }
      return {
        ...state,
        status: "Calibrated" as const,
        plantedDetections: state.plantedDetections + 1,
      };
    },
    InstrumentActivated: (state) => {
      if (state._tag === "Empty") {
        return state;
      }
      return {
        ...state,
        status: "Active" as const,
      };
    },
    BlockedCounterRecorded: (state) => {
      if (state._tag === "Empty") {
        return state;
      }
      return {
        ...state,
        blockedCount: state.blockedCount + 1,
      };
    },
    InstrumentInvalidated: (state, event) => {
      if (state._tag === "Empty") {
        return state;
      }
      return {
        ...state,
        status: "Invalidated" as const,
        plantedMisses: state.plantedMisses + 1,
        dependentFindingsAtRisk: event.dependentFindingsCount,
      };
    },
    InstrumentSuperseded: (state, event) => {
      if (state._tag === "Empty") {
        return state;
      }
      return {
        ...state,
        status: "Superseded" as const,
        version: event.replacementVersion,
      };
    },
  },
}) {}

export const InstrumentModel = Domain.Model("InstrumentModel", {
  aggregates: [Instrument],
});
