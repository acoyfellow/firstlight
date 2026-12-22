import { createHash } from "node:crypto";

/**
 * Boundary-cliff differential fuzzer.
 *
 * Probes every size in `2^k - 4 .. 2^k + 8`, plus SHA-256 padding edges and
 * page/chunk edges, so a path that works at 2,051 and breaks at 2,054 cannot
 * hide behind tests that only sampled 2,051.
 *
 * Comparison never uses Firstlight's own canonicalJson: that is a subject here.
 */

export const DEFAULT_CLIFFS: readonly number[] = [64, 128, 256, 512, 1024, 2048, 4096, 8192, 65536];
export const DEFAULT_DELTAS: readonly number[] = [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8];
/** Multiples of a 4 KiB page that are not themselves in DEFAULT_CLIFFS. */
export const DEFAULT_EDGES: readonly number[] = [12288, 16384, 32768];

/** SHA-256 needs 9 bytes of padding, so an extra block starts at 64n - 8. */
const SHA256_PADDING_DELTAS: readonly number[] = [-9, -8];
const EDGE_DELTAS: readonly number[] = [-1, 0, 1];

export type ProbeKind = "cliff" | "sha256-padding" | "edge";

export interface SizeProbe {
  readonly size: number;
  /** The boundary this size sits next to. */
  readonly boundary: number;
  readonly delta: number;
  readonly kind: ProbeKind;
}

export interface BoundaryPlan {
  readonly cliffs?: readonly number[];
  readonly deltas?: readonly number[];
  /** Page, block or chunk edges, probed at -1, 0 and +1. */
  readonly edges?: readonly number[];
}

/** Restricted so equality and digests are exact. Serialize anything richer first. */
export type FuzzValue = string | number | boolean | null | Uint8Array;

export type FailureReason = "mismatch" | "threw" | "oracle-threw";

export interface FuzzFailure extends SizeProbe {
  readonly variant: string;
  readonly reason: FailureReason;
  readonly expectedSha256: string | null;
  readonly actualSha256: string | null;
  readonly errorName: string | null;
}

export interface CliffTransition {
  readonly variant: string;
  readonly lastPassing: number | null;
  readonly firstFailing: number;
}

export interface FuzzReceipt {
  readonly schema: "firstlight.boundary-fuzz.v1";
  readonly target: string;
  readonly mode: "size" | "roundtrip";
  readonly cliffs: readonly number[];
  readonly deltas: readonly number[];
  readonly edges: readonly number[];
  readonly sizes: number;
  readonly probes: number;
  readonly passed: boolean;
  readonly failureCount: number;
  readonly transitions: readonly CliffTransition[];
  readonly failures: readonly FuzzFailure[];
  /** Covers every probe, including those that passed. */
  readonly resultsSha256: string;
  /** Content digest of the fields above. Not a signature. */
  readonly receiptSha256: string;
}

export interface PayloadVariant {
  readonly variant: string;
  readonly payload: Uint8Array;
}

const WIDE_CHARS: readonly { readonly width: number; readonly char: string }[] = [
  { width: 2, char: "é" },
  { width: 3, char: "€" },
  { width: 4, char: "😀" },
];

function hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function valueDigest(value: FuzzValue): string {
  if (value instanceof Uint8Array) {
    return createHash("sha256").update("bytes:").update(value).digest("hex");
  }
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return hex(`${value === null ? "null" : typeof value}:${String(value)}`);
  }
  throw new TypeError("Fuzz targets must return a string, number, boolean, null or Uint8Array");
}

function resolvePlan(plan: BoundaryPlan): Required<BoundaryPlan> {
  const sorted = (xs: readonly number[]) => [...new Set(xs)].sort((a, b) => a - b);
  const resolved = {
    cliffs: sorted(plan.cliffs ?? DEFAULT_CLIFFS),
    deltas: sorted(plan.deltas ?? DEFAULT_DELTAS),
    edges: sorted(plan.edges ?? DEFAULT_EDGES),
  };
  for (const n of [...resolved.cliffs, ...resolved.edges]) {
    if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`Invalid boundary: ${n}`);
  }
  for (const n of resolved.deltas) {
    if (!Number.isSafeInteger(n)) throw new RangeError(`Invalid delta: ${n}`);
  }
  return resolved;
}

/** Every distinct size to probe, ascending. A cliff label wins over an edge label. */
export function boundarySizes(plan: BoundaryPlan = {}): SizeProbe[] {
  const { cliffs, deltas, edges } = resolvePlan(plan);
  const bySize = new Map<number, SizeProbe>();
  const add = (boundary: number, delta: number, kind: ProbeKind) => {
    const size = boundary + delta;
    if (size >= 0 && !bySize.has(size)) bySize.set(size, { size, boundary, delta, kind });
  };
  for (const c of cliffs) for (const d of deltas) add(c, d, "cliff");
  for (const c of cliffs) {
    if (c % 64 === 0) for (const d of SHA256_PADDING_DELTAS) add(c, d, "sha256-padding");
  }
  for (const e of edges) for (const d of EDGE_DELTAS) add(e, d, "edge");
  if (bySize.size === 0) throw new Error("Boundary plan has no sizes; a fuzz run with no probes proves nothing");
  return [...bySize.values()].sort((a, b) => a.size - b.size);
}

/** Printable, non-repeating at block scale, so swapped or dropped chunks change the bytes. */
function asciiFill(size: number): Uint8Array {
  const out = new Uint8Array(size);
  let state = (size ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < size; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = 32 + ((state >>> 16) % 95);
  }
  return out;
}

/**
 * Valid UTF-8 payloads for one size. All are exactly `size` bytes, except
 * `utf16-units`, which is `size` UTF-16 code units and `3 * size` bytes.
 */
