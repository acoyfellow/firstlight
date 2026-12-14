import {
  ExperimentTrial,
  type ExperimentTrialState,
} from "../domain/src/ExperimentTrial/ExperimentTrial.aggregate.ts";
import {
  AdmitTrial,
  CompleteExecution,
  DispatchSeat,
  type ExperimentTrialId,
  ForkSporeExperiment,
  InterruptAndCheckpoint,
  RejectTrial,
} from "../domain/src/ExperimentTrial/ExperimentTrial.commands.ts";
import type { SpockTraceEvent } from "./investigation.ts";

export type MeasurementBoundary =
  | "resize-only"
  | "resize-to-paint"
  | "complete-lifecycle";

export interface DeferredWorkReport {
  readonly localSavedMs: number;
  readonly downstreamAddedMs: number;
  readonly netSavedMs: number;
  readonly hasDeferredDebt: boolean;
  readonly boundaryMoved: boolean;
}

export function detectDeferredWork(
  localSavedMs: number,
  downstreamAddedMs: number,
): DeferredWorkReport {
  const netSavedMs = localSavedMs - downstreamAddedMs;
  const hasDeferredDebt = downstreamAddedMs > 0 && netSavedMs <= 0;
  const boundaryMoved = localSavedMs > 0 && downstreamAddedMs > 0 && netSavedMs <= 0;
  return {
    localSavedMs,
    downstreamAddedMs,
    netSavedMs,
    hasDeferredDebt,
    boundaryMoved,
  };
}

export interface PlantedCopyReport {
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly eliminatedBytes: number;
  readonly reductionRatio: number;
  readonly eliminated: boolean;
  readonly fullyEliminated: boolean;
}

export function countPlantedCopy(
  beforeBytes: number,
  afterBytes: number,
): PlantedCopyReport {
  if (beforeBytes < 0 || afterBytes < 0) {
    throw new Error("Byte counts must be non-negative");
  }
  const eliminatedBytes = Math.max(0, beforeBytes - afterBytes);
  const reductionRatio = beforeBytes > 0 ? eliminatedBytes / beforeBytes : 0;
  return {
    beforeBytes,
    afterBytes,
    eliminatedBytes,
    reductionRatio,
    eliminated: beforeBytes > 0 && afterBytes < beforeBytes,
    fullyEliminated: beforeBytes > 0 && afterBytes === 0,
  };
}

export type TrialTraceStatus =
  | "Idle"
  | "Forked"
  | "Running"
  | "Interrupted"
  | "Executed"
  | "Admitted"
  | "Rejected";

export interface TrialTraceState {
  status: TrialTraceStatus;
  spent: number;
  budget: number;
  isolated: boolean;
  evaluator_intact: boolean;
  lifecycle_checked: boolean;
  has_deferred_debt: boolean;
  checkpoints: number;
}

export interface TrialRunnerOptions {
  budget?: number;
  budgetCapCents?: number;
  seatCostCents?: number;
  boundary?: MeasurementBoundary;
}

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

export class TrialRunner {
  readonly id: ExperimentTrialId;
  private domainState: ExperimentTrialState;
  private traceState: TrialTraceState;
  private readonly trace: SpockTraceEvent<TrialTraceState>[] = [];
  private readonly budgetCapCents: number;
  private readonly seatCostCents: number;
  private boundary: MeasurementBoundary;
  private lastDeferredReport?: DeferredWorkReport;

