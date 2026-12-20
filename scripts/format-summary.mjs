#!/usr/bin/env node
import fs from "node:fs";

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

  const lines = [
    `## Firstlight Verification — ${verdict}`,
    "",
    badgeMd,
    "",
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
  const { markdown, outputs } = formatSummary(result, {
    repo: process.env.GITHUB_REPOSITORY,
    sha: process.env.SUBJECT_SHA || process.env.GITHUB_SHA,
    advisory: process.env.FIRSTLIGHT_ADVISORY !== "false",
    scoutUrl: process.env.FIRSTLIGHT_SCOUT_URL || "",
    ledgerUrl: process.env.FIRSTLIGHT_LEDGER_URL || "",
    receipt,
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
