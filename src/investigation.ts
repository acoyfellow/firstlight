import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  Investigation,
  type InvestigationState,
} from "../domain/src/Investigation/Investigation.aggregate.ts";
import {
  FreezeBaseline,
  type InvestigationId,
  OpenInvestigation,
  RecordHypothesis,
  RecordNegativeResult,
  ResolveInvestigation,
} from "../domain/src/Investigation/Investigation.commands.ts";

export interface SpockTraceEvent<TState> {
  action: string | null;
  args: unknown[];
  state: TState;
}

export interface ReceiptRecord {
  timestamp: string;
  entityId: string;
  action: string;
  provenance?: string;
  details: Record<string, unknown>;
}

export type InvestigationPhase =
  | "Draft"
  | "Specified"
  | "BaselineFrozen"
  | "Investigating"
  | "Resolved"
  | "Refuted";

export interface InvestigationTraceState {
  phase: InvestigationPhase;
  has_provenance: boolean;
  baseline_rounds: number;
  hypotheses: number;
  negative_findings: number;
  evidence: number;
}

export interface InvestigationSpecInput {
  question: string;
  subjectRev: string;
  budgetLimitCents: number;
  falsificationCriteria: string;
}

export interface BaselineInput {
  rounds: number;
  provenance: string;
  summary?: Record<string, unknown>;
}

export interface HypothesisInput {
  statement: string;
  falsifiable: boolean;
  mechanism?: string;
}

export interface EvidenceInput {
  summary: string;
  provenance: string;
  artifactPath?: string;
}

export interface NegativeFindingInput {
  summary: string;
  provenance: string;
  evidenceCountDelta?: number;
}

type InvestigationDomainState = typeof InvestigationState.Type;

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

export class InvestigationRunner {
  readonly id: InvestigationId;
  private domainState: InvestigationDomainState;
  private traceState: InvestigationTraceState;
  private readonly trace: SpockTraceEvent<InvestigationTraceState>[] = [];
  private readonly receipts: ReceiptRecord[] = [];
  private readonly receiptPath?: string;
  private readonly hypothesesList: HypothesisInput[] = [];
  private readonly evidenceList: EvidenceInput[] = [];
  private readonly negativeFindingsList: NegativeFindingInput[] = [];
  private baselineInfo?: BaselineInput;
  private specInfo?: InvestigationSpecInput;

  constructor(id: string, options?: { receiptPath?: string }) {
    this.id = id as InvestigationId;
    this.receiptPath = options?.receiptPath;
    this.domainState = Investigation.definition.initial as InvestigationDomainState;
    this.traceState = {
      phase: "Draft",
      has_provenance: false,
      baseline_rounds: 0,
      hypotheses: 0,
      negative_findings: 0,
      evidence: 0,
    };
    this.emitTrace("State::init");
    this.logReceipt("State::init", { phase: this.traceState.phase });
  }

  private emitTrace(action: string): void {
    this.trace.push({
      action,
      args: [],
      state: { ...this.traceState },
    });
  }

  private logReceipt(
    action: string,
    details: Record<string, unknown>,
    provenance?: string,
  ): void {
    const record: ReceiptRecord = {
      timestamp: new Date().toISOString(),
      entityId: this.id,
      action,
      ...(provenance !== undefined ? { provenance } : {}),
      details,
    };
    this.receipts.push(record);
    if (this.receiptPath) {
      mkdirSync(dirname(this.receiptPath), { recursive: true });
      appendFileSync(this.receiptPath, `${JSON.stringify(record)}\n`, "utf8");
    }
  }

  private applyDomainCommand(
    commandName: keyof typeof Investigation.definition.decide,
    command: unknown,
  ): void {
    const decider = Investigation.definition.decide[commandName] as (
      state: InvestigationDomainState,
      cmd: unknown,
    ) => unknown;
    const outcome = decider(this.domainState, command);
    if (!isDomainEventArray(outcome)) {
      throw new Error(formatRejection(outcome));
    }
    for (const event of outcome) {
      const evolver = (
        Investigation.definition.evolve as unknown as Record<
          string,
          (state: InvestigationDomainState, ev: unknown) => InvestigationDomainState
        >
      )[event._tag];
      if (evolver) {
        this.domainState = evolver(this.domainState, event);
      }
    }
  }