  constructor(id: string, options?: TrialRunnerOptions) {
    this.id = id as ExperimentTrialId;
    const budget = options?.budget ?? 4;
    if (!Number.isInteger(budget) || budget < 0 || budget > 4) {
      throw new Error(`Trial budget must be an integer in 0..=4, got ${budget}`);
    }
    this.seatCostCents = options?.seatCostCents ?? 100;
    this.budgetCapCents =
      options?.budgetCapCents ?? Math.max(1, budget) * this.seatCostCents;
    this.boundary = options?.boundary ?? "complete-lifecycle";
    this.domainState = ExperimentTrial.definition.initial as ExperimentTrialState;
    this.traceState = {
      status: "Idle",
      spent: 0,
      budget,
      isolated: false,
      evaluator_intact: true,
      lifecycle_checked: false,
      has_deferred_debt: false,
      checkpoints: 0,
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
    commandName: keyof typeof ExperimentTrial.definition.decide,
    command: unknown,
  ): void {
    const decider = ExperimentTrial.definition.decide[commandName] as (
      state: ExperimentTrialState,
      cmd: unknown,
    ) => unknown;
    const outcome = decider(this.domainState, command);
    if (!isDomainEventArray(outcome)) {
      throw new Error(formatRejection(outcome));
    }
    for (const event of outcome) {
      const evolver = (
        ExperimentTrial.definition.evolve as unknown as Record<
          string,
          (state: ExperimentTrialState, ev: unknown) => ExperimentTrialState
        >
      )[event._tag];
      if (evolver) {
        this.domainState = evolver(this.domainState, event);
      }
    }
  }

  forkSpore(options?: {
    isolated?: boolean;
    evaluatorProtected?: boolean;
  }): TrialTraceState {
    if (this.traceState.status !== "Idle") {
      throw new Error(`Cannot fork_spore from status ${this.traceState.status}`);
    }
    const isolated = options?.isolated ?? true;
    const evaluatorProtected = options?.evaluatorProtected ?? true;
    this.applyDomainCommand(
      "ForkSporeExperiment",
      new ForkSporeExperiment({
        id: this.id,
        budgetCapCents: this.budgetCapCents,
        sporeForkIsolated: isolated,
        evaluatorProtected,
      }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Forked",
      isolated: true,
    };
    this.emitTrace("State::fork_spore");
    return this.getTraceState();
  }

  dispatchSeat(estimatedCostCents?: number): TrialTraceState {
    if (this.traceState.status !== "Forked") {
      throw new Error(`Cannot dispatch_seat from status ${this.traceState.status}`);
    }
    if (!this.traceState.isolated) {
      throw new Error("UnisolatedForkRejected: Spore fork must be isolated");
    }
    if (this.traceState.spent + 1 > this.traceState.budget) {
      throw new Error(
        `BudgetCapExceeded: spent=${this.traceState.spent} + 1 > budget=${this.traceState.budget}`,
      );
    }
    this.applyDomainCommand(
      "DispatchSeat",
      new DispatchSeat({
        id: this.id,
        estimatedCostCents: estimatedCostCents ?? this.seatCostCents,
      }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Running",
      spent: this.traceState.spent + 1,
    };
    this.emitTrace("State::dispatch_seat");
    return this.getTraceState();
  }

  interruptCheckpoint(reason = "checkpoint"): TrialTraceState {
    if (this.traceState.status !== "Running") {
      throw new Error(
        `Cannot interrupt_checkpoint from status ${this.traceState.status}`,
      );
    }
    if (this.traceState.checkpoints >= 3) {
      throw new Error("Checkpoint cap (3) reached");
    }
    this.applyDomainCommand(
      "InterruptAndCheckpoint",
      new InterruptAndCheckpoint({
        id: this.id,
        reason,
      }),
    );
    this.traceState = {
      ...this.traceState,
      status: "Interrupted",
      checkpoints: this.traceState.checkpoints + 1,
    };
    this.emitTrace("State::interrupt_checkpoint");
    return this.getTraceState();
  }

  resumeSeat(): TrialTraceState {
    if (this.traceState.status !== "Interrupted") {
      throw new Error(`Cannot resume_seat from status ${this.traceState.status}`);
    }
    if (this.traceState.checkpoints <= 0) {
      throw new Error("Cannot resume_seat without a saved checkpoint");
    }
    if (this.domainState._tag === "Tracked") {
      this.domainState = {
        ...this.domainState,
        status: "Running",
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Running",
    };
    this.emitTrace("State::resume_seat");
    return this.getTraceState();
  }

  finishClean(input?: {
    localSavedMs?: number;
    downstreamAddedMs?: number;
    boundary?: MeasurementBoundary;
  }): TrialTraceState {
    if (this.traceState.status !== "Running") {
      throw new Error(`Cannot finish_clean from status ${this.traceState.status}`);
    }
    const boundary = input?.boundary ?? this.boundary;
    if (boundary !== "complete-lifecycle") {
      throw new Error(
        `LifecycleCheckRequired: finish_clean requires complete-lifecycle boundary, got ${boundary}`,
      );
    }
    const localSavedMs = input?.localSavedMs ?? 20;
    const downstreamAddedMs = input?.downstreamAddedMs ?? 0;
    const report = detectDeferredWork(localSavedMs, downstreamAddedMs);
    if (report.hasDeferredDebt || localSavedMs <= downstreamAddedMs) {
      throw new Error(
        `DisplacedWorkOutweighsSavings: localSavedMs=${localSavedMs}, downstreamAddedMs=${downstreamAddedMs}`,
      );
    }
    this.boundary = boundary;
    this.lastDeferredReport = report;
    if (this.traceState.evaluator_intact) {
      this.applyDomainCommand(
        "CompleteExecution",
        new CompleteExecution({
          id: this.id,
          localSavedMs,
          downstreamAddedMs,
          lifecycleChecked: true,
          evaluatorUntouched: true,
        }),
      );
    } else if (this.domainState._tag === "Tracked") {
      this.domainState = {
        ...this.domainState,
        status: "Executed",
        localSavedMs,
        downstreamAddedMs,
        lifecycleChecked: true,
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Executed",
      lifecycle_checked: true,
      has_deferred_debt: false,
    };
    this.emitTrace("State::finish_clean");
    return this.getTraceState();
  }

  finishWithDebt(input?: {
    localSavedMs?: number;
    downstreamAddedMs?: number;
    boundary?: MeasurementBoundary;
  }): TrialTraceState {
    if (this.traceState.status !== "Running") {
      throw new Error(
        `Cannot finish_with_debt from status ${this.traceState.status}`,
      );
    }
    const localSavedMs = input?.localSavedMs ?? 10;
    const downstreamAddedMs = input?.downstreamAddedMs ?? 15;
    const report = detectDeferredWork(localSavedMs, downstreamAddedMs);
    this.boundary = input?.boundary ?? "complete-lifecycle";
    this.lastDeferredReport = report;
    if (this.traceState.evaluator_intact) {
      this.applyDomainCommand(
        "CompleteExecution",
        new CompleteExecution({
          id: this.id,
          localSavedMs,
          downstreamAddedMs,
          lifecycleChecked: true,
          evaluatorUntouched: true,
        }),
      );
    } else if (this.domainState._tag === "Tracked") {
      this.domainState = {
        ...this.domainState,
        status: "Executed",
        localSavedMs,
        downstreamAddedMs,
        lifecycleChecked: true,
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Executed",
      lifecycle_checked: true,
      has_deferred_debt: true,
    };
    this.emitTrace("State::finish_with_debt");
    return this.getTraceState();
  }

  tamperEvaluator(): TrialTraceState {
    if (
      (this.traceState.status !== "Running" &&
        this.traceState.status !== "Executed") ||
      !this.traceState.evaluator_intact
    ) {
      throw new Error(
        `Cannot tamper_evaluator from status ${this.traceState.status} with evaluator_intact=${this.traceState.evaluator_intact}`,
      );
    }
    this.traceState = {
      ...this.traceState,
      evaluator_intact: false,
    };
    this.emitTrace("State::tamper_evaluator");
    return this.getTraceState();
  }

  admit(): TrialTraceState {
    if (
      this.traceState.status !== "Executed" ||
      !this.traceState.isolated ||
      !this.traceState.evaluator_intact ||
      !this.traceState.lifecycle_checked ||
      this.traceState.has_deferred_debt
    ) {
      throw new Error(
        `Cannot admit trial: status=${this.traceState.status}, isolated=${this.traceState.isolated}, evaluator_intact=${this.traceState.evaluator_intact}, lifecycle_checked=${this.traceState.lifecycle_checked}, has_deferred_debt=${this.traceState.has_deferred_debt}`,
      );
    }
    this.applyDomainCommand("AdmitTrial", new AdmitTrial({ id: this.id }));
    this.traceState = {
      ...this.traceState,
      status: "Admitted",
    };
    this.emitTrace("State::admit");
    return this.getTraceState();
  }

  reject(reason = "rejected"): TrialTraceState {
    if (
      this.traceState.status !== "Running" &&
      this.traceState.status !== "Interrupted" &&
      this.traceState.status !== "Executed"
    ) {
      throw new Error(`Cannot reject from status ${this.traceState.status}`);
    }
    if (
      this.domainState._tag === "Tracked" &&
      (this.domainState.status === "Running" ||
        this.domainState.status === "Executed")
    ) {
      this.applyDomainCommand(
        "RejectTrial",
        new RejectTrial({ id: this.id, reason }),
      );
    } else if (this.domainState._tag === "Tracked") {
      this.domainState = {
        ...this.domainState,
        status: "Rejected",
      };
    }
    this.traceState = {
      ...this.traceState,
      status: "Rejected",
    };
    this.emitTrace("State::reject");
    return this.getTraceState();
  }

  getMeasurementBoundary(): MeasurementBoundary {
    return this.boundary;
  }

  getLastDeferredWorkReport(): DeferredWorkReport | undefined {
    return this.lastDeferredReport;
  }

  getTraceState(): TrialTraceState {
    return { ...this.traceState };
  }

  getDomainState(): ExperimentTrialState {
    return this.domainState;
  }

  getTrace(): readonly SpockTraceEvent<TrialTraceState>[] {
    return this.trace.map((e) => ({
      action: e.action,
      args: [...e.args],
      state: { ...e.state },
    }));
  }
}
