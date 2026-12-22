import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as worker from "../worker/src/crypto.ts";
import {
  assertNoCliffs,
  boundaryPayloads,
  boundarySizes,
  DEFAULT_CLIFFS,
  fuzzRoundtrip,
  fuzzSizes,
  verifyFuzzReceipt,
  type BoundaryPlan,
  type FuzzReceipt,
} from "./boundary-fuzzer.ts";
import {
  canonicalJson,
  generateAttestorKeypair,
  GENESIS_HASH,
  sealClaim,
  sha256,
  verifyClaim,
  verifyLedgerChain,
  type AttestorKeypair,
  type Claim,
} from "./claim.ts";
import { attestSkillDirectory, hashSkillDirectory, verifySkillAttestation } from "./skill-attestation.ts";
import { sporeWriteFile } from "./spore-adapter.ts";

/** Every power of two from 64 to 65536, including the two the default list skips. */
const FULL: BoundaryPlan = { cliffs: [...DEFAULT_CLIFFS, 16384, 32768] };
/** For paths where the size is a count of files or claims and each unit is costly. */
const COUNTS: BoundaryPlan = { cliffs: [64, 128, 256], edges: [] };
const SLOW = 60_000;

const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const bytes = (s: string) => new TextEncoder().encode(s);
const nodeSha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

function expectClean(receipt: FuzzReceipt, minProbes: number) {
  assertNoCliffs(receipt);
  expect(receipt.probes).toBeGreaterThanOrEqual(minProbes);
  expect(verifyFuzzReceipt(receipt)).toBe(true);
}

function must(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

function flipLastByte(payload: Uint8Array): Uint8Array {
  const out = payload.slice();
  out[out.length - 1]! ^= 1;
  return out;
}

function claimWith(summary: string, keypair: AttestorKeypair, seq = 1, prevHash = GENESIS_HASH): Claim {
  const harnessHash = "a".repeat(64);
  return sealClaim({
    seq,
    prevHash,
    instrumentId: "boundary",
    harnessHash,
    subjectId: "firstlight",
    subjectSha: "b".repeat(40),
    subjectDirty: false,
    envFingerprint: "test",
    calibration: {
      instrumentId: "boundary",
      harnessHash,
      controlPassed: true,
      defects: [{ id: "d", caught: true, outcomeSummary: "caught" }],
      passed: true,
      timestamp: "2026-01-01T00:00:00.000Z",
    },
    outcome: { passed: true, metrics: { size: summary.length }, summary },
    keypair,
  });
}

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "fl-boundary-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("boundary plan", () => {
  test("covers every size from 2^k - 4 to 2^k + 8 for each default cliff", () => {
    const sizes = new Set(boundarySizes().map((p) => p.size));
    for (const cliff of [64, 128, 256, 512, 1024, 2048, 4096, 8192, 65536]) {
      for (let delta = -4; delta <= 8; delta++) expect(sizes.has(cliff + delta)).toBe(true);
    }
  });

  test("payloads are valid UTF-8 of the stated size and split each multi-byte width", () => {
    for (const probe of boundarySizes()) {
      for (const { variant, payload } of boundaryPayloads(probe)) {
        const decoded = text(payload);
        expect(variant === "utf16-units" ? decoded.length : payload.length).toBe(probe.size);
      }
    }
    const at2054 = boundaryPayloads({ size: 2054, boundary: 2048, delta: 6, kind: "cliff" });
    expect(at2054.filter((v) => v.variant.includes("split")).length).toBe(6);
    for (const { payload } of at2054.filter((v) => v.variant.includes("split"))) {
      expect(() => text(payload.slice(0, 2048))).toThrow();
    }
  });

  test("refuses an empty plan", () => {
    expect(() => boundarySizes({ cliffs: [], edges: [] })).toThrow(/no probes/);
  });
});

