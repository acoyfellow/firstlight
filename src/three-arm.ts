import { createHash } from "node:crypto";

export type ArmName = "base" | "treatment" | "placebo";

export interface TrialItemOutcome {
  readonly correct: boolean;
  /** True when the model hit its fixed thinking/output token cap and truncated. */
  readonly truncated?: boolean;
  readonly tokensUsed?: number;
  readonly latencyMs?: number;
}

export interface ArmSummary {
  readonly arm: ArmName;
  readonly n: number;
  readonly correct: number;
  readonly accuracy: number;
  readonly truncated: number;
  readonly truncationRate: number;
  readonly nonTruncatedN: number;
  readonly nonTruncatedAccuracy: number;
  readonly avgTokens: number;
}

export type ThreeArmVerdict =
  | "VERIFIED"
  | "PLACEBO_UNSEPARATED"
  | "TRUNCATION_CONFOUNDED"
  | "REJECTED";

export interface ThreeArmReceipt {
  readonly trialId: string;
  readonly seed: string;
  readonly alpha: number;
  readonly totalItems: number;
  readonly blindOrderHash: string;
  readonly arms: {
    readonly base: ArmSummary;
    readonly treatment: ArmSummary;
    readonly placebo: ArmSummary;
  };
  readonly stats: {
    readonly liftVsBase: number;
    readonly liftVsPlacebo: number;
    readonly nonTruncatedLiftVsBase: number;
    readonly pVsBase: number;
    readonly pVsPlacebo: number;
    readonly truncationConfounded: boolean;
  };
  readonly verdict: ThreeArmVerdict;
  readonly reason: string;
  readonly receiptHash: string;
  readonly timestamp: string;
}

export interface ThreeArmTrialOptions<TItem> {
  readonly trialId: string;
  readonly items: readonly TItem[];
  readonly evaluate: (arm: ArmName, item: TItem, index: number) => Promise<TrialItemOutcome> | TrialItemOutcome;
  /** Deterministic seed for blind interleaving order. Defaults to trialId. */
  readonly seed?: string;
  /** Significance threshold (two-sided exact McNemar). Defaults to 0.05. */
  readonly alpha?: number;
  /** Require non-truncated accuracy lift >= minNonTruncatedLift when truncation rate drops sharply. Defaults to 0.01. */
  readonly minNonTruncatedLift?: number;
}

