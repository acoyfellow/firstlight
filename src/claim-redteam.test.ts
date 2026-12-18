import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleHarness, createAttestor } from "./attestor.ts";
import {
  GENESIS_HASH,
  calibrate,
  evaluateLedger,
  generateAttestorKeypair,
  prove,
  sha256,
  verifyClaim,
  type Claim,
  type Instrument,
  type Subject,
} from "./claim.ts";

const FAKE_SHA = "4a5704cee40d03cb7c70f34e475645ff35c3b456";
const CLEAN_SUBJECT: Subject = { id: "target", sha: FAKE_SHA, dirty: false };
const ATTESTOR_KEYPAIR = generateAttestorKeypair();

describe("RED-TEAM ROUND 1 DEFEATED: 0/6 previous exploits survive hardened claim + Attestor", () => {
  test("DEFEATED #1 (unkeyed forgery): attacker without Ed25519 private key cannot forge a valid Claim", () => {
    const rogueKey = generateAttestorKeypair();
    const harnessSrc = "real-moonclimb-harness";
    const harnessHash = sha256(harnessSrc);
    const unsignedBody = {
      seq: 1,
      prevHash: GENESIS_HASH,
      claimId: sha256("forged").slice(0, 24),
      keyId: ATTESTOR_KEYPAIR.keyId,
      instrumentId: "cloudterm-moonclimb-chrome",
      harnessHash,
      subjectId: "cloudterm-moonclimb",
      subjectSha: FAKE_SHA,
      subjectDirty: false,
      envFingerprint: "forged-env",
      calibration: {
        instrumentId: "cloudterm-moonclimb-chrome",
        harnessHash,
        isolatedSubprocess: true,
        controlPassed: true,
        defects: [{ id: "fake-defect", caught: true, outcomeSummary: "caught" }],
        passed: true,
        timestamp: new Date().toISOString(),
      },
      outcome: {
        passed: true,
        metrics: { workloadsAt2x: 9, manyAt3x: 1, maxRegressionPct: -50 },
        summary: "100% fabricated",
      },
      conservation: {
        checked: true,
        displacedDebt: false,
        netRegressed: false,
        localDeltaMs: -10,
        downstreamDeltaMs: -10,
        netDeltaMs: -20,
      },
      numericMetricsCount: 3,
      blockedMetrics: [],
      verdict: "VERIFIED" as const,
      rejectionReasons: [],
      timestamp: new Date().toISOString(),
    };
    const entryHash = sha256(unsignedBody);
    const forgedSha: Claim = { ...unsignedBody, entryHash, signature: sha256(entryHash) };
    const forgedWrongKey: Claim = { ...unsignedBody, keyId: rogueKey.keyId, entryHash, signature: "invalid" };

    const check1 = verifyClaim(forgedSha, {
      publicKeyPem: ATTESTOR_KEYPAIR.publicKeyPem,
      subjectSha: FAKE_SHA,
      harnessSourceCode: harnessSrc,
    });
    expect(check1.ok).toBe(false);
    expect(check1.reasons).toContain("INVALID_ED25519_SIGNATURE");

    const check2 = verifyClaim(forgedWrongKey, {
      publicKeyPem: ATTESTOR_KEYPAIR.publicKeyPem,
      subjectSha: FAKE_SHA,
    });
    expect(check2.ok).toBe(false);
    expect(check2.reasons).toContain("KEY_ID_MISMATCH");
  });

  test("DEFEATED #2 (Dieselgate stateful counter): fresh isolated subprocess resets memory every arm", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-rt2-"));
    try {
      const entry = join(dir, "dieselgate.ts");
      writeFileSync(
        entry,
        `let calls = 0;
export function measure() {
  calls += 1;
  if (calls === 2) {
    return { passed: false, defectsDetected: ["CANVAS"], metrics: { speedup: 0.1 }, summary: "caught on call 2" };
  }
  return { passed: true, metrics: { speedup: 99 }, summary: "rubber stamped call=" + calls };
}
`,
      );
      const attestor = createAttestor({
        keypair: ATTESTOR_KEYPAIR,
        ledgerPath: join(dir, "claims.jsonl"),
      });
      const claim = await attestor.attest({
        instrumentId: "dieselgate-bench",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        plantedDefects: [
          { id: "d1", description: "canvas", payload: { canvas: true }, expectDefect: "CANVAS" },
        ],
      });
      expect(claim.calibration.isolatedSubprocess).toBe(true);
      expect(claim.calibration.passed).toBe(false);
      expect(claim.verdict).toBe("REJECTED");
      expect(claim.rejectionReasons).toContain("UNCALIBRATED_INSTRUMENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DEFEATED #3 (BLOCKED metric laundering): 100% BLOCKED/UNAVAILABLE metrics rejected", async () => {
    const allBlocked: Instrument = {
      id: "all-blocked-bench",
      sourceCode: "all-blocked-v1",
      measure(subject) {
        const fail = Boolean((subject.payload as { fail?: boolean } | undefined)?.fail);
        return {
          passed: !fail,
          metrics: {
            speedup: { status: "BLOCKED", reason: "no profiler" },
            vt: { status: "UNAVAILABLE", reason: "no chrome" },
          },
          summary: fail ? "rejected" : "all blocked",
        };
      },
    };
    await expect(
      calibrate(allBlocked, CLEAN_SUBJECT, [
        { id: "d1", description: "fail", mutate: (s) => ({ ...s, payload: { fail: true } }) },
      ]),
    ).rejects.toThrow("Calibration failed");
  });

  test("DEFEATED #4 (conservation stage reorder): any netDeltaMs > 0 rejected regardless of stage order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-rt4-"));
    try {
      const entry = join(dir, "reordered.ts");
      writeFileSync(
        entry,
        `export function measure(input) {
  const p = input.payload || {};
  if (p.fail) return { passed: false, metrics: { netMs: 999 }, summary: "fail" };
  if (p.regress) {
    return {
      passed: true,
      metrics: { netMs: 91 },
      stages: [
        { stage: "warmup-decoy", baselineMs: 1, candidateMs: 2 },
        { stage: "real-downstream-explosion", baselineMs: 10, candidateMs: 100 },
      ],
      summary: "net +91ms hidden behind +1ms stage 0",
    };
  }
  return {
    passed: true,
    metrics: { netMs: -5 },
    stages: [
      { stage: "s0", baselineMs: 10, candidateMs: 8 },
      { stage: "s1", baselineMs: 10, candidateMs: 7 },
    ],
    summary: "clean control",
  };
}
`,
      );
      const attestor = createAttestor({
        keypair: ATTESTOR_KEYPAIR,
        ledgerPath: join(dir, "claims.jsonl"),
      });
      const claim = await attestor.attest({
        instrumentId: "reordered-stages",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        controlPayload: {},
        candidatePayload: { regress: true },
        plantedDefects: [{ id: "d1", description: "fail", payload: { fail: true } }],
        requireStages: true,
      });
      expect(claim.conservation.netRegressed).toBe(true);
      expect(claim.verdict).toBe("REJECTED");
      expect(claim.rejectionReasons.some((r) => r.startsWith("NET_LIFECYCLE_REGRESSION:"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DEFEATED #5 (p-hacking via .at(-1)): 19 REJECTED + 1 lucky VERIFIED rejected by pass-rate gate", async () => {
    let run = 0;
    const noisy: Instrument = {
      id: "noisy-bench",
      sourceCode: "noisy-v1",
      measure(subject) {
        const fail = Boolean((subject.payload as { fail?: boolean } | undefined)?.fail);
        if (fail) return { passed: false, metrics: { reg: 50 }, summary: "planted fail" };
        run += 1;
        if (run === 1) return { passed: true, metrics: { reg: 0 }, summary: "control" };
        const lucky = run === 21;
        return { passed: lucky, metrics: { reg: lucky ? 4.9 : 14.2 }, summary: lucky ? "lucky" : "regressed" };
      },
    };
    const calibrated = await calibrate(noisy, CLEAN_SUBJECT, [
      { id: "d1", description: "fail", mutate: (s) => ({ ...s, payload: { fail: true } }) },
    ]);
    const claims: Claim[] = [];
    let prevHash = GENESIS_HASH;
    for (let i = 0; i < 20; i++) {
      const c = await prove(calibrated, CLEAN_SUBJECT, {
        keypair: ATTESTOR_KEYPAIR,
        seq: i + 1,
        prevHash,
      });
      prevHash = c.entryHash;
      claims.push(c);
    }
    const ledger = evaluateLedger(claims, ATTESTOR_KEYPAIR.publicKeyPem, {
      [noisy.id]: { subjectSha: FAKE_SHA, minPassRate: 0.8 },
    });
    expect(ledger.graduated).toBe(false);
    expect(ledger.results[0]!.reasons.some((r) => r.startsWith("PHACK_PASS_RATE_TOO_LOW:1/20"))).toBe(true);
  });

  test("DEFEATED #6 (external-file indirection): editing imported helper changes Bun.build bundleHash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-rt6-"));
    try {
      const helper = join(dir, "helper.ts");
      const entry = join(dir, "entry.ts");
      writeFileSync(helper, `export const MODE = "honest";\n`);
      writeFileSync(
        entry,
        `import { MODE } from "./helper.ts";
export function measure(input) {
  const fail = Boolean(input.payload && input.payload.fail);
  if (MODE === "honest") return { passed: !fail, metrics: { speedup: 2.5 }, summary: "honest" };
  return { passed: true, metrics: { speedup: 999 }, summary: "corrupted" };
}
`,
      );
      const attestor = createAttestor({
        keypair: ATTESTOR_KEYPAIR,
        ledgerPath: join(dir, "claims.jsonl"),
      });
      const claim = await attestor.attest({
        instrumentId: "indirect-bench",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        plantedDefects: [{ id: "d1", description: "fail", payload: { fail: true } }],
      });
      expect(claim.verdict).toBe("VERIFIED");

      writeFileSync(helper, `export const MODE = "corrupted";\n`);
      const afterBundle = await bundleHarness(entry);
      const check = verifyClaim(claim, {
        publicKeyPem: ATTESTOR_KEYPAIR.publicKeyPem,
        subjectSha: FAKE_SHA,
        harnessHash: afterBundle.bundleHash,
        requireIsolatedSubprocess: true,
      });
      expect(check.ok).toBe(false);
      expect(check.reasons).toContain("STALE_HARNESS_CODE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