export function boundaryPayloads(probe: SizeProbe): PayloadVariant[] {
  const { size, boundary } = probe;
  const out: PayloadVariant[] = [{ variant: "ascii", payload: asciiFill(size) }];
  const place = (variant: string, char: string, at: number) => {
    const bytes = new TextEncoder().encode(char);
    if (at < 0 || at + bytes.length > size) return;
    const payload = asciiFill(size);
    payload.set(bytes, at);
    out.push({ variant, payload });
  };
  for (const { width, char } of WIDE_CHARS) {
    place(`utf8-${width}b-tail`, char, size - width);
    for (let before = 1; before < width; before++) {
      place(`utf8-${width}b-split-${before}`, char, boundary - before);
    }
  }
  out.push({ variant: "utf16-units", payload: new TextEncoder().encode("€".repeat(size)) });
  return out;
}

interface Case {
  readonly probe: SizeProbe;
  readonly variant: string;
  readonly expected: () => FuzzValue | Promise<FuzzValue>;
  readonly actual: () => FuzzValue | Promise<FuzzValue>;
}

async function run(
  target: string,
  mode: FuzzReceipt["mode"],
  plan: Required<BoundaryPlan>,
  sizes: number,
  cases: Iterable<Case>,
): Promise<FuzzReceipt> {
  const failures: FuzzFailure[] = [];
  const transitions: CliffTransition[] = [];
  const last = new Map<string, { ok: boolean; lastPassing: number | null }>();
  const results = createHash("sha256");
  let probes = 0;

  for (const { probe, variant, expected, actual } of cases) {
    probes += 1;
    let expectedSha256: string | null = null;
    let actualSha256: string | null = null;
    let reason: FailureReason | null = null;
    let errorName: string | null = null;
    try {
      expectedSha256 = valueDigest(await expected());
    } catch (err) {
      reason = "oracle-threw";
      errorName = err instanceof Error ? err.name : typeof err;
    }
    if (reason === null) {
      try {
        actualSha256 = valueDigest(await actual());
        if (actualSha256 !== expectedSha256) reason = "mismatch";
      } catch (err) {
        reason = "threw";
        errorName = err instanceof Error ? err.name : typeof err;
      }
    }

    // Error messages are left out: paths and line numbers would break determinism.
    results.update(`${JSON.stringify([probe.size, variant, reason, expectedSha256, actualSha256, errorName])}\n`);
    const ok = reason === null;
    if (reason !== null) {
      failures.push({ ...probe, variant, reason, expectedSha256, actualSha256, errorName });
    }
    const prev = last.get(variant);
    if (!ok && (prev === undefined || prev.ok)) {
      transitions.push({ variant, lastPassing: prev?.lastPassing ?? null, firstFailing: probe.size });
    }
    last.set(variant, { ok, lastPassing: ok ? probe.size : (prev?.lastPassing ?? null) });
  }

  const body = {
    schema: "firstlight.boundary-fuzz.v1" as const,
    target,
    mode,
    cliffs: plan.cliffs,
    deltas: plan.deltas,
    edges: plan.edges,
    sizes,
    probes,
    passed: failures.length === 0,
    failureCount: failures.length,
    transitions,
    failures,
    resultsSha256: results.digest("hex"),
  };
  return { ...body, receiptSha256: hex(JSON.stringify(body)) };
}

/** Compare `fn(size)` with an independent `oracle(size)` at every boundary size. */
export async function fuzzSizes(opts: {
  readonly target: string;
  readonly fn: (size: number) => FuzzValue | Promise<FuzzValue>;
  readonly oracle: (size: number) => FuzzValue | Promise<FuzzValue>;
  readonly plan?: BoundaryPlan;
}): Promise<FuzzReceipt> {
  const plan = resolvePlan(opts.plan ?? {});
  const sizes = boundarySizes(plan);
  const cases = sizes.map((probe) => ({
    probe,
    variant: "size",
    expected: () => opts.oracle(probe.size),
    actual: () => opts.fn(probe.size),
  }));
  return run(opts.target, "size", plan, sizes.length, cases);
}

/** Require `roundtrip(payload)` to return the same bytes for every payload variant. */
export async function fuzzRoundtrip(opts: {
  readonly target: string;
  readonly roundtrip: (payload: Uint8Array, probe: SizeProbe) => Uint8Array | Promise<Uint8Array>;
  readonly plan?: BoundaryPlan;
}): Promise<FuzzReceipt> {
  const plan = resolvePlan(opts.plan ?? {});
  const sizes = boundarySizes(plan);
  function* cases(): Generator<Case> {
    for (const probe of sizes) {
      for (const { variant, payload } of boundaryPayloads(probe)) {
        yield {
          probe,
          variant,
          expected: () => payload,
          // A copy, so a target that mutates its input cannot also change the expectation.
          actual: () => opts.roundtrip(payload.slice(), probe),
        };
      }
    }
  }
  return run(opts.target, "roundtrip", plan, sizes.length, cases());
}

/** Check that a receipt's fields still match its content digest. */
export function verifyFuzzReceipt(receipt: FuzzReceipt): boolean {
  const { receiptSha256, ...body } = receipt;
  return hex(JSON.stringify(body)) === receiptSha256;
}

/** Throw with the exact cliff when a run failed. */
export function assertNoCliffs(receipt: FuzzReceipt): void {
  if (receipt.passed) return;
  const where = receipt.transitions
    .slice(0, 5)
    .map((t) => `${t.variant}: passes at ${t.lastPassing ?? "none"}, fails at ${t.firstFailing}`)
    .join("; ");
  throw new Error(`Boundary cliff in ${receipt.target} (${receipt.failureCount}/${receipt.probes} probes failed): ${where}`);
}