/** Deterministic PRNG (Mulberry32) seeded from SHA-256 of seed string. */
function seededRng(seed: string): () => number {
  const digest = createHash("sha256").update(seed).digest();
  let state = digest.readUInt32BE(0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Exact two-sided McNemar p-value via binomial tail sum on discordant pairs (b, c).
 * b = treatment right & comparator wrong; c = treatment wrong & comparator right.
 */
export function mcnemarExactP(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  // Compute sum_{i=0..k} C(n, i) * 0.5^n in log space to avoid overflow for large n
  const logHalfN = -n * Math.LN2;
  let logFactN = 0;
  for (let i = 2; i <= n; i++) logFactN += Math.log(i);

  const logFact = (m: number): number => {
    let s = 0;
    for (let i = 2; i <= m; i++) s += Math.log(i);
    return s;
  };

  let tail = 0;
  for (let i = 0; i <= k; i++) {
    const logProb = logFactN - logFact(i) - logFact(n - i) + logHalfN;
    tail += Math.exp(logProb);
  }
  return Math.min(1, 2 * tail);
}

function summarizeArm(arm: ArmName, outcomes: readonly TrialItemOutcome[]): ArmSummary {
  const n = outcomes.length;
  let correct = 0;
  let truncated = 0;
  let nonTruncatedN = 0;
  let nonTruncatedCorrect = 0;
  let tokenSum = 0;

  for (const o of outcomes) {
    if (o.correct) correct++;
    if (o.truncated) {
      truncated++;
    } else {
      nonTruncatedN++;
      if (o.correct) nonTruncatedCorrect++;
    }
    tokenSum += o.tokensUsed ?? 0;
  }

  return {
    arm,
    n,
    correct,
    accuracy: n > 0 ? correct / n : 0,
    truncated,
    truncationRate: n > 0 ? truncated / n : 0,
    nonTruncatedN,
    nonTruncatedAccuracy: nonTruncatedN > 0 ? nonTruncatedCorrect / nonTruncatedN : 0,
    avgTokens: n > 0 ? tokenSum / n : 0,
  };
}

/**
 * Run a blind, interleaved 3-arm trial (`base` vs `treatment` vs `placebo`)
 * with exact paired McNemar significance tests and thinking-cap truncation audit.
 */
export async function runThreeArmTrial<TItem>(
  options: ThreeArmTrialOptions<TItem>,
): Promise<ThreeArmReceipt> {
  const { trialId, items, evaluate } = options;
  const seed = options.seed ?? trialId;
  const alpha = options.alpha ?? 0.05;
  const minNonTruncatedLift = options.minNonTruncatedLift ?? 0.01;

  // Build and shuffle all (itemIndex, arm) pairs blindly
  const schedule: { readonly idx: number; readonly arm: ArmName }[] = [];
  const armList: readonly ArmName[] = ["base", "treatment", "placebo"];
  for (let idx = 0; idx < items.length; idx++) {
    for (const arm of armList) schedule.push({ idx, arm });
  }
  const rng = seededRng(seed);
  for (let i = schedule.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = schedule[i]!;
    schedule[i] = schedule[j]!;
    schedule[j] = tmp;
  }

  const blindOrderHash = createHash("sha256")
    .update(schedule.map((s) => `${s.idx}:${s.arm}`).join(","))
    .digest("hex");

  const results: Record<ArmName, TrialItemOutcome[]> = {
    base: new Array(items.length),
    treatment: new Array(items.length),
    placebo: new Array(items.length),
  };

  for (const step of schedule) {
    results[step.arm][step.idx] = await evaluate(step.arm, items[step.idx]!, step.idx);
  }

  const base = summarizeArm("base", results.base);
  const treatment = summarizeArm("treatment", results.treatment);
  const placebo = summarizeArm("placebo", results.placebo);

  // Paired discordant counts
  let bBase = 0;
  let cBase = 0;
  let bPlacebo = 0;
  let cPlacebo = 0;
  for (let i = 0; i < items.length; i++) {
    const tOk = results.treatment[i]!.correct;
    const bOk = results.base[i]!.correct;
    const pOk = results.placebo[i]!.correct;
    if (tOk && !bOk) bBase++;
    else if (!tOk && bOk) cBase++;
    if (tOk && !pOk) bPlacebo++;
    else if (!tOk && pOk) cPlacebo++;
  }

  const pVsBase = mcnemarExactP(bBase, cBase);
  const pVsPlacebo = mcnemarExactP(bPlacebo, cPlacebo);
  const liftVsBase = treatment.accuracy - base.accuracy;
  const liftVsPlacebo = treatment.accuracy - placebo.accuracy;
  const nonTruncatedLiftVsBase = treatment.nonTruncatedAccuracy - base.nonTruncatedAccuracy;

  // Truncation-cap confounding check:
  // If base had substantial cap truncations (>=10%) and treatment cut truncations sharply,
  // but on non-truncated items treatment has no real accuracy lift, flag as confounded.
  const truncationDrop = base.truncationRate - treatment.truncationRate;
  const truncationConfounded =
    liftVsBase > 0 &&
    base.truncationRate >= 0.1 &&
    truncationDrop >= 0.08 &&
    nonTruncatedLiftVsBase < minNonTruncatedLift;

  let verdict: ThreeArmVerdict;
  let reason: string;

  if (liftVsBase <= 0 || pVsBase > alpha) {
    verdict = "REJECTED";
    reason = `Treatment did not significantly beat base (lift=${(liftVsBase * 100).toFixed(1)}%, p=${pVsBase.toFixed(4)} > ${alpha}).`;
  } else if (liftVsPlacebo <= 0 || pVsPlacebo > alpha) {
    verdict = "PLACEBO_UNSEPARATED";
    reason = `Treatment beat base (p=${pVsBase.toFixed(4)}) but failed to separate from shuffled/placebo control (lift=${(liftVsPlacebo * 100).toFixed(1)}%, p=${pVsPlacebo.toFixed(4)} > ${alpha}).`;
  } else if (truncationConfounded) {
    verdict = "TRUNCATION_CONFOUNDED";
    reason = `Apparent lift (+${(liftVsBase * 100).toFixed(1)}%) disappears on non-truncated items (${(nonTruncatedLiftVsBase * 100).toFixed(1)}%); gain is explained by fewer token-cap truncations (${(base.truncationRate * 100).toFixed(1)}% -> ${(treatment.truncationRate * 100).toFixed(1)}%).`;
  } else {
    verdict = "VERIFIED";
    reason = `Treatment beat both base (p=${pVsBase.toFixed(4)}) and placebo (p=${pVsPlacebo.toFixed(4)}) with non-truncated lift +${(nonTruncatedLiftVsBase * 100).toFixed(1)}%.`;
  }

  const timestamp = new Date().toISOString();
  const body = {
    trialId,
    seed,
    alpha,
    totalItems: items.length,
    blindOrderHash,
    arms: { base, treatment, placebo },
    stats: {
      liftVsBase,
      liftVsPlacebo,
      nonTruncatedLiftVsBase,
      pVsBase,
      pVsPlacebo,
      truncationConfounded,
    },
    verdict,
    reason,
    timestamp,
  };

  const receiptHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  return { ...body, receiptHash };
}
