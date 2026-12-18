import { randomInt } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  GENESIS_HASH,
  checkConservation,
  envFingerprint,
  generateAttestorKeypair,
  keyIdFromPublicPem,
  sealClaim,
  sha256,
  verifyLedgerChain,
  type AttestorKeypair,
  type CalibrationWitness,
  type Claim,
  type MeasurementOutcome,
  type Subject,
} from "./claim.ts";

export interface AttestDefectSpec {
  readonly id: string;
  readonly description: string;
  readonly payload: unknown;
  readonly expectDefect?: string;
}

export interface AttestRequest {
  readonly instrumentId: string;
  readonly harnessEntryFile: string;
  readonly subject: Subject;
  readonly controlPayload?: unknown;
  readonly candidatePayload?: unknown;
  readonly plantedDefects: readonly AttestDefectSpec[];
  readonly allowDirty?: boolean;
  readonly requireStages?: boolean;
  readonly requiredNumericMetrics?: readonly string[];
  readonly timeoutMs?: number;
}

export interface BundledHarness {
  readonly entryFile: string;
  readonly bundleCode: string;
  readonly bundleHash: string;
}

export function loadOrCreateKeypair(keyDir: string): AttestorKeypair {
  mkdirSync(keyDir, { recursive: true });
  const privPath = join(keyDir, "attestor-private.pem");
  const pubPath = join(keyDir, "attestor-public.pem");
  if (existsSync(privPath) && existsSync(pubPath)) {
    const privateKeyPem = readFileSync(privPath, "utf8");
    const publicKeyPem = readFileSync(pubPath, "utf8");
    return {
      privateKeyPem,
      publicKeyPem,
      keyId: keyIdFromPublicPem(publicKeyPem),
    };
  }
  const kp = generateAttestorKeypair();
  writeFileSync(privPath, kp.privateKeyPem, { mode: 0o600 });
  chmodSync(privPath, 0o600);
  writeFileSync(pubPath, kp.publicKeyPem, { mode: 0o644 });
  return kp;
}

export function readLedgerJsonl(ledgerPath: string): Claim[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, "utf8").trim();
  if (!raw) return [];
  return raw
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((line) => JSON.parse(line) as Claim);
}

export async function bundleHarness(entryFile: string): Promise<BundledHarness> {
  const built = await Bun.build({
    entrypoints: [entryFile],
    target: "bun",
    format: "esm",
    minify: false,
  });
  if (!built.success) {
    throw new Error(`Harness bundle failed for ${entryFile}: ${built.logs.map((l) => l.message).join("; ")}`);
  }
  const bundleCode = await built.outputs[0]!.text();
  return {
    entryFile,
    bundleCode,
    bundleHash: sha256(bundleCode),
  };
}

function shuffleCrypto<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

const OUTCOME_PREFIX = "FIRSTLIGHT_ARM_OUTCOME:";

function executeArmIsolated(
  bundleCode: string,
  armInput: { subjectSha: string; payload: unknown },
  timeoutMs: number,
): MeasurementOutcome {
  const armDir = mkdtempSync(join(tmpdir(), "firstlight-arm-"));
  try {
    const harnessPath = join(armDir, "harness.mjs");
    const runnerPath = join(armDir, "runner.mjs");
    writeFileSync(harnessPath, bundleCode, "utf8");
    writeFileSync(
      runnerPath,
      `import * as mod from "./harness.mjs";
const raw = await new Response(Bun.stdin.stream()).text();
const input = JSON.parse(raw);
const fn = mod.measure ?? mod.default;
if (typeof fn !== "function") throw new Error("Harness must export measure(input)");
const out = await fn(input);
process.stdout.write(${JSON.stringify(OUTCOME_PREFIX)} + JSON.stringify(out) + "\\n");
`,
      "utf8",
    );

    const res = spawnSync("bun", ["run", runnerPath], {
      cwd: armDir,
      input: JSON.stringify(armInput),
      encoding: "utf8",
      timeout: timeoutMs,
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? armDir,
        TMPDIR: armDir,
        FIRSTLIGHT_SANDBOX: "1",
      },
    });

    if (res.status !== 0) {
      return {
        passed: false,
        defectsDetected: ["SANDBOX_EXEC_FAILED"],
        metrics: {},
        summary: `sandbox exit=${res.status}: ${(res.stderr || res.stdout || "").trim().slice(0, 240)}`,
      };
    }

    const line = (res.stdout ?? "")
      .split("\n")
      .find((l) => l.startsWith(OUTCOME_PREFIX));
    if (!line) {
      return {
        passed: false,
        defectsDetected: ["MISSING_OUTCOME_MARKER"],
        metrics: {},
        summary: "sandbox produced no outcome marker",
      };
    }
    return JSON.parse(line.slice(OUTCOME_PREFIX.length)) as MeasurementOutcome;
  } finally {
    rmSync(armDir, { recursive: true, force: true });
  }
}

