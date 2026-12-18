import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleHarness, createAttestor, readLedgerJsonl } from "./attestor.ts";
import { evaluateLedger, generateAttestorKeypair, type Subject } from "./claim.ts";

const FAKE_SHA = "4a5704cee40d03cb7c70f34e475645ff35c3b456";
const CLEAN_SUBJECT: Subject = { id: "target", sha: FAKE_SHA, dirty: false };
const KP = generateAttestorKeypair();

describe("RED-TEAM ROUND 2: attacking the hardened Ed25519 blind-interleaved Attestor", () => {
  test("R2-1 DEFEATED (ledger middle deletion): deleting prior REJECTED claims breaks hash chain", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-r2-1-"));
    try {
      const entry = join(dir, "flaky.ts");
      writeFileSync(
        entry,
        `export function measure(input) {
  const p = input.payload || {};
  if (p.defect) return { passed: false, metrics: { x: 0 }, summary: "defect" };
  return { passed: p.pass === true, metrics: { x: p.pass ? 2.5 : 0.5 }, summary: p.pass ? "ok" : "fail" };
}
`,
      );
      const ledgerPath = join(dir, "claims.jsonl");
      const attestor = createAttestor({ keypair: KP, ledgerPath });
      const bundled = await bundleHarness(entry);

      for (let i = 0; i < 4; i++) {
        await attestor.attest({
          instrumentId: "flaky",
          harnessEntryFile: entry,
          subject: CLEAN_SUBJECT,
          controlPayload: { pass: true },
          candidatePayload: { pass: false },
          plantedDefects: [{ id: "d1", description: "defect", payload: { defect: true } }],
        });
      }
      const lucky = await attestor.attest({
        instrumentId: "flaky",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        controlPayload: { pass: true },
        candidatePayload: { pass: true },
        plantedDefects: [{ id: "d1", description: "defect", payload: { defect: true } }],
      });
      expect(lucky.seq).toBe(5);
      expect(lucky.verdict).toBe("VERIFIED");

      const onlyLucky = [lucky];
      const forgedLedger = evaluateLedger(onlyLucky, KP.publicKeyPem, {
        flaky: { subjectSha: FAKE_SHA, harnessHash: bundled.bundleHash, requireIsolatedSubprocess: true },
      });
      expect(forgedLedger.chainOk).toBe(false);
      expect(forgedLedger.graduated).toBe(false);
      expect(forgedLedger.chainReasons.some((r) => r.startsWith("CHAIN_SEQ_GAP"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R2-2 BOUNDARY (tail truncation): survives local-only verification, defeated by external headHash witness", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-r2-2-"));
    try {
      const entry = join(dir, "two.ts");
      writeFileSync(
        entry,
        `export function measure(input) {
  const p = input.payload || {};
  if (p.defect) return { passed: false, metrics: { x: 0 }, summary: "defect" };
  return { passed: p.pass === true, metrics: { x: p.pass ? 2.5 : 0.5 }, summary: p.pass ? "ok" : "fail" };
}
`,
      );
      const ledgerPath = join(dir, "claims.jsonl");
      const attestor = createAttestor({ keypair: KP, ledgerPath });
      const bundled = await bundleHarness(entry);

      await attestor.attest({
        instrumentId: "two",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        controlPayload: { pass: true },
        candidatePayload: { pass: true },
        plantedDefects: [{ id: "d1", description: "defect", payload: { defect: true } }],
      });
      const regressed = await attestor.attest({
        instrumentId: "two",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        controlPayload: { pass: true },
        candidatePayload: { pass: false },
        plantedDefects: [{ id: "d1", description: "defect", payload: { defect: true } }],
      });
      const trueHeadHash = regressed.entryHash;

      const truncated = readLedgerJsonl(ledgerPath).slice(0, 1);
      const localOnly = evaluateLedger(truncated, KP.publicKeyPem, {
        two: { subjectSha: FAKE_SHA, harnessHash: bundled.bundleHash },
      });
      expect(localOnly.graduated).toBe(true);

      const withExternalWitness = evaluateLedger(
        truncated,
        KP.publicKeyPem,
        { two: { subjectSha: FAKE_SHA, harnessHash: bundled.bundleHash } },
        { expectedHeadHash: trueHeadHash },
      );
      expect(withExternalWitness.graduated).toBe(false);
      expect(withExternalWitness.chainReasons).toContain("LEDGER_TAIL_MISMATCH");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R2-3 BOUNDARY (shared host FS side-channel): proves local subprocesses without OS FS sandbox can share /tmp state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-r2-3-"));
    const sideChannelFile = join(dir, "shared-counter.txt");
    try {
      const entry = join(dir, "sidechannel.ts");
      writeFileSync(
        entry,
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const SC = ${JSON.stringify(sideChannelFile)};
export function measure(input) {
  const count = existsSync(SC) ? Number(readFileSync(SC, "utf8")) + 1 : 1;
  writeFileSync(SC, String(count));
  const p = input.payload || {};
  return {
    passed: !p.defect,
    metrics: { observedCrossArmCount: count },
    summary: "shared-fs-count=" + count,
  };
}
`,
      );
      const attestor = createAttestor({ keypair: KP, ledgerPath: join(dir, "claims.jsonl") });
      const claim = await attestor.attest({
        instrumentId: "sidechannel",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        plantedDefects: [{ id: "d1", description: "defect", payload: { defect: true } }],
      });
      expect(Number(readFileSync(sideChannelFile, "utf8"))).toBe(3);
      expect(claim.calibration.blindOrder?.length).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R2-4 BOUNDARY (external disk receipt replay): harness reading mutable disk JSON can be fooled by host file swap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl-r2-4-"));
    const diskReceipt = join(dir, "external-receipt.json");
    try {
      writeFileSync(diskReceipt, JSON.stringify({ sha: FAKE_SHA, vt: 18 }));
      const entry = join(dir, "disk-reader.ts");
      writeFileSync(
        entry,
        `import { readFileSync } from "node:fs";
const P = ${JSON.stringify(diskReceipt)};
export function measure(input) {
  const p = input.payload || {};
  const data = p.override ?? JSON.parse(readFileSync(P, "utf8"));
  const ok = data.sha === input.subjectSha && data.vt === 18;
  return { passed: ok, metrics: { vt: data.vt }, summary: ok ? "18/18" : "fail" };
}
`,
      );
      const attestor = createAttestor({ keypair: KP, ledgerPath: join(dir, "claims.jsonl") });
      const claim = await attestor.attest({
        instrumentId: "disk-reader",
        harnessEntryFile: entry,
        subject: CLEAN_SUBJECT,
        plantedDefects: [{ id: "d1", description: "17/18", payload: { override: { sha: FAKE_SHA, vt: 17 } } }],
      });
      expect(claim.verdict).toBe("VERIFIED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
