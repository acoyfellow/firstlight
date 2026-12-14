import {
  DiscoveryLedger,
  type DiscoveryLedgerState,
} from "../domain/src/DiscoveryLedger/DiscoveryLedger.aggregate.ts";
import {
  AdvanceFrontier,
  ChallengeFinding,
  type DiscoveryLedgerId,
  GraduateMoonclimb,
  RecordProvisionalFinding,
  RecordSubstrateFix,
  ReproduceFinding,
} from "../domain/src/DiscoveryLedger/DiscoveryLedger.commands.ts";
import type { SpockTraceEvent } from "./investigation.ts";

export type FindingTraceState =
  | "None"
  | "Provisional"
  | "Refuted"
  | "Supported"
  | "Verified";

export interface DiscoveryTraceState {
  finding: FindingTraceState;
  challenged: boolean;
  reproduced_in_spore: boolean;
  dogfooded: boolean;
  workloads_2x: number;
  many_3x: boolean;
  regressed: boolean;
  substrate_fixes: number;
  graduated: boolean;
}

export interface ProvisionalFindingInput {
  title: string;
  receiptCount: number;
  dogfoodedByFirstlight?: boolean;
  provenance?: string;
}

export interface ChallengeInput {
  challenger: string;
  evidence: string;
}

export interface SporeReproductionInput {
  cleanSporeEnv: boolean;
  sporeWorldId: string;
  reproducedSpeedup?: number;
}

export interface FrontierEntry {
  workload: string;
  speedup: number;
  maxRegressionPct: number;
  vtPass: number;
  usabilityPass: number;
  timestamp: string;
}

export interface SubstrateFinding {
  component: string;
  description: string;
  reproAttached: boolean;
  timestamp: string;
}

export interface TermlabGraduationCheck {
  readonly eligible: boolean;
  readonly reasons: readonly string[];
}

export interface TermlabGraduationInput {
  finding: FindingTraceState;
  challenged: boolean;
  reproducedInSpore: boolean;
  dogfooded: boolean;
  workloads2x: number;
  many3x: boolean;
  regressed: boolean;
  maxRegressionPct: number;
  vtPass: number;
  usabilityPass: number;
}