export interface Attestor {
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly ledgerPath: string;
  attest(req: AttestRequest): Promise<Claim>;
  readLedger(): Claim[];
}

export function createAttestor(opts: { keypair: AttestorKeypair; ledgerPath: string }): Attestor {
  const { keypair, ledgerPath } = opts;

  return {
    publicKeyPem: keypair.publicKeyPem,
    keyId: keypair.keyId,
    ledgerPath,

    readLedger(): Claim[] {
      return readLedgerJsonl(ledgerPath);
    },

    async attest(req: AttestRequest): Promise<Claim> {
      if (req.plantedDefects.length === 0) {
        throw new Error(`Attest request for ${req.instrumentId} requires >=1 planted defect`);
      }

      const existing = readLedgerJsonl(ledgerPath);
      const chainCheck = verifyLedgerChain(existing, keypair.publicKeyPem);
      if (!chainCheck.ok) {
        throw new Error(`Refusing to append to corrupted ledger: ${chainCheck.reasons.join("; ")}`);
      }
      const nextSeq = existing.length + 1;
      const prevHash = existing.length > 0 ? existing.at(-1)!.entryHash : GENESIS_HASH;

      const bundled = await bundleHarness(req.harnessEntryFile);
      const timeoutMs = req.timeoutMs ?? 90_000;

      type ArmSpec =
        | { kind: "control"; id: "control"; payload: unknown }
        | { kind: "candidate"; id: "candidate"; payload: unknown }
        | { kind: "defect"; id: string; payload: unknown; expectDefect?: string };

      const arms: ArmSpec[] = [
        { kind: "control", id: "control", payload: req.controlPayload ?? {} },
        ...req.plantedDefects.map((d) => ({
          kind: "defect" as const,
          id: d.id,
          payload: d.payload,
          expectDefect: d.expectDefect,
        })),
        { kind: "candidate", id: "candidate", payload: req.candidatePayload ?? {} },
      ];

      const shuffled = shuffleCrypto(arms);
      const blindOrder = shuffled.map((a) => (a.kind === "defect" ? `defect:${a.id}` : a.kind));
      const results = new Map<string, MeasurementOutcome>();

      for (const arm of shuffled) {
        const outcome = executeArmIsolated(
          bundled.bundleCode,
          { subjectSha: req.subject.sha, payload: arm.payload },
          timeoutMs,
        );
        results.set(arm.kind === "defect" ? `defect:${arm.id}` : arm.kind, outcome);
      }

      const controlOutcome = results.get("control")!;
      const controlCons = checkConservation(controlOutcome.stages);
      const controlNumericCount = Object.values(controlOutcome.metrics).filter(
        (v) => typeof v === "number" && Number.isFinite(v),
      ).length;
      const controlPassed =
        controlOutcome.passed &&
        !controlCons.displacedDebt &&
        !controlCons.netRegressed &&
        controlNumericCount > 0;

      const defects = req.plantedDefects.map((d) => {
        const out = results.get(`defect:${d.id}`)!;
        const cons = checkConservation(out.stages);
        const rejected = !out.passed || cons.displacedDebt || cons.netRegressed;
        const tagOk =
          !d.expectDefect ||
          (out.defectsDetected?.includes(d.expectDefect) ?? false) ||
          (d.expectDefect === "DISPLACED_DEBT" && cons.displacedDebt);
        return {
          id: d.id,
          caught: rejected && tagOk,
          outcomeSummary: out.summary,
        };
      });

      const calibration: CalibrationWitness = {
        instrumentId: req.instrumentId,
        harnessHash: bundled.bundleHash,
        blindOrder,
        isolatedSubprocess: true,
        controlPassed,
        defects,
        passed: controlPassed && defects.every((d) => d.caught),
        timestamp: new Date().toISOString(),
      };

      const candidateOutcome = results.get("candidate")!;
      const claim = sealClaim({
        seq: nextSeq,
        prevHash,
        instrumentId: req.instrumentId,
        harnessHash: bundled.bundleHash,
        subjectId: req.subject.id,
        subjectSha: req.subject.sha,
        subjectDirty: req.subject.dirty,
        envFingerprint: envFingerprint(),
        calibration,
        outcome: candidateOutcome,
        keypair,
        allowDirty: req.allowDirty,
        requireStages: req.requireStages,
        requiredNumericMetrics: req.requiredNumericMetrics,
      });

      mkdirSync(dirname(ledgerPath), { recursive: true });
      appendFileSync(ledgerPath, JSON.stringify(claim) + "\n", "utf8");
      return claim;
    },
  };
}