  specify(input: InvestigationSpecInput): InvestigationTraceState {
    if (this.traceState.phase !== "Draft") {
      throw new Error(`Cannot specify investigation from phase ${this.traceState.phase}`);
    }
    if (input.question.trim() === "") {
      throw new Error("Investigation question must be non-empty");
    }
    const cmd = new OpenInvestigation({
      id: this.id,
      subjectRev: input.subjectRev,
      budgetLimitCents: input.budgetLimitCents,
      falsificationCriteriaPresent: input.falsificationCriteria.trim() !== "",
    });
    this.applyDomainCommand("OpenInvestigation", cmd);
    this.specInfo = { ...input };
    this.traceState = {
      ...this.traceState,
      phase: "Specified",
    };
    this.emitTrace("State::specify");
    this.logReceipt("State::specify", {
      question: input.question,
      subjectRev: input.subjectRev,
      budgetLimitCents: input.budgetLimitCents,
    });
    return this.getTraceState();
  }

  freezeBaseline(input: BaselineInput): InvestigationTraceState {
    if (this.traceState.phase !== "Specified") {
      throw new Error(
        `Cannot freeze baseline from phase ${this.traceState.phase}`,
      );
    }
    const provenanceRecorded = input.provenance.trim() !== "";
    const cmd = new FreezeBaseline({
      id: this.id,
      baselineSamples: input.rounds,
      provenanceRecorded,
    });
    this.applyDomainCommand("FreezeBaseline", cmd);
    this.baselineInfo = { ...input };
    this.traceState = {
      ...this.traceState,
      phase: "BaselineFrozen",
      has_provenance: true,
      baseline_rounds: 7,
    };
    this.emitTrace("State::freeze_baseline");
    this.logReceipt(
      "State::freeze_baseline",
      {
        rounds: input.rounds,
        summary: input.summary ?? {},
      },
      input.provenance,
    );
    return this.getTraceState();
  }

  addHypothesis(input: HypothesisInput): InvestigationTraceState {
    if (
      this.traceState.phase !== "BaselineFrozen" &&
      this.traceState.phase !== "Investigating"
    ) {
      throw new Error(
        `Cannot add hypothesis from phase ${this.traceState.phase}`,
      );
    }
    if (this.traceState.hypotheses >= 3) {
      throw new Error("Hypothesis trace cap (3) reached");
    }
    const cmd = new RecordHypothesis({
      id: this.id,
      falsifiable: input.falsifiable,
    });
    this.applyDomainCommand("RecordHypothesis", cmd);
    this.hypothesesList.push({ ...input });
    this.traceState = {
      ...this.traceState,
      phase: "Investigating",
      hypotheses: this.traceState.hypotheses + 1,
    };
    this.emitTrace("State::add_hypothesis");
    this.logReceipt("State::add_hypothesis", {
      statement: input.statement,
      falsifiable: input.falsifiable,
      mechanism: input.mechanism ?? null,
    });
    return this.getTraceState();
  }

  recordEvidence(input: EvidenceInput): InvestigationTraceState {
    if (this.traceState.phase !== "Investigating") {
      throw new Error(
        `Cannot record evidence from phase ${this.traceState.phase}`,
      );
    }
    if (input.provenance.trim() === "") {
      throw new Error("MissingProvenance: Evidence must include provenance");
    }
    if (this.traceState.evidence >= 3) {
      throw new Error("Evidence trace cap (3) reached");
    }
    this.evidenceList.push({ ...input });
    if (this.domainState._tag === "Active") {
      this.domainState = {
        ...this.domainState,
        evidenceCount: this.domainState.evidenceCount + 1,
      };
    }
    this.traceState = {
      ...this.traceState,
      evidence: this.traceState.evidence + 1,
    };
    this.emitTrace("State::record_evidence");
    this.logReceipt(
      "State::record_evidence",
      {
        summary: input.summary,
        artifactPath: input.artifactPath ?? null,
      },
      input.provenance,
    );
    return this.getTraceState();
  }

