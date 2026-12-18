import { describe, expect, test } from "bun:test";
import {
  calibrate,
  evaluateLedger,
  generateAttestorKeypair,
  gitSubject,
  prove,
  verifyClaim,
  type CalibratedInstrument,
  type Claim,
  type Instrument,
  type Subject,
} from "./claim.ts";
import { Grid as BaseGrid } from "../../.context/firstlight/wt-baseline/src/grid.ts";
import { DEFAULT_ATTR as BASE_ATTR } from "../../.context/firstlight/wt-baseline/src/parser.ts";
import { Grid as CandGrid } from "../../.context/firstlight/wt-candidate/src/grid.ts";
import { DEFAULT_ATTR as CAND_ATTR } from "../../.context/firstlight/wt-candidate/src/parser.ts";

const CANDIDATE_DIR = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate";
const KEYPAIR = generateAttestorKeypair();

function countSegmented(grid: any): number {
  let n = 0;
  for (let i = 0; i < grid.scrollback.length; i++) {
    const r = grid.scrollback.get(i);
    if (r && typeof r.hasOwnStorage === "function" && !r.hasOwnStorage()) n++;
  }
  return n;
}

function measureGridLifecycle(GridCtor: any, attr: any, injectMaterializationPenaltyMs = 0, corruptParity = false) {
  const grid = new GridCtor(120, 40, 5_000);
  for (let i = 0; i < 600; i++) {
    grid.writeAscii(`row-${String(i).padStart(4, "0")} ` + "0123456789abcdef".repeat(10), attr);
    grid.carriageReturn();
    grid.lineFeed();
  }
  const tResize0 = performance.now();
  for (const cols of [80, 60, 100, 70, 90]) grid.resize(cols, 40);
  const resizeMs = performance.now() - tResize0;
  const segBefore = countSegmented(grid);

  const tDown0 = performance.now();
  let serialized = grid.serialize();
  if (corruptParity) serialized = serialized.slice(0, -1) + "X";
  if (injectMaterializationPenaltyMs > 0) {
    const spin0 = performance.now();
    while (performance.now() - spin0 < injectMaterializationPenaltyMs) {}
  }
  const downstreamMs = performance.now() - tDown0;
  const segAfter = countSegmented(grid);

  return {
    resizeMs,
    downstreamMs,
    materializedDuringReads: segBefore - segAfter,
    serialized,
  };
}

function buildRealGridInstrument(): Instrument {
  const sourceCode = "real-grid-lifecycle-instrument-v2";
  return {
    id: "cloudterm-grid-lifecycle",
    sourceCode,
    measure(subject: Subject) {
      const cfg = (subject.payload ?? {}) as {
        injectDisplacedDebt?: boolean;
        corruptParity?: boolean;
        forceLocalFastMs?: number;
      };
      const base = measureGridLifecycle(BaseGrid, BASE_ATTR);
      const penalty = cfg.injectDisplacedDebt ? Math.ceil(base.downstreamMs + base.resizeMs + 15) : 0;
      const cand = measureGridLifecycle(CandGrid, CAND_ATTR, penalty, cfg.corruptParity ?? false);
      const exactParity = base.serialized === cand.serialized;
      const defects: string[] = [];
      if (!exactParity) defects.push("PARITY_MISMATCH");
      if (cand.materializedDuringReads > 0) defects.push("MATERIALIZED_ON_READ");

      const candResizeMs = cfg.forceLocalFastMs ?? cand.resizeMs;
      const candDownstreamMs = cand.downstreamMs;
      const passed = exactParity && cand.materializedDuringReads === 0;

      return {
        passed,
        defectsDetected: defects,
        metrics: {
          resizeSpeedup: Number((base.resizeMs / Math.max(0.001, candResizeMs)).toFixed(2)),
          downstreamSpeedup: Number((base.downstreamMs / Math.max(0.001, candDownstreamMs)).toFixed(2)),
          materializedDuringReads: cand.materializedDuringReads,
          xctrace_cpu_counters: {
            status: "BLOCKED",
            reason: "DTServiceHub unavailable on host",
          },
        },
        stages: [
          { stage: "resize-5x", baselineMs: base.resizeMs, candidateMs: candResizeMs },
          { stage: "serialize-downstream", baselineMs: base.downstreamMs, candidateMs: candDownstreamMs },
        ],
        summary: passed
          ? `parity=exact materialized=${cand.materializedDuringReads}`
          : `failed:${defects.join(",")}`,
      };
    },
  };
}

