import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import { spawnSync } from "node:child_process";

const CALIBRATED_BRAND: unique symbol = Symbol("firstlight.calibrated");
export const GENESIS_HASH = "0".repeat(64);

export type MetricValue =
  | number
  | { readonly status: "BLOCKED" | "UNAVAILABLE"; readonly reason: string };

export interface StageDelta {
  readonly stage: string;
  readonly baselineMs: number;
  readonly candidateMs: number;
}

export interface MeasurementOutcome {
  readonly passed: boolean;
  readonly metrics: Readonly<Record<string, MetricValue>>;
  readonly stages?: readonly StageDelta[];
  readonly defectsDetected?: readonly string[];
  readonly summary: string;
}

export interface Subject {
  readonly id: string;
  readonly repoDir?: string;
  readonly sha: string;
  readonly dirty: boolean;
  readonly payload?: unknown;
}

export interface PlantedDefect {
  readonly id: string;
  readonly description: string;
  readonly mutate: (subject: Subject) => Subject;
  readonly expectDefect?: string;
}

export interface Instrument {
  readonly id: string;
  readonly sourceCode: string;
  readonly measure: (subject: Subject) => Promise<MeasurementOutcome> | MeasurementOutcome;
}

export interface CalibrationWitness {
  readonly instrumentId: string;
  readonly harnessHash: string;
  readonly blindOrder?: readonly string[];
  readonly isolatedSubprocess?: boolean;
  readonly controlPassed: boolean;
  readonly defects: readonly {
    readonly id: string;
    readonly caught: boolean;
    readonly outcomeSummary: string;
  }[];
  readonly passed: boolean;
  readonly timestamp: string;
}

export interface CalibratedInstrument {
  readonly [CALIBRATED_BRAND]: true;
  readonly instrument: Instrument;
  readonly witness: CalibrationWitness;
}

export interface AttestorKeypair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly keyId: string;
}

export interface ConservationCheck {
  readonly checked: boolean;
  readonly displacedDebt: boolean;
  readonly netRegressed: boolean;
  readonly localDeltaMs: number;
  readonly downstreamDeltaMs: number;
  readonly netDeltaMs: number;
}

export interface Claim {
  readonly seq: number;
  readonly prevHash: string;
  readonly claimId: string;
  readonly keyId: string;
  readonly instrumentId: string;
  readonly harnessHash: string;
  readonly subjectId: string;
  readonly subjectSha: string;
  readonly subjectDirty: boolean;
  readonly envFingerprint: string;
  readonly calibration: CalibrationWitness;
  readonly outcome: MeasurementOutcome;
  readonly conservation: ConservationCheck;
  readonly numericMetricsCount: number;
  readonly blockedMetrics: readonly string[];
  readonly verdict: "VERIFIED" | "REJECTED";
  readonly rejectionReasons: readonly string[];
  readonly timestamp: string;
  readonly entryHash: string;
  readonly signature: string;
}

export interface VerificationResult {
  readonly ok: boolean;
  readonly claimId: string;
  readonly reasons: readonly string[];
}

export interface SealClaimInput {
  readonly seq: number;
  readonly prevHash: string;
  readonly instrumentId: string;
  readonly harnessHash: string;
  readonly subjectId: string;
  readonly subjectSha: string;
  readonly subjectDirty: boolean;
  readonly envFingerprint: string;
  readonly calibration: CalibrationWitness;
  readonly outcome: MeasurementOutcome;
  readonly keypair: AttestorKeypair;
  readonly allowDirty?: boolean;
  readonly requireStages?: boolean;
  readonly requiredNumericMetrics?: readonly string[];
}

export function sha256(value: unknown): string {
  const text = typeof value === "string" ? value : canonicalJson(value);
  return createHash("sha256").update(text).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

export function generateAttestorKeypair(): AttestorKeypair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return {
    publicKeyPem,
    privateKeyPem,
    keyId: sha256(publicKeyPem).slice(0, 16),
  };
}

export function keyIdFromPublicPem(publicKeyPem: string): string {
  return sha256(publicKeyPem).slice(0, 16);
}

