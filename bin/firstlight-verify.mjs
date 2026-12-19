#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

export function parseArgs(argv) {
  const opts = {
    repo: ".",
    testCmd: "",
    files: "",
    base: "",
    min: 1,
    timeoutMs: 10000,
    teethBin: process.env.FIRSTLIGHT_TEETH || "",
    mutantBin: process.env.TEETH_MUTANT || "",
    attestUrl: "",
    ledger: "",
    advisory: false,
    json: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--test") opts.testCmd = argv[++i] ?? "";
    else if (a === "--files") opts.files = argv[++i] ?? "";
    else if (a === "--base") opts.base = argv[++i] ?? "";
    else if (a === "--min") opts.min = Number(argv[++i] ?? "1");
    else if (a === "--timeout-ms") opts.timeoutMs = Number(argv[++i] ?? "10000");
    else if (a === "--teeth") opts.teethBin = argv[++i] ?? "";
    else if (a === "--mutant") opts.mutantBin = argv[++i] ?? "";
    else if (a === "--attest") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        opts.attestUrl = next;
        i++;
      } else {
        opts.attestUrl = "https://firstlight.customer0.dev";
      }
    } else if (a === "--ledger") opts.ledger = argv[++i] ?? "";
    else if (a === "--advisory") opts.advisory = true;
    else if (a === "--json") opts.json = true;
    else if (!a.startsWith("-")) positional.push(a);
  }
  if (positional[0]) opts.repo = positional[0];
  return opts;
}

export function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}

export function buildAttestRequest({ subjectId, subjectSha, subjectDirty, report, reportDigest, minKilled }) {
  const killed = Number(report?.killed ?? 0);
  const evaluated = Number(report?.evaluated ?? 0);
  const survived = Array.isArray(report?.survived) ? report.survived.length : Number(report?.survived ?? 0);
  const inconclusive = Array.isArray(report?.inconclusive) ? report.inconclusive.length : Number(report?.inconclusive ?? 0);
  const baselineRed = Boolean(report?.baselineRed);

  const harnessCode = `// firstlight-verify report ${reportDigest}
export function measure({ payload }) {
  const killed = payload.killed;
  const evaluated = payload.evaluated;
  const survived = payload.survived;
  const inconclusive = payload.inconclusive;
  const baselineRed = payload.baselineRed;
  const minKilled = payload.minKilled;
  const defects = [];
  if (baselineRed) defects.push("BASELINE_RED");
  if (inconclusive > 0) defects.push("INCONCLUSIVE");
  if (evaluated === 0 || killed < minKilled) defects.push("TOOTHLESS_GATE");
  if (survived > 0 && !payload.allowSurvivors) defects.push("MUTANT_SURVIVED");
  const passed = defects.length === 0;
  return {
    passed,
    metrics: { killed, evaluated, survived, inconclusive },
    defectsDetected: defects,
    summary: killed + "/" + evaluated + " killed (" + survived + " survived)",
  };
}`;

  const basePayload = {
    killed,
    evaluated,
    survived,
    inconclusive,
    baselineRed,
    minKilled,
    allowSurvivors: true,
  };

  return {
    instrumentId: "firstlight-verify-v1",
    subjectId,
    subjectSha,
    subjectDirty,
    harnessCode,
    controlPayload: { ...basePayload, killed: Math.max(minKilled, 1), evaluated: Math.max(minKilled, 1), survived: 0, inconclusive: 0, baselineRed: false },
    candidatePayload: basePayload,
    requiredNumericMetrics: ["killed", "evaluated", "survived", "inconclusive"],
    plantedDefects: [
      {
        id: "planted-toothless-gate",
        description: "0 killed mutants must trigger TOOTHLESS_GATE",
        payload: { ...basePayload, killed: 0, evaluated: Math.max(evaluated, 1) },
        expectDefect: "TOOTHLESS_GATE",
      },
      {
        id: "planted-baseline-red",
        description: "failing baseline must trigger BASELINE_RED",
        payload: { ...basePayload, baselineRed: true },
        expectDefect: "BASELINE_RED",
      },
    ],
  };
}

export async function mintReceipt(attestUrl, ledger, request, fetchFn = fetch) {
  const base = attestUrl.replace(/\/+$/, "");
  const url = `${base}/api/attest?ledger=${encodeURIComponent(ledger)}`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Attest failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return {
    ledger,
    ledgerUrl: `${base}/api/ledger?ledger=${encodeURIComponent(ledger)}`,
    claimId: body?.claim?.id ?? body?.id ?? null,
    entryHash: body?.entryHash ?? body?.claim?.entryHash ?? null,
    keyId: body?.keyId ?? body?.claim?.keyId ?? null,
    verified: Boolean(body?.ok ?? body?.claim),
    raw: body,
  };
}