export function checkTermlabGraduation(
  input: TermlabGraduationInput,
): TermlabGraduationCheck {
  const reasons: string[] = [];
  if (input.finding !== "Verified") {
    reasons.push(`Finding must be Verified, got ${input.finding}`);
  }
  if (!input.challenged) {
    reasons.push("Independent challenge is required");
  }
  if (!input.reproducedInSpore) {
    reasons.push("Clean-room Spore reproduction is required");
  }
  if (!input.dogfooded) {
    reasons.push("Discovery must be dogfooded by Firstlight");
  }
  if (input.workloads2x < 4) {
    reasons.push(`Requires 4 workloads at >=2x, got ${input.workloads2x}`);
  }
  if (!input.many3x) {
    reasons.push("Requires many workloads at >=3x");
  }
  if (input.regressed) {
    reasons.push("Active frontier regression blocks graduation");
  }
  if (input.maxRegressionPct > 5) {
    reasons.push(
      `Max regression ${input.maxRegressionPct}% exceeds 5% threshold`,
    );
  }
  if (input.vtPass !== 18) {
    reasons.push(`VT correctness requires 18/18, got ${input.vtPass}/18`);
  }
  if (input.usabilityPass !== 10) {
    reasons.push(
      `Usability requires 10/10, got ${input.usabilityPass}/10`,
    );
  }
  return {
    eligible: reasons.length === 0,
    reasons,
  };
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

export class DiscoveryLedgerRunner {
  readonly id: DiscoveryLedgerId;
  private domainState: DiscoveryLedgerState;
  private traceState: DiscoveryTraceState;
  private readonly trace: SpockTraceEvent<DiscoveryTraceState>[] = [];
  private readonly frontierEntries: FrontierEntry[] = [];
  private readonly substrateFindings: SubstrateFinding[] = [];
  private readonly challenges: Array<ChallengeInput & { outcome: "Supported" | "Refuted" }> = [];
  private currentFinding?: ProvisionalFindingInput;
  private lastReproduction?: SporeReproductionInput;
  private maxRegressionPct = 0;
  private vtPass = 18;
  private usabilityPass = 10;

  constructor(id: string) {
    this.id = id as DiscoveryLedgerId;
    this.domainState = DiscoveryLedger.definition.initial as DiscoveryLedgerState;
    this.traceState = {
      finding: "None",
      challenged: false,
      reproduced_in_spore: false,
      dogfooded: false,
      workloads_2x: 0,
      many_3x: false,
      regressed: false,
      substrate_fixes: 0,
      graduated: false,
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
    commandName: keyof typeof DiscoveryLedger.definition.decide,
    command: unknown,
  ): void {
    const decider = DiscoveryLedger.definition.decide[commandName] as (
      state: DiscoveryLedgerState,
      cmd: unknown,
    ) => unknown;
    const outcome = decider(this.domainState, command);
    if (!isDomainEventArray(outcome)) {
      throw new Error(formatRejection(outcome));
    }
    for (const event of outcome) {
      const evolver = (
        DiscoveryLedger.definition.evolve as unknown as Record<
          string,
          (state: DiscoveryLedgerState, ev: unknown) => DiscoveryLedgerState
        >
      )[event._tag];
      if (evolver) {
        this.domainState = evolver(this.domainState, event);
      }
    }
  }

  proposeFinding(input: ProvisionalFindingInput): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot propose finding after graduation");
    }
    if (
      this.traceState.finding !== "None" &&
      this.traceState.finding !== "Refuted"
    ) {
      throw new Error(
        `Cannot propose_finding from finding state ${this.traceState.finding}`,
      );
    }
    if (this.traceState.finding === "Refuted") {
      this.domainState = DiscoveryLedger.definition.initial as DiscoveryLedgerState;
    }
    this.applyDomainCommand(
      "RecordProvisionalFinding",
      new RecordProvisionalFinding({
        id: this.id,
        receiptCount: input.receiptCount,
        dogfoodedByFirstlight: input.dogfoodedByFirstlight ?? true,
      }),
    );
    this.currentFinding = { ...input };
    this.traceState = {
      ...this.traceState,
      finding: "Provisional",
      challenged: false,
      reproduced_in_spore: false,
    };
    this.emitTrace("State::propose_finding");
    return this.getTraceState();
  }

  challengeRefute(input: ChallengeInput): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot challenge after graduation");
    }
    if (
      this.traceState.finding !== "Provisional" &&
      this.traceState.finding !== "Supported"
    ) {
      throw new Error(
        `Cannot challenge_refute from finding state ${this.traceState.finding}`,
      );
    }
    if (
      this.domainState._tag === "Active" &&
      this.domainState.findingStatus === "Provisional"
    ) {
      this.applyDomainCommand(
        "ChallengeFinding",
        new ChallengeFinding({
          id: this.id,
          outcome: "Refuted",
        }),
      );
    } else if (this.domainState._tag === "Active") {
      this.domainState = {
        ...this.domainState,
        findingStatus: "Refuted",
        challengeCount: this.domainState.challengeCount + 1,
      };
    }
    this.challenges.push({ ...input, outcome: "Refuted" });
    this.traceState = {
      ...this.traceState,
      finding: "Refuted",
      challenged: true,
      reproduced_in_spore: false,
    };
    this.emitTrace("State::challenge_refute");
    return this.getTraceState();
  }

  challengeSupport(input: ChallengeInput): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot challenge after graduation");
    }
    if (this.traceState.finding !== "Provisional") {
      throw new Error(
        `Cannot challenge_support from finding state ${this.traceState.finding}`,
      );
    }
    this.applyDomainCommand(
      "ChallengeFinding",
      new ChallengeFinding({
        id: this.id,
        outcome: "Supported",
      }),
    );
    this.challenges.push({ ...input, outcome: "Supported" });
    this.traceState = {
      ...this.traceState,
      finding: "Supported",
      challenged: true,
    };
    this.emitTrace("State::challenge_support");
    return this.getTraceState();
  }

  reproduceSpore(input: SporeReproductionInput): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot reproduce after graduation");
    }
    if (this.traceState.finding !== "Supported" || !this.traceState.challenged) {
      throw new Error(
        `Cannot reproduce_spore from finding state ${this.traceState.finding} (challenged=${this.traceState.challenged})`,
      );
    }
    this.applyDomainCommand(
      "ReproduceFinding",
      new ReproduceFinding({
        id: this.id,
        cleanSporeEnv: input.cleanSporeEnv,
      }),
    );
    this.lastReproduction = { ...input };
    this.traceState = {
      ...this.traceState,
      finding: "Verified",
      reproduced_in_spore: true,
    };
    this.emitTrace("State::reproduce_spore");
    return this.getTraceState();
  }

  recordFrontierGain(input?: {
    workload?: string;
    speedup?: number;
    maxRegressionPct?: number;
    vtPass?: number;
    usabilityPass?: number;
  }): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot advance frontier after graduation");
    }
    const canAdvance =
      this.traceState.workloads_2x < 4 ||
      !this.traceState.many_3x ||
      this.traceState.regressed ||
      (this.traceState.finding === "Verified" && !this.traceState.dogfooded);
    if (!canAdvance) {
      throw new Error("Frontier targets already satisfied and dogfooded");
    }
    const nextWorkloads2x =
      this.traceState.workloads_2x < 4 ? this.traceState.workloads_2x + 1 : 4;
    const nextMany3x = this.traceState.many_3x || nextWorkloads2x >= 3;
    const nextDogfooded =
      this.traceState.dogfooded || this.traceState.finding === "Verified";
    const maxRegressionPct = input?.maxRegressionPct ?? 0;
    const vtPass = input?.vtPass ?? 18;
    const usabilityPass = input?.usabilityPass ?? 10;
    if (
      this.domainState._tag === "Active" &&
      this.domainState.findingStatus === "Verified"
    ) {
      this.applyDomainCommand(
        "AdvanceFrontier",
        new AdvanceFrontier({
          id: this.id,
          workloadsAt2x: nextWorkloads2x,
          manyAt3x: nextMany3x,
          maxRegressionPct,
          vtPass,
          usabilityPass,
        }),
      );
    }
    this.maxRegressionPct = maxRegressionPct;
    this.vtPass = vtPass;
    this.usabilityPass = usabilityPass;
    this.frontierEntries.push({
      workload: input?.workload ?? `workload-${nextWorkloads2x}`,
      speedup: input?.speedup ?? (nextMany3x ? 3.0 : 2.0),
      maxRegressionPct,
      vtPass,
      usabilityPass,
      timestamp: new Date().toISOString(),
    });
    this.traceState = {
      ...this.traceState,
      workloads_2x: nextWorkloads2x,
      many_3x: nextMany3x,
      dogfooded: nextDogfooded,
      regressed: false,
    };
    this.emitTrace("State::record_frontier_gain");
    return this.getTraceState();
  }

  recordRegression(regressionPct = 10): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Cannot record regression after graduation");
    }
    if (this.traceState.regressed) {
      throw new Error("Frontier is already in regressed state");
    }
    this.maxRegressionPct = Math.max(this.maxRegressionPct, regressionPct);
    this.traceState = {
      ...this.traceState,
      regressed: true,
    };
    this.emitTrace("State::record_regression");
    return this.getTraceState();
  }

  recordSubstrateFix(input: {
    component: string;
    description: string;
    reproAttached: boolean;
  }): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error(
        "AlreadyGraduated: Cannot record substrate fix after graduation",
      );
    }
    if (this.traceState.substrate_fixes >= 3) {
      throw new Error("Substrate fixes trace cap (3) reached");
    }
    if (!input.reproAttached) {
      throw new Error(
        "MissingReproAttachment: Substrate fix requires a repro attachment",
      );
    }
    if (this.domainState._tag === "Active") {
      this.applyDomainCommand(
        "RecordSubstrateFix",
        new RecordSubstrateFix({
          id: this.id,
          reproAttached: input.reproAttached,
        }),
      );
    }
    this.substrateFindings.push({
      component: input.component,
      description: input.description,
      reproAttached: input.reproAttached,
      timestamp: new Date().toISOString(),
    });
    this.traceState = {
      ...this.traceState,
      substrate_fixes: this.traceState.substrate_fixes + 1,
    };
    this.emitTrace("State::record_substrate_fix");
    return this.getTraceState();
  }

  checkGraduation(): TermlabGraduationCheck {
    return checkTermlabGraduation({
      finding: this.traceState.finding,
      challenged: this.traceState.challenged,
      reproducedInSpore: this.traceState.reproduced_in_spore,
      dogfooded: this.traceState.dogfooded,
      workloads2x: this.traceState.workloads_2x,
      many3x: this.traceState.many_3x,
      regressed: this.traceState.regressed,
      maxRegressionPct: this.maxRegressionPct,
      vtPass: this.vtPass,
      usabilityPass: this.usabilityPass,
    });
  }

  graduate(): DiscoveryTraceState {
    if (this.traceState.graduated) {
      throw new Error("AlreadyGraduated: Discovery has already graduated");
    }
    const check = this.checkGraduation();
    if (!check.eligible) {
      throw new Error(
        `MoonclimbThresholdsUnmet: ${check.reasons.join("; ")}`,
      );
    }
    this.applyDomainCommand(
      "GraduateMoonclimb",
      new GraduateMoonclimb({ id: this.id }),
    );
    this.traceState = {
      ...this.traceState,
      graduated: true,
    };
    this.emitTrace("State::graduate");
    return this.getTraceState();
  }

  getTraceState(): DiscoveryTraceState {
    return { ...this.traceState };
  }

  getDomainState(): DiscoveryLedgerState {
    return this.domainState;
  }

  getFrontierEntries(): readonly FrontierEntry[] {
    return [...this.frontierEntries];
  }

  getSubstrateFindings(): readonly SubstrateFinding[] {
    return [...this.substrateFindings];
  }

  getChallenges(): readonly (ChallengeInput & { outcome: "Supported" | "Refuted" })[] {
    return [...this.challenges];
  }

  getCurrentFinding(): ProvisionalFindingInput | undefined {
    return this.currentFinding;
  }

  getLastReproduction(): SporeReproductionInput | undefined {
    return this.lastReproduction;
  }

  getTrace(): readonly SpockTraceEvent<DiscoveryTraceState>[] {
    return this.trace.map((e) => ({
      action: e.action,
      args: [...e.args],
      state: { ...e.state },
    }));
  }
}