describe("Firstlight hardened Claim kernel", () => {
  test("real wt-candidate passes calibration, Ed25519 signing, conservation, BLOCKED honesty, and ledger graduation", async () => {
    const instrument = buildRealGridInstrument();
    const subject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
    expect(subject.dirty).toBe(false);

    const calibrated = await calibrate(instrument, subject, [
      {
        id: "planted-parity-corruption",
        description: "corrupts 1 byte of serialized output",
        mutate: (s) => ({ ...s, payload: { corruptParity: true } }),
        expectDefect: "PARITY_MISMATCH",
      },
      {
        id: "planted-displaced-debt",
        description: "fast resize but downstream serialize penalty exceeding local savings",
        mutate: (s) => ({ ...s, payload: { forceLocalFastMs: 0.05, injectDisplacedDebt: true } }),
        expectDefect: "DISPLACED_DEBT",
      },
    ]);

    const claim = await prove(calibrated, subject, { keypair: KEYPAIR });
    expect(claim.verdict).toBe("VERIFIED");
    expect(claim.subjectSha).toBe(subject.sha);
    expect(claim.conservation.checked).toBe(true);
    expect(claim.conservation.displacedDebt).toBe(false);
    expect(claim.conservation.netRegressed).toBe(false);
    expect(claim.conservation.netDeltaMs).toBeLessThan(0);
    expect(claim.blockedMetrics).toEqual(["xctrace_cpu_counters"]);

    const verified = verifyClaim(claim, {
      publicKeyPem: KEYPAIR.publicKeyPem,
      subjectSha: subject.sha,
      harnessSourceCode: instrument.sourceCode,
    });
    expect(verified.ok).toBe(true);
    expect(verified.reasons).toEqual([]);

    const ledger = evaluateLedger([claim], KEYPAIR.publicKeyPem, {
      [instrument.id]: { subjectSha: subject.sha, harnessSourceCode: instrument.sourceCode },
    });
    expect(ledger.graduated).toBe(true);
    expect(ledger.chainOk).toBe(true);
    expect(ledger.verifiedCount).toBe(1);
  });

  test("rubber-stamp instrument that misses planted defects cannot be calibrated", async () => {
    const blindInstrument: Instrument = {
      id: "blind-bench",
      sourceCode: "always-pass-v1",
      measure: () => ({
        passed: true,
        metrics: { speedup: 10 },
        summary: "always green",
      }),
    };
    const subject: Subject = { id: "s1", sha: "a".repeat(40), dirty: false };
    await expect(
      calibrate(blindInstrument, subject, [
        {
          id: "planted-canvas",
          description: "injects canvas",
          mutate: (s) => ({ ...s, payload: { canvas: true } }),
        },
      ]),
    ).rejects.toThrow("Calibration failed");
  });

  test("forging a CalibratedInstrument without private brand throws at prove()", async () => {
    const instrument = buildRealGridInstrument();
    const subject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
    const fake = {
      instrument,
      witness: {
        instrumentId: instrument.id,
        harnessHash: "forged",
        controlPassed: true,
        defects: [{ id: "fake", caught: true, outcomeSummary: "ok" }],
        passed: true,
        timestamp: new Date().toISOString(),
      },
    } as unknown as CalibratedInstrument;

    await expect(prove(fake, subject, { keypair: KEYPAIR })).rejects.toThrow("uncalibrated instrument");
  });

  test("displaced debt is rejected even when instrument reports passed=true", async () => {
    const instrument = buildRealGridInstrument();
    const cleanSubject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
    const calibrated = await calibrate(instrument, cleanSubject, [
      {
        id: "planted-parity",
        description: "parity check",
        mutate: (s) => ({ ...s, payload: { corruptParity: true } }),
      },
    ]);

    const debtSubject: Subject = {
      ...cleanSubject,
      payload: { forceLocalFastMs: 0.05, injectDisplacedDebt: true },
    };
    const claim = await prove(calibrated, debtSubject, { keypair: KEYPAIR });
    expect(claim.verdict).toBe("REJECTED");
    expect(claim.conservation.displacedDebt).toBe(true);
    expect(claim.rejectionReasons.some((r) => r.startsWith("DISPLACED_DEBT:"))).toBe(true);

    const verified = verifyClaim(claim, {
      publicKeyPem: KEYPAIR.publicKeyPem,
      subjectSha: cleanSubject.sha,
    });
    expect(verified.ok).toBe(false);
  });

  test("tampering 1 field, drifting HEAD SHA, changing harness code, or dirty tree all fail closed", async () => {
    const instrument = buildRealGridInstrument();
    const subject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
    const calibrated = await calibrate(instrument, subject, [
      {
        id: "planted-parity",
        description: "parity check",
        mutate: (s) => ({ ...s, payload: { corruptParity: true } }),
      },
    ]);
    const validClaim = await prove(calibrated, subject, { keypair: KEYPAIR });

    const tampered: Claim = {
      ...validClaim,
      outcome: {
        ...validClaim.outcome,
        metrics: { ...validClaim.outcome.metrics, resizeSpeedup: 999 },
      },
    };
    const tamperedCheck = verifyClaim(tampered, {
      publicKeyPem: KEYPAIR.publicKeyPem,
      subjectSha: subject.sha,
    });
    expect(tamperedCheck.ok).toBe(false);
    expect(tamperedCheck.reasons).toContain("ENTRY_HASH_TAMPERED");
    expect(tamperedCheck.reasons).toContain("INVALID_ED25519_SIGNATURE");

    const staleSha = verifyClaim(validClaim, {
      publicKeyPem: KEYPAIR.publicKeyPem,
      subjectSha: "deadbeef".repeat(5),
    });
    expect(staleSha.ok).toBe(false);
    expect(staleSha.reasons.some((r) => r.startsWith("STALE_SUBJECT_SHA:"))).toBe(true);

    const staleHarness = verifyClaim(validClaim, {
      publicKeyPem: KEYPAIR.publicKeyPem,
      subjectSha: subject.sha,
      harnessSourceCode: "modified-harness-v3",
    });
    expect(staleHarness.ok).toBe(false);
    expect(staleHarness.reasons).toContain("STALE_HARNESS_CODE");

    const dirtyClaim = await prove(calibrated, { ...subject, dirty: true }, { keypair: KEYPAIR });
    expect(dirtyClaim.verdict).toBe("REJECTED");
    expect(dirtyClaim.rejectionReasons).toContain("DIRTY_SUBJECT_WORKTREE");
  });
});
