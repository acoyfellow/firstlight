#!/usr/bin/env node
import fs from "node:fs";

export const TRUST_BUCKETS = [
  { key: "proven", label: "Proven", aliases: ["proven"] },
  { key: "tested", label: "Tested", aliases: ["tested"] },
  { key: "trusted", label: "Trusted (TCB)", aliases: ["trusted", "tcb", "trusted (tcb)", "trustedtcb"] },
  { key: "notApplicable", label: "Not applicable", aliases: ["notapplicable", "not applicable", "not_applicable", "n/a", "na"] },
];

const MAX_TRUST_ROWS = 25;

function bucketKey(name) {
  const norm = String(name ?? "").trim().toLowerCase();
  const compact = norm.replace(/[\s_-]/g, "");
  for (const b of TRUST_BUCKETS) {
    if (b.aliases.includes(norm) || b.aliases.includes(compact) || b.key.toLowerCase() === compact) return b.key;
  }
  return null;
}

function cell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim()
    .slice(0, 80);
}

function itemText(item) {
  if (item == null) return "";
  if (typeof item === "string" || typeof item === "number") return cell(item);
  const claim = item.claim ?? item.name ?? item.id ?? item.title ?? "";
  const evidence = item.evidence ?? item.by ?? item.via ?? "";
  if (claim && evidence) return `${cell(claim)} — _${cell(evidence)}_`;
  return cell(claim || evidence);
}

/**
 * Normalize a PDD 4-bucket trust ledger into { proven, tested, trusted, notApplicable } string arrays.
 * Accepts either an object keyed by bucket ({ proven: [...], tested: [...], trusted: [...], notApplicable: [...] },
 * optionally nested under `buckets`) or an array of { claim, bucket, evidence? } entries.
 * Returns null when the input is absent or contains no recognizable buckets.
 */
export function normalizeTrustLedger(ledger) {
  if (ledger == null || typeof ledger !== "object") return null;
  const out = { proven: [], tested: [], trusted: [], notApplicable: [] };
  let recognized = false;
  const entries = Array.isArray(ledger) ? ledger : Array.isArray(ledger.claims) ? ledger.claims : null;
  if (entries) {
    for (const e of entries) {
      const k = bucketKey(e?.bucket ?? e?.status ?? e?.category);
      if (!k) continue;
      recognized = true;
      const t = itemText(e);
      if (t) out[k].push(t);
    }
  } else {
    const src = ledger.buckets && typeof ledger.buckets === "object" ? ledger.buckets : ledger;
    for (const [name, items] of Object.entries(src)) {
      const k = bucketKey(name);
      if (!k) continue;
      recognized = true;
      const list = Array.isArray(items) ? items : items == null ? [] : [items];
      for (const it of list) {
        const t = itemText(it);
        if (t) out[k].push(t);
      }
    }
  }
  return recognized ? out : null;
}

export function formatTrustReport(ledger) {
  const n = normalizeTrustLedger(ledger);
  if (!n) return [];
  const cols = TRUST_BUCKETS.map((b) => n[b.key]);
  const rows = Math.min(MAX_TRUST_ROWS, Math.max(0, ...cols.map((c) => c.length)));
  const lines = [
    "### Trust Report",
    "",
    `| ${TRUST_BUCKETS.map((b) => b.label).join(" | ")} |`,
    `|${TRUST_BUCKETS.map(() => "---").join("|")}|`,
    `| ${cols.map((c) => `**${c.length}**`).join(" | ")} |`,
  ];
  for (let i = 0; i < rows; i++) {
    lines.push(`| ${cols.map((c) => c[i] ?? "").join(" | ")} |`);
  }
  const hidden = cols.reduce((acc, c) => acc + Math.max(0, c.length - MAX_TRUST_ROWS), 0);
  if (hidden > 0) lines.push("", `_…and ${hidden} more trust-ledger entries._`);
  lines.push("", "_PDD trust ledger supplied by the subject repository; buckets are self-declared, not verified by Firstlight._");
  return lines;
}