export function gitSubject(id: string, repoDir: string, payload?: unknown): Subject {
  const shaRes = spawnSync("git", ["-C", repoDir, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (shaRes.status !== 0) {
    throw new Error(`Unable to resolve git HEAD for ${repoDir}`);
  }
  const dirtyRes = spawnSync("git", ["-C", repoDir, "status", "--porcelain"], { encoding: "utf8" });
  return {
    id,
    repoDir,
    sha: shaRes.stdout.trim(),
    dirty: dirtyRes.status !== 0 || dirtyRes.stdout.trim().length > 0,
    payload,
  };
}

export function envFingerprint(): string {
  return sha256({
    platform: process.platform,
    arch: process.arch,
    runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
  }).slice(0, 16);
}

export function checkConservation(stages?: readonly StageDelta[]): ConservationCheck {
  if (!stages || stages.length < 2) {
    return {
      checked: false,
      displacedDebt: false,
      netRegressed: false,
      localDeltaMs: 0,
      downstreamDeltaMs: 0,
      netDeltaMs: 0,
    };
  }
  const deltas = stages.map((s) => s.candidateMs - s.baselineMs);
  const localDeltaMs = Number(deltas[0]!.toFixed(4));
  let downstreamDeltaMs = 0;
  for (let i = 1; i < deltas.length; i++) {
    downstreamDeltaMs += deltas[i]!;
  }
  downstreamDeltaMs = Number(downstreamDeltaMs.toFixed(4));
  const netDeltaMs = Number((localDeltaMs + downstreamDeltaMs).toFixed(4));
  const anyImproved = deltas.some((d) => d < 0);
  const anyRegressed = deltas.some((d) => d > 0);
  const netRegressed = netDeltaMs > 0;
  const displacedDebt = anyImproved && anyRegressed && netRegressed;
  return {
    checked: true,
    displacedDebt,
    netRegressed,
    localDeltaMs,
    downstreamDeltaMs,
    netDeltaMs,
  };
}

function inspectMetrics(metrics: Readonly<Record<string, MetricValue>>) {
  const blocked: string[] = [];
  let numericCount = 0;
  const nonFinite: string[] = [];
  for (const [k, v] of Object.entries(metrics)) {
    if (typeof v === "number") {
      if (Number.isFinite(v)) {
        numericCount += 1;
      } else {
        nonFinite.push(k);
      }
    } else if (typeof v === "object" && v !== null && (v.status === "BLOCKED" || v.status === "UNAVAILABLE")) {
      blocked.push(k);
    }
  }
  blocked.sort();
  return { blocked, numericCount, nonFinite };
}

export function sealClaim(input: SealClaimInput): Claim {
  const conservation = checkConservation(input.outcome.stages);
  const { blocked, numericCount, nonFinite } = inspectMetrics(input.outcome.metrics);
  const rejectionReasons: string[] = [];

  if (input.subjectDirty && !input.allowDirty) {
    rejectionReasons.push("DIRTY_SUBJECT_WORKTREE");
  }
  if (!input.calibration.passed || input.calibration.defects.length === 0) {
    rejectionReasons.push("UNCALIBRATED_INSTRUMENT");
  }
  if (!input.outcome.passed) {
    rejectionReasons.push(`INSTRUMENT_REJECTED:${input.outcome.summary}`);
  }
  if (input.requireStages && !conservation.checked) {
    rejectionReasons.push("MISSING_LIFECYCLE_STAGES");
  }
  if (conservation.displacedDebt) {
    rejectionReasons.push(
      `DISPLACED_DEBT:local=${conservation.localDeltaMs}ms,downstream=+${conservation.downstreamDeltaMs}ms,net=+${conservation.netDeltaMs}ms`,
    );
  } else if (conservation.netRegressed) {
    rejectionReasons.push(`NET_LIFECYCLE_REGRESSION:net=+${conservation.netDeltaMs}ms`);
  }
  if (numericCount === 0) {
    rejectionReasons.push("NO_NUMERIC_METRICS");
  }
  for (const k of nonFinite) {
    rejectionReasons.push(`NON_FINITE_METRIC:${k}`);
  }
  for (const reqKey of input.requiredNumericMetrics ?? []) {
    const val = input.outcome.metrics[reqKey];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      rejectionReasons.push(`REQUIRED_METRIC_UNAVAILABLE:${reqKey}`);
    }
  }

  const claimId = sha256({
    seq: input.seq,
    prevHash: input.prevHash,
    instrumentId: input.instrumentId,
    harnessHash: input.harnessHash,
    subjectId: input.subjectId,
    subjectSha: input.subjectSha,
    envFingerprint: input.envFingerprint,
  }).slice(0, 24);

  const unsignedBody = {
    seq: input.seq,
    prevHash: input.prevHash,
    claimId,
    keyId: input.keypair.keyId,
    instrumentId: input.instrumentId,
    harnessHash: input.harnessHash,
    subjectId: input.subjectId,
    subjectSha: input.subjectSha,
    subjectDirty: input.subjectDirty,
    envFingerprint: input.envFingerprint,
    calibration: input.calibration,
    outcome: input.outcome,
    conservation,
    numericMetricsCount: numericCount,
    blockedMetrics: blocked,
    verdict: (rejectionReasons.length === 0 ? "VERIFIED" : "REJECTED") as "VERIFIED" | "REJECTED",
    rejectionReasons,
    timestamp: new Date().toISOString(),
  };

  const entryHash = sha256(unsignedBody);
  const payloadToSign = Buffer.from(canonicalJson({ ...unsignedBody, entryHash }), "utf8");
  const signature = cryptoSign(null, payloadToSign, input.keypair.privateKeyPem).toString("base64");

  return {
    ...unsignedBody,
    entryHash,
    signature,
  };
}

export async function calibrate(
  instrument: Instrument,
  controlSubject: Subject,
  plantedDefects: readonly PlantedDefect[],
): Promise<CalibratedInstrument> {
  if (plantedDefects.length === 0) {
    throw new Error(`Instrument ${instrument.id} requires at least one planted defect for calibration`);
  }
  const harnessHash = sha256(instrument.sourceCode);
  const controlOutcome = await instrument.measure(controlSubject);
  const controlConservation = checkConservation(controlOutcome.stages);
  const controlMetrics = inspectMetrics(controlOutcome.metrics);
  const controlPassed =
    controlOutcome.passed &&
    !controlConservation.displacedDebt &&
    !controlConservation.netRegressed &&
    controlMetrics.numericCount > 0;

  const defects: Array<{ id: string; caught: boolean; outcomeSummary: string }> = [];
  for (const defect of plantedDefects) {
    const mutated = defect.mutate(controlSubject);
    const out = await instrument.measure(mutated);
    const cons = checkConservation(out.stages);
    const rejectedByInstrument = !out.passed || cons.displacedDebt || cons.netRegressed;
    const expectedTagMatched =
      !defect.expectDefect ||
      (out.defectsDetected?.includes(defect.expectDefect) ?? false) ||
      (defect.expectDefect === "DISPLACED_DEBT" && cons.displacedDebt);
    defects.push({
      id: defect.id,
      caught: rejectedByInstrument && expectedTagMatched,
      outcomeSummary: out.summary,
    });
  }

  const allCaught = defects.every((d) => d.caught);
  const witness: CalibrationWitness = {
    instrumentId: instrument.id,
    harnessHash,
    isolatedSubprocess: false,
    controlPassed,
    defects,
    passed: controlPassed && allCaught,
    timestamp: new Date().toISOString(),
  };

  if (!witness.passed) {
    const failed = defects.filter((d) => !d.caught).map((d) => d.id);
    throw new Error(
      `Calibration failed for ${instrument.id}: controlPassed=${controlPassed} missedDefects=[${failed.join(",")}]`,
    );
  }

  return {
    [CALIBRATED_BRAND]: true,
    instrument,
    witness,
  };
}

export async function prove(
  calibrated: CalibratedInstrument,
  subject: Subject,
  opts: {
    keypair: AttestorKeypair;
    seq?: number;
    prevHash?: string;
    allowDirty?: boolean;
    requireStages?: boolean;
    requiredNumericMetrics?: readonly string[];
    env?: string;
  },
): Promise<Claim> {
  if (!calibrated || calibrated[CALIBRATED_BRAND] !== true || !calibrated.witness.passed) {
    throw new Error("Cannot prove claim with uncalibrated instrument");
  }
  const currentHarnessHash = sha256(calibrated.instrument.sourceCode);
  if (currentHarnessHash !== calibrated.witness.harnessHash) {
    throw new Error("Instrument source changed after calibration; re-calibrate first");
  }
  const outcome = await calibrated.instrument.measure(subject);
  return sealClaim({
    seq: opts.seq ?? 1,
    prevHash: opts.prevHash ?? GENESIS_HASH,
    instrumentId: calibrated.instrument.id,
    harnessHash: currentHarnessHash,
    subjectId: subject.id,
    subjectSha: subject.sha,
    subjectDirty: subject.dirty,
    envFingerprint: opts.env ?? envFingerprint(),
    calibration: calibrated.witness,
    outcome,
    keypair: opts.keypair,
    allowDirty: opts.allowDirty,
    requireStages: opts.requireStages,
    requiredNumericMetrics: opts.requiredNumericMetrics,
  });
}

export function verifyClaimSignature(claim: Claim, publicKeyPem: string): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const { signature, entryHash, ...unsignedBody } = claim;
  const expectedKeyId = keyIdFromPublicPem(publicKeyPem);
  if (claim.keyId !== expectedKeyId) {
    reasons.push("KEY_ID_MISMATCH");
  }
  const recomputedHash = sha256(unsignedBody);
  if (entryHash !== recomputedHash) {
    reasons.push("ENTRY_HASH_TAMPERED");
  }
  try {
    const payload = Buffer.from(canonicalJson({ ...unsignedBody, entryHash }), "utf8");
    const sigOk = cryptoVerify(null, payload, publicKeyPem, Buffer.from(signature, "base64"));
    if (!sigOk) reasons.push("INVALID_ED25519_SIGNATURE");
  } catch {
    reasons.push("INVALID_ED25519_SIGNATURE");
  }
  return { ok: reasons.length === 0, reasons };
}

