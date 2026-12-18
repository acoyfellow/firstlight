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

export interface CalibrationWitness {
  readonly instrumentId: string;
  readonly harnessHash: string;
  readonly blindOrder: readonly string[];
  readonly isolateRuntime: "cloudflare-worker-loader";
  readonly globalOutbound: null;
  readonly controlPassed: boolean;
  readonly defects: readonly {
    readonly id: string;
    readonly caught: boolean;
    readonly outcomeSummary: string;
    readonly durationMs: number;
  }[];
  readonly passed: boolean;
  readonly timestamp: string;
}

export interface ConservationCheck {
  readonly checked: boolean;
  readonly displacedDebt: boolean;
  readonly netRegressed: boolean;
  readonly localDeltaMs: number;
  readonly downstreamDeltaMs: number;
  readonly netDeltaMs: number;
}

export interface WorkerClaim {
  readonly seq: number;
  readonly prevHash: string;
  readonly claimId: string;
  readonly keyId: string;
  readonly instrumentId: string;
  readonly harnessHash: string;
  readonly subjectId: string;
  readonly subjectSha: string;
  readonly subjectDirty: boolean;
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

export async function sha256Hex(value: unknown): Promise<string> {
  const text = typeof value === "string" ? value : canonicalJson(value);
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function generateEd25519Keypair(): Promise<{
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  publicKeyB64: string;
  keyId: string;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const publicKeyB64 = bytesToBase64(rawPub);
  const keyId = (await sha256Hex(publicKeyB64)).slice(0, 16);
  return { publicJwk, privateJwk, publicKeyB64, keyId };
}

export async function signEd25519(privateJwk: JsonWebKey, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "Ed25519" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(payload));
  return bytesToBase64(new Uint8Array(sig));
}

export async function verifyEd25519(
  publicJwk: JsonWebKey,
  payload: string,
  signatureB64: string,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("jwk", publicJwk, { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      base64ToBytes(signatureB64),
      new TextEncoder().encode(payload),
    );
  } catch {
    return false;
  }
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
  for (let i = 1; i < deltas.length; i++) downstreamDeltaMs += deltas[i]!;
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

export function inspectMetrics(metrics: Readonly<Record<string, MetricValue>>) {
  const blocked: string[] = [];
  let numericCount = 0;
  const nonFinite: string[] = [];
  for (const [k, v] of Object.entries(metrics ?? {})) {
    if (typeof v === "number") {
      if (Number.isFinite(v)) numericCount += 1;
      else nonFinite.push(k);
    } else if (
      typeof v === "object" &&
      v !== null &&
      (v.status === "BLOCKED" || v.status === "UNAVAILABLE")
    ) {
      blocked.push(k);
    }
  }
  blocked.sort();
  return { blocked, numericCount, nonFinite };
}

export async function verifyClaimCrypto(
  claim: WorkerClaim,
  publicJwk: JsonWebKey,
  expectedKeyId: string,
): Promise<{ ok: boolean; reasons: string[] }> {
  const reasons: string[] = [];
  const { signature, entryHash, ...unsignedBody } = claim;
  if (claim.keyId !== expectedKeyId) reasons.push("KEY_ID_MISMATCH");
  const recomputed = await sha256Hex(unsignedBody);
  if (entryHash !== recomputed) reasons.push("ENTRY_HASH_TAMPERED");
  const payload = canonicalJson({ ...unsignedBody, entryHash });
  const sigOk = await verifyEd25519(publicJwk, payload, signature);
  if (!sigOk) reasons.push("INVALID_ED25519_SIGNATURE");
  return { ok: reasons.length === 0, reasons };
}

export async function verifyLedgerChain(
  claims: readonly WorkerClaim[],
  publicJwk: JsonWebKey,
  expectedKeyId: string,
  expectedHeadHash?: string,
): Promise<{ ok: boolean; headHash: string; headSeq: number; reasons: string[] }> {
  const reasons: string[] = [];
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;
  for (const c of claims) {
    const sig = await verifyClaimCrypto(c, publicJwk, expectedKeyId);
    if (!sig.ok) reasons.push(`SEQ_${c.seq}:${sig.reasons.join(",")}`);
    if (c.seq !== expectedSeq) reasons.push(`CHAIN_SEQ_GAP:got=${c.seq},expected=${expectedSeq}`);
    if (c.prevHash !== expectedPrev) reasons.push(`CHAIN_BROKEN_AT_SEQ_${c.seq}`);
    expectedPrev = c.entryHash;
    expectedSeq = c.seq + 1;
  }
  if (expectedHeadHash && expectedPrev !== expectedHeadHash) {
    reasons.push("LEDGER_TAIL_MISMATCH");
  }
  return {
    ok: reasons.length === 0,
    headHash: expectedPrev,
    headSeq: claims.length,
    reasons,
  };
}
