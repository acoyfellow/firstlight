import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bundleHarness,
  createAttestor,
  loadOrCreateKeypair,
  readLedgerJsonl,
  type AttestDefectSpec,
} from "./attestor.ts";
import { evaluateLedger, gitSubject, type InstrumentExpectation } from "./claim.ts";

export const FIRSTLIGHT_DIR = "/Users/jcoeyman/cloudflare/firstlight";
export const CANDIDATE_DIR = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate";
export const KEYS_DIR = "/Users/jcoeyman/cloudflare/.context/firstlight/keys";
export const LEDGER_PATH = "/Users/jcoeyman/cloudflare/.context/firstlight/claims.jsonl";

export interface HarnessSpec {
  readonly instrumentId: string;
  readonly harnessEntryFile: string;
  readonly plantedDefects: readonly AttestDefectSpec[];
  readonly requireStages?: boolean;
  readonly requiredNumericMetrics?: readonly string[];
  readonly timeoutMs?: number;
}

export function loadHarnessSpecs(subjectSha: string): HarnessSpec[] {
  return [
    {
      instrumentId: "cloudterm-grid-lifecycle",
      harnessEntryFile: `${FIRSTLIGHT_DIR}/harnesses/grid-lifecycle.ts`,
      requireStages: true,
      requiredNumericMetrics: ["resizeSpeedup", "serializeSpeedup", "materializedDuringReads"],
      plantedDefects: [
        {
          id: "planted-parity-corruption",
          description: "corrupts 1 byte of serialized output",
          payload: { corruptParity: true },
          expectDefect: "PARITY_MISMATCH",
        },
        {
          id: "planted-displaced-debt",
          description: "fast local resize with downstream serialize penalty exceeding local savings",
          payload: { forceLocalFastMs: 0.05, injectDisplacedDebt: true },
          expectDefect: "DISPLACED_DEBT",
        },
      ],
    },
    {
      instrumentId: "cloudterm-moonclimb-chrome",
      harnessEntryFile: `${FIRSTLIGHT_DIR}/harnesses/moonclimb-chrome.ts`,
      requiredNumericMetrics: ["rounds", "workloadsAt2x", "manyAt3x", "maxRegressionPct"],
      plantedDefects: [
        {
          id: "real-chrome-planted-canvas",
          description: "injects <canvas> into real Chrome moonclimb run",
          payload: { planted: "canvas" },
          expectDefect: "CANVAS_DETECTED",
        },
        {
          id: "real-chrome-planted-slowdown",
          description: "injects +55ms CPU regression into real Chrome moonclimb run",
          payload: { planted: "slowdown" },
          expectDefect: "REGRESSION_EXCEEDS_5PCT",
        },
      ],
    },
    {
      instrumentId: "cloudterm-termlab-verify",
      harnessEntryFile: `${FIRSTLIGHT_DIR}/harnesses/termlab-verify.ts`,
      requiredNumericMetrics: ["vtPassed", "usabilityPassed", "innerTextMatched"],
      plantedDefects: [
        {
          id: "planted-vt-regression",
          description: "drops VT conformance from 18/18 to 17/18",
          payload: {
            overrideReceipt: {
              candidateSha: subjectSha,
              conformance: { passed: 17, total: 18, pass: false },
              usability: { passed: 10, total: 10, pass: true },
              accessibility: { innerTextMatched: 11, a11yMatched: 10, inputPassed: 8, canvas: false, pass: true },
            },
          },
          expectDefect: "VT_CONFORMANCE_FAIL",
        },
      ],
    },
    {
      instrumentId: "cloudterm-spore-qjs",
      harnessEntryFile: `${FIRSTLIGHT_DIR}/harnesses/spore-qjs.ts`,
      requiredNumericMetrics: ["exitCode", "step"],
      plantedDefects: [
        {
          id: "planted-receipt-only-spore",
          description: "rejects receipt-only Spore check without real qjs execution",
          payload: {
            overrideReceipt: {
              candidateSha: subjectSha,
              executedCloudtermInQjs: false,
              verified: true,
              reproduce: { exitCode: 0, step: 10, durationMs: 100 },
              rewound: { ok: true },
            },
          },
          expectDefect: "NO_QJS_EXECUTION",
        },
      ],
    },
  ];
}