export function verifyClaim(
  claim: Claim,
  expected: {
    publicKeyPem: string;
    subjectSha: string;
    harnessHash?: string;
    harnessSourceCode?: string;
    allowDirty?: boolean;
    requireIsolatedSubprocess?: boolean;
  },
): VerificationResult {
  const reasons: string[] = [];
  const sig = verifyClaimSignature(claim, expected.publicKeyPem);
  reasons.push(...sig.reasons);

  if (claim.verdict !== "VERIFIED") {
    reasons.push(`CLAIM_NOT_VERIFIED:${claim.rejectionReasons.join(";") || "REJECTED"}`);
  }
  if (!claim.calibration.passed || claim.calibration.defects.length === 0) {
    reasons.push("UNCALIBRATED_INSTRUMENT");
  }
  if (claim.calibration.harnessHash !== claim.harnessHash) {
    reasons.push("CALIBRATION_HARNESS_MISMATCH");
  }
  if (expected.requireIsolatedSubprocess && claim.calibration.isolatedSubprocess !== true) {
    reasons.push("NOT_EXECUTED_IN_ISOLATED_SUBPROCESS");
  }
  if (claim.subjectSha !== expected.subjectSha) {
    reasons.push(
      `STALE_SUBJECT_SHA:claim=${claim.subjectSha.slice(0, 12)},expected=${expected.subjectSha.slice(0, 12)}`,
    );
  }
  const wantHarnessHash =
    expected.harnessHash ??
    (expected.harnessSourceCode !== undefined ? sha256(expected.harnessSourceCode) : undefined);
  if (wantHarnessHash !== undefined && claim.harnessHash !== wantHarnessHash) {
    reasons.push("STALE_HARNESS_CODE");
  }
  if (claim.subjectDirty && !expected.allowDirty) {
    reasons.push("DIRTY_SUBJECT_WORKTREE");
  }
  if (claim.conservation.displacedDebt) {
    reasons.push("DISPLACED_DEBT_VIOLATION");
  }
  if (claim.conservation.netRegressed) {
    reasons.push("NET_LIFECYCLE_REGRESSION");
  }
  if (claim.numericMetricsCount <= 0) {
    reasons.push("NO_NUMERIC_METRICS");
  }
  return {
    ok: reasons.length === 0,
    claimId: claim.claimId,
    reasons,
  };
}

