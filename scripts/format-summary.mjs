#!/usr/bin/env node
import fs from "node:fs";

export function formatSummary(result, meta = {}) {
  const killed = Number(result?.killed ?? 0);
  const evaluated = Number(result?.evaluated ?? 0);
  const survivedList = Array.isArray(result?.survived) ? result.survived : [];
  const survivedCount = typeof result?.survived === "number" ? result.survived : survivedList.length;
  const inconclusive = Array.isArray(result?.inconclusive) ? result.inconclusive : [];
  const baselineRed = Boolean(result?.baselineRed);
  const verdict = result?.verdict?.label || (baselineRed ? "BASELINE_RED" : evaluated === 0 ? "NO_MUTANTS" : survivedCount === 0 && inconclusive.length === 0 ? "TEETH" : "SURVIVORS");

  const pct = evaluated > 0 ? Math.round((killed / evaluated) * 100) : 0;
  const sha = meta.sha ? `\`${String(meta.sha).slice(0, 12)}\`` : "`unknown`";
  const repo = meta.repo || "subject";
  const mode = meta.advisory === false ? "fail-closed" : "advisory";

  const lines = [
    `## Firstlight Verification — ${verdict}`,
    "",
    `- **Subject:** ${repo} @ ${sha} (${mode})`,
    `- **Bite rate:** **${killed}/${evaluated}** (${pct}%)`,
    `- **Survived:** ${survivedCount} · **Inconclusive:** ${inconclusive.length} · **Baseline red:** ${baselineRed}`,
  ];

  if (meta.scoutUrl) {
    lines.push(`- **Scout preview:** [${meta.scoutUrl}](${meta.scoutUrl}) · [scout.customer0.dev](https://scout.customer0.dev)`);
  }
  if (meta.ledgerUrl) {
    lines.push(`- **Ed25519 receipt:** [${meta.ledgerUrl}](${meta.ledgerUrl})`);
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
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const jsonPath = process.argv[2];
  if (!jsonPath) {
    console.error("Usage: format-summary.mjs <result.json>");
    process.exit(1);
  }
  const result = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const { markdown, outputs } = formatSummary(result, {
    repo: process.env.GITHUB_REPOSITORY,
    sha: process.env.SUBJECT_SHA || process.env.GITHUB_SHA,
    advisory: process.env.FIRSTLIGHT_ADVISORY !== "false",
    scoutUrl: process.env.FIRSTLIGHT_SCOUT_URL || "",
    ledgerUrl: process.env.FIRSTLIGHT_LEDGER_URL || "",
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