describe("planted bugs", () => {
  /** A dense count of indexed tokens; the sparse version must agree at every size. */
  const denseIndex = (tokens: number) => nodeSha(Array.from({ length: tokens }, (_, i) => i).join(","));
  /** Loses the tail block once six tokens spill past 2,048. */
  const sparseIndex = (tokens: number) => denseIndex(tokens >= 2054 ? 2048 : tokens);

  test("sparse indexer that is green at 2,051 tokens is caught at 2,054", async () => {
    for (const sampled of [1, 100, 1000, 2047, 2048, 2051]) {
      expect(sparseIndex(sampled)).toBe(denseIndex(sampled));
    }

    const receipt = await fuzzSizes({ target: "sparse-indexer", fn: sparseIndex, oracle: denseIndex });
    expect(receipt.passed).toBe(false);
    expect(receipt.transitions).toEqual([{ variant: "size", lastPassing: 2053, firstFailing: 2054 }]);
    expect(receipt.failures[0]).toMatchObject({ size: 2054, boundary: 2048, delta: 6, reason: "mismatch" });
    expect(() => assertNoCliffs(receipt)).toThrow(/passes at 2053, fails at 2054/);

    const control = await fuzzSizes({ target: "dense-indexer", fn: denseIndex, oracle: denseIndex });
    expectClean(control, 117);
  });

  test("catches a bug at one single size", async () => {
    const receipt = await fuzzSizes({ target: "one-size", fn: (n) => (n === 2054 ? n - 1 : n), oracle: (n) => n });
    expect(receipt.failures.map((f) => f.size)).toEqual([2054]);
  });

  test("catches per-chunk UTF-8 decoding that ASCII never exposes", async () => {
    const receipt = await fuzzRoundtrip({
      target: "chunked-decoder",
      roundtrip: (payload) => {
        let out = "";
        for (let i = 0; i < payload.length; i += 2048) out += new TextDecoder().decode(payload.slice(i, i + 2048));
        return bytes(out);
      },
    });
    expect(receipt.passed).toBe(false);
    expect(receipt.failures.some((f) => f.variant === "ascii")).toBe(false);
    expect(receipt.failures.some((f) => f.variant === "utf8-4b-split-2" && f.boundary === 2048)).toBe(true);
  });

  test("records throws and oracle failures instead of passing them", async () => {
    const boom = () => {
      throw new RangeError("boom");
    };
    const plan = { cliffs: [64], edges: [] };
    const target = await fuzzSizes({ target: "t", fn: boom, oracle: (n) => n, plan });
    expect(target.failures[0]).toMatchObject({ reason: "threw", errorName: "RangeError" });
    const oracle = await fuzzSizes({ target: "t", fn: (n) => n, oracle: boom, plan });
    expect(oracle.failures[0]).toMatchObject({ reason: "oracle-threw" });
    expect(target.failureCount).toBe(target.probes);
    expect(oracle.failureCount).toBe(oracle.probes);
  });

  test("receipts are deterministic and tamper-evident", async () => {
    const once = () => fuzzSizes({ target: "sparse-indexer", fn: sparseIndex, oracle: denseIndex });
    const [a, b] = [await once(), await once()];
    expect(a).toEqual(b);
    expect(a.receiptSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyFuzzReceipt({ ...a, passed: true })).toBe(false);
    const other = await fuzzSizes({ target: "sparse-indexer", fn: denseIndex, oracle: denseIndex });
    expect(other.receiptSha256).not.toBe(a.receiptSha256);
  });
});