export function formatSummary(result, meta = {}) {
  const killed = Number(result?.killed ?? 0);
  const evaluated = Number(result?.evaluated ?? 0);
  const survivedList = Array.isArray(result?.survived) ? result.survived : [];
  const survivedCount = typeof result?.survived === "number" ? result.survived : survivedList.length;
  const inconclusive = Array.isArray(result?.inconclusive) ? result.inconclusive : [];
  const baselineRed = Boolean(result?.baselineRed);
  const verdict = result?.verdict?.label || result?.verdict || (baselineRed ? "BASELINE_RED" : evaluated === 0 ? "NO_MUTANTS" : survivedCount === 0 && inconclusive.length === 0 ? "TEETH" : "SURVIVORS");

  const pct = evaluated > 0 ? Math.round((killed / evaluated) * 100) : 0;
  const sha = meta.sha ? `\`${String(meta.sha).slice(0, 12)}\`` : "`unknown`";
  const repo = meta.repo || result?.subjectId || "subject";
  const mode = meta.advisory === false ? "fail-closed" : "advisory";

  const receipt = meta.receipt || result?.receipt || null;
  const ledgerUrl = receipt?.ledgerUrl || meta.ledgerUrl || "";
  const entryHash = receipt?.entryHash || meta.entryHash || "";
  const keyId = receipt?.keyId || meta.keyId || "";

  const badgeColor = baselineRed || inconclusive.length > 0 ? "red" : evaluated === 0 ? "lightgrey" : survivedCount === 0 ? "brightgreen" : "yellow";
  const badgeLabel = encodeURIComponent(`${killed}/${evaluated} ${verdict}${entryHash ? " · Ed25519" : ""}`);
  const badgeImg = `https://img.shields.io/badge/firstlight-${badgeLabel}-${badgeColor}`;
  const badgeMd = ledgerUrl ? `[![Firstlight](${badgeImg})](${ledgerUrl})` : `![Firstlight](${badgeImg})`;

  const trustLedger = meta.trustLedger ?? result?.trustLedger ?? null;
  const trustNorm = normalizeTrustLedger(trustLedger);
  const trustLines = formatTrustReport(trustLedger);

  const lines = [
    `## Firstlight Verification — ${verdict}`,
    "",
    badgeMd,
    "",
    ...(trustLines.length ? [...trustLines, ""] : []),
    ...(meta.trustLedgerError ? [`> **Trust ledger:** ${cell(meta.trustLedgerError)}`, ""] : []),
    `- **Subject:** ${repo} @ ${sha} (${mode})`,
    `- **Bite rate:** **${killed}/${evaluated}** (${pct}%)`,
    `- **Survived:** ${survivedCount} · **Inconclusive:** ${inconclusive.length} · **Baseline red:** ${baselineRed}`,
  ];

  if (meta.scoutUrl) {
    lines.push(`- **Scout preview:** [${meta.scoutUrl}](${meta.scoutUrl}) · [scout.customer0.dev](https://scout.customer0.dev)`);
  }
  if (ledgerUrl) {
    const sigMeta = entryHash ? ` (\`entryHash: ${String(entryHash).slice(0, 16)}…\`, \`keyId: ${keyId || "?"}\`)` : "";
    lines.push(`- **Ed25519 receipt:** [${ledgerUrl}](${ledgerUrl})${sigMeta}`);
  } else {
    lines.push(`- **Attestor:** [firstlight.customer0.dev](https://firstlight.customer0.dev)`);
  }

  if (baselineRed) {
    lines.push("", "> **Warning:** Baseline test command failed before any mutation was injected. No mutations were counted as kills.");
  } else if (evaluated === 0) {
    lines.push("", "> **Note:** No mutable lines were evaluated in the scoped diff (empty or non-JS/TS diff).");
  }

  if (survivedList.length > 0) {
    lines.push("", "### Surviving mutants", "", "| File | Line | Kind | Mutation |", "|---|---:|---|---|");
    for (const m of survivedList.slice(0, 25)) {
      const file = String(m.file || m.path || "?");
      const line = m.line ?? "?";
      const kind = String(m.kind || m.mutator || "mutant");
      const orig = String(m.original ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 40);
      const repl = String(m.replacement ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 40);
      const diff = orig || repl ? `\`${orig}\` → \`${repl}\`` : "";
      lines.push(`| \`${file}\` | ${line} | ${kind} | ${diff} |`);
    }
    if (survivedList.length > 25) {
      lines.push("", `_…and ${survivedList.length - 25} more surviving mutants._`);
    }
  }

  return {
    markdown: lines.join("\n") + "\n",
    outputs: {
      killed: String(killed),
      evaluated: String(evaluated),
      survived: String(survivedCount),
      inconclusive: String(inconclusive.length),
      baseline_red: String(baselineRed),
      verdict: String(verdict),
      ledger_url: String(ledgerUrl),
      entry_hash: String(entryHash),
      key_id: String(keyId),
      trust_proven: String(trustNorm ? trustNorm.proven.length : 0),
      trust_tested: String(trustNorm ? trustNorm.tested.length : 0),
      trust_trusted: String(trustNorm ? trustNorm.trusted.length : 0),
      trust_not_applicable: String(trustNorm ? trustNorm.notApplicable.length : 0),
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const jsonPath = process.argv[2];
  if (!jsonPath) {
    console.error("Usage: format-summary.mjs <result.json> [receipt.json]");
    process.exit(1);
  }
  const result = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const receiptPath = process.argv[3];
  const receipt = receiptPath && fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, "utf8")) : null;
  let trustLedger;
  let trustLedgerError = "";
  const trustPath = process.env.FIRSTLIGHT_TRUST_LEDGER || "";
  if (trustPath) {
    try {
      trustLedger = JSON.parse(fs.readFileSync(trustPath, "utf8"));
      if (!normalizeTrustLedger(trustLedger)) trustLedgerError = "file contained no recognizable Proven/Tested/Trusted/Not applicable buckets.";
    } catch (err) {
      trustLedgerError = `could not read ${trustPath}: ${err?.message || err}`;
    }
  }
  const { markdown, outputs } = formatSummary(result, {
    repo: process.env.GITHUB_REPOSITORY,
    sha: process.env.SUBJECT_SHA || process.env.GITHUB_SHA,
    advisory: process.env.FIRSTLIGHT_ADVISORY !== "false",
    scoutUrl: process.env.FIRSTLIGHT_SCOUT_URL || "",
    ledgerUrl: process.env.FIRSTLIGHT_LEDGER_URL || "",
    receipt,
    ...(trustLedger !== undefined ? { trustLedger } : {}),
    ...(trustLedgerError ? { trustLedgerError } : {}),
  });

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  }
  if (process.env.GITHUB_OUTPUT) {
    const out = Object.entries(outputs).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
    fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
  }
  process.stdout.write(markdown);
}
