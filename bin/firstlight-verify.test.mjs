import test from "node:test";
import assert from "node:assert/strict";
import { buildAttestRequest, mintReceipt, parseArgs, sha256Hex } from "./firstlight-verify.mjs";

test("parseArgs parses pre-deploy verify flags and default attest URL", () => {
  const opts = parseArgs([
    "/tmp/spore",
    "--files", "src/bitboard-gate.mjs",
    "--test", "node --test test/bitboard-gate.test.mjs",
    "--min", "10",
    "--attest",
    "--ledger", "spore-predeploy",
    "--advisory",
    "--json",
  ]);
  assert.equal(opts.repo, "/tmp/spore");
  assert.equal(opts.files, "src/bitboard-gate.mjs");
  assert.equal(opts.testCmd, "node --test test/bitboard-gate.test.mjs");
  assert.equal(opts.min, 10);
  assert.equal(opts.attestUrl, "https://firstlight.customer0.dev");
  assert.equal(opts.ledger, "spore-predeploy");
  assert.equal(opts.advisory, true);
  assert.equal(opts.json, true);
});

test("buildAttestRequest constructs self-verifying blind-defect harness payload", () => {
  const req = buildAttestRequest({
    subjectId: "spore:src/bitboard-gate.mjs",
    subjectSha: "a".repeat(40),
    subjectDirty: false,
    report: { killed: 55, evaluated: 92, survived: new Array(37).fill({}), inconclusive: [], baselineRed: false },
    reportDigest: sha256Hex("raw-report"),
    minKilled: 1,
  });
  assert.equal(req.instrumentId, "firstlight-verify-v1");
  assert.equal(req.candidatePayload.killed, 55);
  assert.equal(req.candidatePayload.evaluated, 92);
  assert.equal(req.candidatePayload.survived, 37);
  assert.equal(req.plantedDefects.length, 2);
  assert.equal(req.plantedDefects[0].expectDefect, "TOOTHLESS_GATE");
  assert.equal(req.plantedDefects[1].expectDefect, "BASELINE_RED");
});

test("mintReceipt posts to /api/attest and returns ledger link and receipt ids", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method });
    return new Response(JSON.stringify({ ok: true, claim: { id: "clm_123", entryHash: "abc", keyId: "k1" } }), { status: 200 });
  };
  const receipt = await mintReceipt("https://firstlight.customer0.dev", "spore-test", { hello: 1 }, fakeFetch);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://firstlight.customer0.dev/api/attest?ledger=spore-test");
  assert.equal(receipt.claimId, "clm_123");
  assert.equal(receipt.ledgerUrl, "https://firstlight.customer0.dev/api/ledger?ledger=spore-test");
});
