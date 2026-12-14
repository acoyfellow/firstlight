import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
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

export const InstrumentId = Schema.String.pipe(Schema.brand("InstrumentId"));
export type InstrumentId = typeof InstrumentId.Type;

export class InstrumentProposed extends Domain.Event("InstrumentProposed", {
  id: InstrumentId,
  version: Schema.Int,
}) {}

export class InstrumentCalibrated extends Domain.Event("InstrumentCalibrated", {
  id: InstrumentId,
}) {}

export class InstrumentActivated extends Domain.Event("InstrumentActivated", {
  id: InstrumentId,
}) {}

export class BlockedCounterRecorded extends Domain.Event(
  "BlockedCounterRecorded",
  {
    id: InstrumentId,
  },
) {}

export class InstrumentInvalidated extends Domain.Event(
  "InstrumentInvalidated",
  {
    id: InstrumentId,
    dependentFindingsCount: Schema.Int,
  },
) {}

export class InstrumentSuperseded extends Domain.Event("InstrumentSuperseded", {
  id: InstrumentId,
  replacementVersion: Schema.Int,
}) {}

export class ProposeInstrument extends Domain.Command("ProposeInstrument", {
  input: {
    id: InstrumentId,
    observableDefined: Schema.Boolean,
  },
  events: [InstrumentProposed],
  rejects: [InstrumentAlreadyRegistered, ObservableNotDefined],
}) {}

export class CalibrateInstrument extends Domain.Command("CalibrateInstrument", {
  input: {
    id: InstrumentId,
    plantedDetected: Schema.Boolean,
    zeroFalseNegatives: Schema.Boolean,
  },
  events: [InstrumentCalibrated],
  rejects: [InstrumentNotRegistered, InvalidInstrumentStatus, CalibrationFailed],
}) {}

export class ActivateInstrument extends Domain.Command("ActivateInstrument", {
  input: {
    id: InstrumentId,
  },
  events: [InstrumentActivated],
  rejects: [InstrumentNotRegistered, UncalibratedInstrumentCannotActivate],
}) {}

export class RecordBlockedCounter extends Domain.Command(
  "RecordBlockedCounter",
  {
    input: {
      id: InstrumentId,
      reportedAsBlockedNotZero: Schema.Boolean,
    },
    events: [BlockedCounterRecorded],
    rejects: [
      InstrumentNotRegistered,
      InvalidInstrumentStatus,
      BlockedReportedAsZeroRejected,
    ],
  },
) {}

export class InvalidateInstrument extends Domain.Command(
  "InvalidateInstrument",
  {
    input: {
      id: InstrumentId,
      dependentFindingsCount: Schema.Int,
    },
    events: [InstrumentInvalidated],
    rejects: [
      InstrumentNotRegistered,
      InvalidInstrumentStatus,
      InvalidDependentFindingsCount,
    ],
  },
) {}

export class SupersedeInstrument extends Domain.Command("SupersedeInstrument", {
  input: {
    id: InstrumentId,
    replacementVersion: Schema.Int,
  },
  events: [InstrumentSuperseded],
  rejects: [
    InstrumentNotRegistered,
    InvalidInstrumentStatus,
    InvalidReplacementVersion,
  ],
}) {}