export function resolveTeethBin(explicit, repoDir) {
  if (explicit && existsSync(explicit)) return resolve(explicit);
  const candidates = [
    resolve(repoDir, "../teeth/bin/teeth.mjs"),
    resolve(process.cwd(), "../teeth/bin/teeth.mjs"),
    resolve(process.cwd(), ".firstlight/teeth/bin/teeth.mjs"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return "";
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.testCmd) {
    console.error("Usage: firstlight-verify <repoPath> --test '<cmd>' [--files a,b | --base origin/main] [--min 1] [--timeout-ms 10000] [--attest [url]] [--ledger name] [--advisory] [--json]");
    process.exit(2);
  }

  const repoDir = resolve(opts.repo);
  const subjectSha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const preStatus = execFileSync("git", ["-C", repoDir, "status", "--porcelain"], { encoding: "utf8" });
  const subjectDirty = preStatus.trim().length > 0;

  const teethBin = resolveTeethBin(opts.teethBin, repoDir);
  if (!teethBin) {
    console.error("Could not locate teeth/bin/teeth.mjs. Pass --teeth <path> or set FIRSTLIGHT_TEETH.");
    process.exit(2);
  }

  const args = [teethBin, "check", repoDir, "--test", opts.testCmd, "--min", String(opts.min), "--timeout-ms", String(opts.timeoutMs), "--json"];
  if (opts.files) args.push("--files", opts.files);
  else if (opts.base) args.push("--base", opts.base);
  else args.push("--base", "origin/main");

  const scratch = mkdtempSync(join(tmpdir(), "firstlight-verify-"));
  let reportRaw = "";
  let rc = 0;
  try {
    const env = { PATH: process.env.PATH || "", HOME: scratch };
    if (opts.mutantBin) env.TEETH_MUTANT = resolve(opts.mutantBin);
    const run = spawnSync(process.execPath, args, { env, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
    rc = run.status ?? 2;
    reportRaw = run.stdout || "";
    if (!reportRaw.trim() && run.stderr) {
      console.error(run.stderr);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const postStatus = execFileSync("git", ["-C", repoDir, "status", "--porcelain"], { encoding: "utf8" });
  if (postStatus !== preStatus) {
    console.error("ERROR: working tree changed during mutation run.");
    process.exit(2);
  }

  const report = JSON.parse(reportRaw);
  const reportDigest = sha256Hex(reportRaw);
  const repoName = basename(repoDir);
  const subjectId = opts.files ? `${repoName}:${opts.files}` : repoName;

  let receipt = null;
  if (opts.attestUrl) {
    const ledger = opts.ledger || `${repoName}-${subjectSha.slice(0, 8)}`;
    const req = buildAttestRequest({
      subjectId,
      subjectSha,
      subjectDirty,
      report,
      reportDigest,
      minKilled: opts.min,
    });
    receipt = await mintReceipt(opts.attestUrl, ledger, req);
  }

  const summary = {
    subjectId,
    subjectSha,
    subjectDirty,
    killed: Number(report.killed ?? 0),
    evaluated: Number(report.evaluated ?? 0),
    survived: Array.isArray(report.survived) ? report.survived.length : Number(report.survived ?? 0),
    inconclusive: Array.isArray(report.inconclusive) ? report.inconclusive.length : Number(report.inconclusive ?? 0),
    baselineRed: Boolean(report.baselineRed),
    verdict: report?.verdict?.label ?? "UNKNOWN",
    reportDigest,
    receipt: receipt ? { ledger: receipt.ledger, ledgerUrl: receipt.ledgerUrl, claimId: receipt.claimId, entryHash: receipt.entryHash, keyId: receipt.keyId } : null,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const pct = summary.evaluated > 0 ? Math.round((summary.killed / summary.evaluated) * 100) : 0;
    console.log(`Firstlight Verify — ${summary.verdict} (${summary.killed}/${summary.evaluated} = ${pct}%, survived=${summary.survived}, inconclusive=${summary.inconclusive})`);
    console.log(`Subject: ${summary.subjectId} @ ${summary.subjectSha.slice(0, 12)}${summary.subjectDirty ? " (dirty)" : ""}`);
    console.log(`Report SHA-256: ${summary.reportDigest}`);
    if (summary.receipt) {
      console.log(`Ed25519 Receipt: ${summary.receipt.claimId ?? "minted"} · ${summary.receipt.ledgerUrl}`);
    }
  }

  if (summary.baselineRed || summary.inconclusive > 0) process.exit(2);
  if (!opts.advisory && rc !== 0) process.exit(rc);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  });
}