export async function verifyStoredClaims(ledgerPath = LEDGER_PATH, keysDir = KEYS_DIR) {
  const subject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
  const pubPath = join(keysDir, "attestor-public.pem");
  if (!existsSync(pubPath)) {
    return {
      subject,
      claims: [],
      keyId: null,
      ledger: {
        graduated: false,
        chainOk: false,
        chainReasons: ["MISSING_PUBLIC_KEY"],
        headHash: "0".repeat(64),
        verifiedCount: 0,
        totalRequired: 4,
        results: [],
      },
    };
  }
  const publicKeyPem = readFileSync(pubPath, "utf8");
  const claims = readLedgerJsonl(ledgerPath);
  const specs = loadHarnessSpecs(subject.sha);
  const expected: Record<string, InstrumentExpectation> = {};
  for (const s of specs) {
    const bundled = await bundleHarness(s.harnessEntryFile);
    expected[s.instrumentId] = {
      subjectSha: subject.sha,
      harnessHash: bundled.bundleHash,
      minPassRate: 0.8,
      requireIsolatedSubprocess: true,
    };
  }
  const ledger = evaluateLedger(claims, publicKeyPem, expected);
  return {
    subject,
    claims,
    keyId: claims.at(-1)?.keyId ?? null,
    ledger,
  };
}

async function main() {
  const cmd = process.argv[2] ?? "verify";
  if (cmd === "prove") {
    const subject = gitSubject("cloudterm-moonclimb", CANDIDATE_DIR);
    const keypair = loadOrCreateKeypair(KEYS_DIR);
    const attestor = createAttestor({ keypair, ledgerPath: LEDGER_PATH });
    const specs = loadHarnessSpecs(subject.sha);
    for (const s of specs) {
      const claim = await attestor.attest({
        instrumentId: s.instrumentId,
        harnessEntryFile: s.harnessEntryFile,
        subject,
        plantedDefects: s.plantedDefects,
        requireStages: s.requireStages,
        requiredNumericMetrics: s.requiredNumericMetrics,
        timeoutMs: s.timeoutMs,
      });
      console.log(
        `${claim.verdict} [seq=${claim.seq}] ${claim.instrumentId} sha=${claim.subjectSha.slice(0, 12)} order=[${claim.calibration.blindOrder?.join(",")}] (${claim.outcome.summary})`,
      );
    }
    const check = await verifyStoredClaims(LEDGER_PATH, KEYS_DIR);
    console.log(
      JSON.stringify(
        {
          graduated: check.ledger.graduated,
          chainOk: check.ledger.chainOk,
          verifiedCount: check.ledger.verifiedCount,
          totalRequired: check.ledger.totalRequired,
          keyId: keypair.keyId,
          subjectSha: check.subject.sha,
        },
        null,
        2,
      ),
    );
    if (!check.ledger.graduated) process.exit(1);
    return;
  }

  if (cmd === "verify") {
    const check = await verifyStoredClaims(LEDGER_PATH, KEYS_DIR);
    console.log(
      JSON.stringify(
        {
          subjectSha: check.subject.sha,
          subjectDirty: check.subject.dirty,
          keyId: check.keyId,
          ...check.ledger,
        },
        null,
        2,
      ),
    );
    if (!check.ledger.graduated || check.subject.dirty) process.exit(1);
    return;
  }

  console.error(`Unknown command: ${cmd}. Use "prove" or "verify".`);
  process.exit(2);
}

if (import.meta.main) {
  await main();
}