describe("Firstlight at 64..65536", () => {
  test("canonical JSON round-trips and the CLI and Worker copies agree", async () => {
    const receipt = await fuzzRoundtrip({
      target: "canonicalJson",
      plan: FULL,
      roundtrip: (payload) => {
        const value = { z: text(payload), a: [text(payload), 1, null] };
        const json = canonicalJson(value);
        must(json === worker.canonicalJson(value), "CLI and Worker canonical JSON differ");
        must(json === JSON.stringify({ a: value.a, z: value.z }), "not key-sorted JSON");
        return bytes((JSON.parse(json) as typeof value).z);
      },
    });
    expectClean(receipt, 1000);
  });

  test("canonical JSON handles boundary counts of keys and array items", async () => {
    const receipt = await fuzzSizes({
      target: "canonicalJson-width",
      plan: FULL,
      fn: (n) => {
        const obj: Record<string, number> = {};
        for (let i = n - 1; i >= 0; i--) obj[`k${String(i).padStart(6, "0")}`] = i;
        return canonicalJson({ obj, arr: Array.from({ length: n }, (_, i) => i) });
      },
      oracle: (n) => {
        const ids = Array.from({ length: n }, (_, i) => i);
        return `{"arr":[${ids.join(",")}],"obj":{${ids.map((i) => `"k${String(i).padStart(6, "0")}":${i}`).join(",")}}}`;
      },
    });
    expectClean(receipt, 143);
  });

  test("SHA-256 agrees across the CLI, the Worker and streamed 63-byte hashing", async () => {
    const receipt = await fuzzRoundtrip({
      target: "sha256",
      plan: FULL,
      roundtrip: async (payload) => {
        const stream = createHash("sha256");
        for (let i = 0; i < payload.length; i += 63) stream.update(payload.subarray(i, i + 63));
        const want = stream.digest("hex");
        must(sha256(text(payload)) === want, "CLI digest differs");
        must((await worker.sha256Hex(text(payload))) === want, "Worker digest differs");
        return payload;
      },
    });
    expectClean(receipt, 1000);
  }, SLOW);

  test("Ed25519 claims verify after a JSON round-trip and reject a changed last byte", async () => {
    const keypair = generateAttestorKeypair();
    const expected = { publicKeyPem: keypair.publicKeyPem, subjectSha: "b".repeat(40) };
    const receipt = await fuzzRoundtrip({
      target: "sealClaim/verifyClaim",
      plan: FULL,
      roundtrip: (payload) => {
        const claim = JSON.parse(JSON.stringify(claimWith(text(payload), keypair))) as Claim;
        const result = verifyClaim(claim, expected);
        must(result.ok, result.reasons.join(","));
        const summary = `${claim.outcome.summary.slice(0, -1)}\u0001`;
        const tampered = verifyClaim({ ...claim, outcome: { ...claim.outcome, summary } }, expected);
        must(tampered.reasons.includes("ENTRY_HASH_TAMPERED"), "tamper missed by hash");
        must(tampered.reasons.includes("INVALID_ED25519_SIGNATURE"), "tamper missed by signature");
        return bytes(claim.outcome.summary);
      },
    });
    expectClean(receipt, 1000);
  }, SLOW);

  test("Worker Ed25519 and base64 round-trip and reject a changed last byte", async () => {
    const keys = await worker.generateEd25519Keypair();
    const receipt = await fuzzRoundtrip({
      target: "worker-ed25519",
      plan: FULL,
      roundtrip: async (payload) => {
        const signature = await worker.signEd25519(keys.privateJwk, text(payload));
        must(await worker.verifyEd25519(keys.publicJwk, text(payload), signature), "valid signature rejected");
        const changed = `${text(payload).slice(0, -1)}\u0001`;
        must(!(await worker.verifyEd25519(keys.publicJwk, changed, signature)), "tamper accepted");
        return worker.base64ToBytes(worker.bytesToBase64(payload));
      },
    });
    expectClean(receipt, 1000);
  }, SLOW);

  test("ledger chains verify at boundary lengths and reject a dropped claim", async () => {
    const keypair = generateAttestorKeypair();
    const chain: Claim[] = [];
    for (let seq = 1; seq <= 264; seq++) {
      chain.push(claimWith("ok", keypair, seq, chain.at(-1)?.entryHash ?? GENESIS_HASH));
    }
    const receipt = await fuzzSizes({
      target: "verifyLedgerChain",
      plan: COUNTS,
      fn: (n) => {
        const claims = chain.slice(0, n);
        const gap = [...claims.slice(0, -2), claims.at(-1)!];
        must(!verifyLedgerChain(gap, keypair.publicKeyPem).ok, "dropped claim accepted");
        const result = verifyLedgerChain(claims, keypair.publicKeyPem);
        return `${result.ok}:${result.headSeq}:${result.headHash}`;
      },
      oracle: (n) => `true:${n}:${chain[n - 1]!.entryHash}`,
    });
    expectClean(receipt, 39);
  }, SLOW);

  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const attest = (dir: string) =>
    attestSkillDirectory({
      dir,
      skillName: "boundary",
      sourceUrl: "https://github.com/acoyfellow/firstlight",
      privateKeyPem: privateKey,
    });

  test("skill attestation hashes file contents and rejects a flipped, added or missing last byte", async () => {
    const receipt = await withTempDirAsync((dir) => {
      const file = join(dir, "SKILL.md");
      return fuzzRoundtrip({
        target: "skill-attestation-bytes",
        plan: FULL,
        roundtrip: (payload) => {
          writeFileSync(file, payload);
          const attestation = attest(dir);
          must(attestation.files["SKILL.md"] === nodeSha(payload), "file digest differs");
          const check = () => verifySkillAttestation({ dir, attestation, publicKeyPem: publicKey });
          must(check().ok, "valid directory rejected");
          for (const bad of [flipLastByte(payload), payload.slice(0, -1), Buffer.concat([payload, Buffer.of(0)])]) {
            writeFileSync(file, bad);
            must(check().reason === "MANIFEST_HASH_MISMATCH", "tamper accepted");
          }
          return payload;
        },
      });
    });
    expectClean(receipt, 1000);
  }, SLOW);

  test("skill attestation hashes boundary counts of files", async () => {
    const receipt = await fuzzSizes({
      target: "skill-attestation-files",
      plan: { cliffs: [64, 128, 256, 512, 1024], edges: [] },
      fn: (n) =>
        withTempDir((dir) => {
          mkdirSync(join(dir, "sub"));
          for (let i = 0; i < n; i++) writeFileSync(join(dir, i % 2 ? "sub" : ".", `f${i}`), String(i));
          const attestation = attest(dir);
          const check = () => verifySkillAttestation({ dir, attestation, publicKeyPem: publicKey });
          must(check().ok, "valid directory rejected");
          const last = join(dir, (n - 1) % 2 ? "sub" : ".", `f${n - 1}`);
          rmSync(last);
          must(check().reason === "MANIFEST_HASH_MISMATCH", "missing file accepted");
          writeFileSync(last, String(n - 1));
          return hashSkillDirectory(dir).manifestSha256;
        }),
      oracle: (n) => {
        const names = Array.from({ length: n }, (_, i) => [i % 2 ? `sub/f${i}` : `f${i}`, nodeSha(String(i))]);
        return nodeSha(JSON.stringify(names.sort((a, b) => (a[0]! < b[0]! ? -1 : 1))));
      },
    });
    expectClean(receipt, 65);
  }, SLOW);

  test("Spore chunked writes reassemble across the 24,000-character base64 chunk edge", async () => {
    const receipt = await withTempDirAsync(async (dir) => {
      // Runs the adapter's real shell commands, so chunk joins are exercised, not mocked.
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(req) {
          const { cmd } = (await req.json()) as { cmd: string };
          const res = Bun.spawnSync(["sh", "-c", cmd], { cwd: dir });
          return Response.json({ exitCode: res.exitCode, stdout: "", stderr: res.stderr.toString() });
        },
      });
      try {
        const cfg = { baseUrl: `http://127.0.0.1:${server.port}`, box: "boundary" };
        return await fuzzSizes({
          target: "sporeWriteFile",
          // 18,000 bytes encode to exactly one 24,000-character chunk.
          plan: { ...FULL, edges: [18000, 36000, 54000] },
          fn: async (n) => {
            const payload = boundaryPayloads({ size: n, boundary: n, delta: 0, kind: "edge" })[0]!.payload;
            const result = await sporeWriteFile(cfg, "out.bin", payload);
            must(result.bytesWritten === n, "wrong byte count");
            return new Uint8Array(readFileSync(join(dir, "out.bin")));
          },
          oracle: (n) => boundaryPayloads({ size: n, boundary: n, delta: 0, kind: "edge" })[0]!.payload,
        });
      } finally {
        server.stop(true);
      }
    });
    expectClean(receipt, 143);
  }, SLOW);
});

async function withTempDirAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "fl-boundary-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