  recordNegative(input: NegativeFindingInput): InvestigationTraceState {
    if (this.traceState.phase !== "Investigating") {
      throw new Error(
        `Cannot record negative finding from phase ${this.traceState.phase}`,
      );
    }
    if (input.provenance.trim() === "") {
      throw new Error("MissingProvenance: Negative finding must include provenance");
    }
    if (this.traceState.negative_findings >= 3) {
      throw new Error("Negative findings trace cap (3) reached");
    }
    const delta = input.evidenceCountDelta ?? 1;
    const cmd = new RecordNegativeResult({
      id: this.id,
      evidenceCountDelta: delta,
    });
    this.applyDomainCommand("RecordNegativeResult", cmd);
    this.negativeFindingsList.push({ ...input, evidenceCountDelta: delta });
    this.traceState = {
      ...this.traceState,
      negative_findings: this.traceState.negative_findings + 1,
    };
    this.emitTrace("State::record_negative");
    this.logReceipt(
      "State::record_negative",
      {
        summary: input.summary,
        evidenceCountDelta: delta,
      },
      input.provenance,
    );
    return this.getTraceState();
  }

  resolve(summary: string): InvestigationTraceState {
    if (
      this.traceState.phase !== "Investigating" ||
      !this.traceState.has_provenance ||
      this.traceState.baseline_rounds !== 7 ||
      this.traceState.hypotheses <= 0 ||
      this.traceState.evidence <= 0
    ) {
      throw new Error(
        "MissingEvidence: Resolve requires Investigating phase, provenance, 7-round baseline, hypothesis, and evidence",
      );
    }
    const cmd = new ResolveInvestigation({
      id: this.id,
      outcome: "Resolved",
    });
    this.applyDomainCommand("ResolveInvestigation", cmd);
    this.traceState = {
      ...this.traceState,
      phase: "Resolved",
    };
    this.emitTrace("State::resolve");
    this.logReceipt("State::resolve", { summary, outcome: "Resolved" });
    return this.getTraceState();
  }

  refute(summary: string): InvestigationTraceState {
    if (
      this.traceState.phase !== "Investigating" ||
      !this.traceState.has_provenance ||
      this.traceState.baseline_rounds !== 7 ||
      this.traceState.evidence <= 0
    ) {
      throw new Error(
        "MissingEvidence: Refute requires Investigating phase, provenance, 7-round baseline, and evidence",
      );
    }
    const cmd = new ResolveInvestigation({
      id: this.id,
      outcome: "Refuted",
    });
    this.applyDomainCommand("ResolveInvestigation", cmd);
    this.traceState = {
      ...this.traceState,
      phase: "Refuted",
    };
    this.emitTrace("State::refute");
    this.logReceipt("State::refute", { summary, outcome: "Refuted" });
    return this.getTraceState();
  }

  getTraceState(): InvestigationTraceState {
    return { ...this.traceState };
  }

  getDomainState(): InvestigationDomainState {
    return this.domainState;
  }

  getTrace(): readonly SpockTraceEvent<InvestigationTraceState>[] {
    return this.trace.map((e) => ({
      action: e.action,
      args: [...e.args],
      state: { ...e.state },
    }));
  }

  getReceipts(): readonly ReceiptRecord[] {
    return [...this.receipts];
  }

  getSummary(): {
    id: InvestigationId;
    spec?: InvestigationSpecInput;
    baseline?: BaselineInput;
    hypotheses: readonly HypothesisInput[];
    evidence: readonly EvidenceInput[];
    negativeFindings: readonly NegativeFindingInput[];
    state: InvestigationTraceState;
  } {
    return {
      id: this.id,
      spec: this.specInfo,
      baseline: this.baselineInfo,
      hypotheses: [...this.hypothesesList],
      evidence: [...this.evidenceList],
      negativeFindings: [...this.negativeFindingsList],
      state: this.getTraceState(),
    };
  }
}