export function verifyLedgerChain(
  claims: readonly Claim[],
  publicKeyPem: string,
): { ok: boolean; headHash: string; headSeq: number; reasons: readonly string[] } {
  const reasons: string[] = [];
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;
  for (const c of claims) {
    const sig = verifyClaimSignature(c, publicKeyPem);
    if (!sig.ok) {
      reasons.push(`SEQ_${c.seq}:${sig.reasons.join(",")}`);
    }
    if (c.seq !== expectedSeq) {
      reasons.push(`CHAIN_SEQ_GAP:got=${c.seq},expected=${expectedSeq}`);
    }
    if (c.prevHash !== expectedPrev) {
      reasons.push(`CHAIN_BROKEN_AT_SEQ_${c.seq}`);
    }
    expectedPrev = c.entryHash;
    expectedSeq = c.seq + 1;
  }
  return {
    ok: reasons.length === 0,
    headHash: expectedPrev,
    headSeq: claims.length,
    reasons,
  };
}

export interface InstrumentExpectation {
  readonly subjectSha: string;
  readonly harnessHash?: string;
  readonly harnessSourceCode?: string;
  readonly minPassRate?: number;
  readonly requireIsolatedSubprocess?: boolean;
}

export function evaluateLedger(
  claims: readonly Claim[],
  publicKeyPem: string,
  expectedByInstrument: Readonly<Record<string, InstrumentExpectation>>,
  opts?: { expectedHeadHash?: string },
): {
  graduated: boolean;
  chainOk: boolean;
  chainReasons: readonly string[];
  headHash: string;
  verifiedCount: number;
  totalRequired: number;
  results: readonly VerificationResult[];
} {
  const chain = verifyLedgerChain(claims, publicKeyPem);
  const chainReasons = [...chain.reasons];
  if (opts?.expectedHeadHash && chain.headHash !== opts.expectedHeadHash) {
    chainReasons.push("LEDGER_TAIL_MISMATCH");
  }
  const chainOk = chainReasons.length === 0;

  const results: VerificationResult[] = [];
  const requiredIds = Object.keys(expectedByInstrument);
  for (const id of requiredIds) {
    const exp = expectedByInstrument[id]!;
    const wantHarnessHash =
      exp.harnessHash ?? (exp.harnessSourceCode !== undefined ? sha256(exp.harnessSourceCode) : undefined);

    const matchingAll = claims.filter(
      (c) =>
        c.instrumentId === id &&
        c.subjectSha === exp.subjectSha &&
        (wantHarnessHash === undefined || c.harnessHash === wantHarnessHash),
    );
    if (matchingAll.length === 0) {
      const anyForId = claims.filter((c) => c.instrumentId === id).at(-1);
      if (anyForId) {
        results.push(verifyClaim(anyForId, { ...exp, publicKeyPem }));
      } else {
        results.push({ ok: false, claimId: `missing:${id}`, reasons: [`MISSING_CLAIM:${id}`] });
      }
      continue;
    }

    const latest = matchingAll.at(-1)!;
    const latestCheck = verifyClaim(latest, { ...exp, publicKeyPem });
    const reasons = [...latestCheck.reasons];
    const verifiedRuns = matchingAll.filter((c) => c.verdict === "VERIFIED").length;
    const passRate = verifiedRuns / matchingAll.length;
    const minPassRate = exp.minPassRate ?? 0.8;
    if (passRate < minPassRate) {
      reasons.push(
        `PHACK_PASS_RATE_TOO_LOW:${verifiedRuns}/${matchingAll.length}=${(passRate * 100).toFixed(1)}%<${(minPassRate * 100).toFixed(0)}%`,
      );
    }
    if (!chainOk) {
      reasons.push("LEDGER_CHAIN_INVALID");
    }
    results.push({
      ok: reasons.length === 0,
      claimId: latest.claimId,
      reasons,
    });
  }

  const verifiedCount = results.filter((r) => r.ok).length;
  return {
    graduated: chainOk && requiredIds.length > 0 && verifiedCount === requiredIds.length,
    chainOk,
    chainReasons,
    headHash: chain.headHash,
    verifiedCount,
    totalRequired: requiredIds.length,
    results,
  };
}
