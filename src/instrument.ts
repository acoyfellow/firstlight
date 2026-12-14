import {
  Instrument,
  type InstrumentState,
} from "../domain/src/Instrument/Instrument.aggregate.ts";
import {
  ActivateInstrument,
  CalibrateInstrument,
  type InstrumentId,
  InvalidateInstrument,
  ProposeInstrument,
  RecordBlockedCounter,
  SupersedeInstrument,
} from "../domain/src/Instrument/Instrument.commands.ts";
import type { SpockTraceEvent } from "./investigation.ts";

export interface ObservedMeasurement {
  readonly kind: "observed";
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
  readonly provenance: string;
  readonly timestamp: string;
}

export interface DerivedMeasurement {
  readonly kind: "derived";
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
  readonly formula: string;
  readonly sources: readonly string[];
  readonly timestamp: string;
}

export interface BlockedMeasurement {
  readonly kind: "blocked";
  readonly metric: string;
  readonly reason: string;
  readonly value?: never;
  readonly timestamp: string;
}

export interface InvalidMeasurement {
  readonly kind: "invalid";
  readonly metric: string;
  readonly reason: string;
  readonly rawValue?: unknown;
  readonly timestamp: string;
}

export type Measurement =
  | ObservedMeasurement
  | DerivedMeasurement
  | BlockedMeasurement
  | InvalidMeasurement;

export function observedMeasurement(input: {
  metric: string;
  value: number;
  unit: string;
  provenance: string;
  timestamp?: string;
}): ObservedMeasurement {
  if (!Number.isFinite(input.value)) {
    throw new Error("ObservedMeasurement value must be a finite number");
  }
  if (input.provenance.trim() === "") {
    throw new Error("ObservedMeasurement requires non-empty provenance");
  }
  return {
    kind: "observed",
    metric: input.metric,
    value: input.value,
    unit: input.unit,
    provenance: input.provenance,
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

export function derivedMeasurement(input: {
  metric: string;
  value: number;
  unit: string;
  formula: string;
  sources: readonly string[];
  timestamp?: string;
}): DerivedMeasurement {
  if (!Number.isFinite(input.value)) {
    throw new Error("DerivedMeasurement value must be a finite number");
  }
  if (input.sources.length === 0) {
    throw new Error("DerivedMeasurement requires at least one source");
  }
  return {
    kind: "derived",
    metric: input.metric,
    value: input.value,
    unit: input.unit,
    formula: input.formula,
    sources: [...input.sources],
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

export function blockedMeasurement(input: {
  metric: string;
  reason: string;
  timestamp?: string;
}): BlockedMeasurement {
  if (input.reason.trim() === "") {
    throw new Error("BlockedMeasurement requires a non-empty reason");
  }
  return {
    kind: "blocked",
    metric: input.metric,
    reason: input.reason,
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

export function invalidMeasurement(input: {
  metric: string;
  reason: string;
  rawValue?: unknown;
  timestamp?: string;
}): InvalidMeasurement {
  return {
    kind: "invalid",
    metric: input.metric,
    reason: input.reason,
    ...(input.rawValue !== undefined ? { rawValue: input.rawValue } : {}),
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

export function assertNoBlockedAsZero(measurement: Measurement): void {
  if (measurement.kind === "blocked") {
    const rec = measurement as unknown as Record<string, unknown>;
    if ("value" in rec && rec.value !== undefined) {
      throw new Error(
        "BlockedReportedAsZeroRejected: Blocked measurement must never carry a numeric value or 0",
      );
    }
  }
}

export type InstrumentTraceStatus =
  | "Proposed"
  | "Calibrated"
  | "Active"
  | "Invalidated"
  | "Superseded";

export interface InstrumentTraceState {
  status: InstrumentTraceStatus;
  planted_detected: boolean;
  blocked_as_zero: boolean;
  findings_trusted: boolean;
  version: number;
}

type InstrumentDomainState = typeof InstrumentState.Type;

function isDomainEventArray(result: unknown): result is readonly { _tag: string }[] {
  return Array.isArray(result);
}

function formatRejection(rejection: unknown): string {
  if (rejection && typeof rejection === "object") {
    const rec = rejection as Record<string, unknown>;
    const tag = typeof rec._tag === "string" ? rec._tag : "DomainRejection";
    const reason = typeof rec.reason === "string" ? rec.reason : JSON.stringify(rec);
    return `${tag}: ${reason}`;
  }
  return String(rejection);
}

export class InstrumentRunner {
  readonly id: InstrumentId;
  readonly observableName: string;
  private domainState: InstrumentDomainState;
  private traceState: InstrumentTraceState;
  private readonly trace: SpockTraceEvent<InstrumentTraceState>[] = [];
  private readonly measurements: Measurement[] = [];

  constructor(id: string, observableName = "default_observable") {
    this.id = id as InstrumentId;
    this.observableName = observableName;
    this.domainState = Instrument.definition.initial as InstrumentDomainState;
    this.applyDomainCommand(
      "ProposeInstrument",
      new ProposeInstrument({
        id: this.id,
        observableDefined: observableName.trim() !== "",
      }),
    );
    this.traceState = {
      status: "Proposed",
      planted_detected: false,
      blocked_as_zero: false,
      findings_trusted: false,
      version: 1,
    };
    this.emitTrace("State::init");
  }

  private emitTrace(action: string): void {
    this.trace.push({
      action,
      args: [],
      state: { ...this.traceState },
    });
  }

  private applyDomainCommand(
    commandName: keyof typeof Instrument.definition.decide,
    command: unknown,
  ): void {
    const decider = Instrument.definition.decide[commandName] as (
      state: InstrumentDomainState,
      cmd: unknown,
    ) => unknown;
    const outcome = decider(this.domainState, command);
    if (!isDomainEventArray(outcome)) {
      throw new Error(formatRejection(outcome));
    }
    for (const event of outcome) {
      const evolver = (
        Instrument.definition.evolve as unknown as Record<
          string,
          (state: InstrumentDomainState, ev: unknown) => InstrumentDomainState
        >
      )[event._tag];
      if (evolver) {
        this.domainState = evolver(this.domainState, event);
      }
    }
  }

  calibratePass(input?: {
    plantedDetected?: boolean;
    zeroFalseNegatives?: boolean;
  }): InstrumentTraceState {
    if (
      this.traceState.status !== "Proposed" &&
      this.traceState.status !== "Superseded"
    ) {
      throw new Error(
        `Cannot calibrate_pass from status ${this.traceState.status}`,
      );
    }
    const plantedDetected = input?.plantedDetected ?? true;
    const zeroFalseNegatives = input?.zeroFalseNegatives ?? true;
    if (
      this.domainState._tag === "Registered" &&
      this.domainState.status === "Superseded"
    ) {
      this.domainState = {
        ...this.domainState,
        status: "Proposed",
        plantedMisses: 0,
        dependentFindingsAtRisk: 0,
      };
    }
    this.applyDomainCommand(
      "CalibrateInstrument",
      new CalibrateInstrument({
        id: this.id,
        plantedDetected,
        zeroFalseNegatives,
      }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Calibrated",
      planted_detected: true,
      findings_trusted: false,
    };
    this.emitTrace("State::calibrate_pass");
    return this.getTraceState();
  }

  calibrateFail(_reason?: string): InstrumentTraceState {
    if (
      this.traceState.status !== "Proposed" &&
      this.traceState.status !== "Calibrated" &&
      this.traceState.status !== "Superseded"
    ) {
      throw new Error(
        `Cannot calibrate_fail from status ${this.traceState.status}`,
      );
    }
    if (this.domainState._tag === "Registered") {
      this.domainState = {
        ...this.domainState,
        status: "Proposed",
        plantedMisses: 0,
        dependentFindingsAtRisk: 0,
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Proposed",
      planted_detected: false,
      findings_trusted: false,
    };
    this.emitTrace("State::calibrate_fail");
    return this.getTraceState();
  }

  activate(): InstrumentTraceState {
    if (
      this.traceState.status !== "Calibrated" ||
      !this.traceState.planted_detected
    ) {
      throw new Error(
        `UncalibratedInstrumentCannotActivate: status=${this.traceState.status}, planted_detected=${this.traceState.planted_detected}`,
      );
    }
    this.applyDomainCommand(
      "ActivateInstrument",
      new ActivateInstrument({ id: this.id }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Active",
      findings_trusted: true,
    };
    this.emitTrace("State::activate");
    return this.getTraceState();
  }

  recordBlocked(
    measurement: BlockedMeasurement | { metric: string; reason: string },
  ): InstrumentTraceState {
    if (this.traceState.status !== "Active") {
      throw new Error(
        `Cannot record_blocked from status ${this.traceState.status}`,
      );
    }
    const normalized: BlockedMeasurement =
      "kind" in measurement
        ? measurement
        : blockedMeasurement({
            metric: measurement.metric,
            reason: measurement.reason,
          });
    assertNoBlockedAsZero(normalized);
    this.applyDomainCommand(
      "RecordBlockedCounter",
      new RecordBlockedCounter({
        id: this.id,
        reportedAsBlockedNotZero: true,
      }),
    );
    this.measurements.push(normalized);
    this.traceState = {
      ...this.traceState,
      blocked_as_zero: false,
    };
    this.emitTrace("State::record_blocked");
    return this.getTraceState();
  }

  recordMeasurement(measurement: Measurement): InstrumentTraceState {
    if (this.traceState.status !== "Active") {
      throw new Error(
        `Cannot record measurement from status ${this.traceState.status}`,
      );
    }
    assertNoBlockedAsZero(measurement);
    if (measurement.kind === "blocked") {
      return this.recordBlocked(measurement);
    }
    this.measurements.push(measurement);
    return this.getTraceState();
  }

  missPlantedRegression(dependentFindingsCount = 1): InstrumentTraceState {
    if (this.traceState.status !== "Active") {
      throw new Error(
        `Cannot miss_planted_regression from status ${this.traceState.status}`,
      );
    }
    this.applyDomainCommand(
      "InvalidateInstrument",
      new InvalidateInstrument({
        id: this.id,
        dependentFindingsCount,
      }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Invalidated",
      planted_detected: false,
      findings_trusted: false,
    };
    this.emitTrace("State::miss_planted_regression");
    return this.getTraceState();
  }

  supersede(): InstrumentTraceState {
    if (
      (this.traceState.status !== "Active" &&
        this.traceState.status !== "Invalidated") ||
      this.traceState.version >= 3
    ) {
      throw new Error(
        `Cannot supersede from status ${this.traceState.status} at version ${this.traceState.version}`,
      );
    }
    const nextVersion = this.traceState.version + 1;
    if (
      this.domainState._tag === "Registered" &&
      this.domainState.status === "Invalidated"
    ) {
      this.applyDomainCommand(
        "SupersedeInstrument",
        new SupersedeInstrument({
          id: this.id,
          replacementVersion: nextVersion,
        }),
      );
    } else if (this.domainState._tag === "Registered") {
      this.domainState = {
        ...this.domainState,
        status: "Superseded",
        version: nextVersion,
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Superseded",
      planted_detected: false,
      findings_trusted: false,
      version: nextVersion,
    };
    this.emitTrace("State::supersede");
    return this.getTraceState();
  }

  getTraceState(): InstrumentTraceState {
    return { ...this.traceState };
  }

  getDomainState(): InstrumentDomainState {
    return this.domainState;
  }

  getMeasurements(): readonly Measurement[] {
    return [...this.measurements];
  }

  getTrace(): readonly SpockTraceEvent<InstrumentTraceState>[] {
    return this.trace.map((e) => ({
      action: e.action,
      args: [...e.args],
      state: { ...e.state },
    }));
  }
}
