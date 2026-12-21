import test from "node:test";
import assert from "node:assert/strict";
import { formatSummary } from "./format-summary.mjs";

test("formats clean 6/6 TEETH result with live Ed25519 badge", () => {
  const { markdown, outputs } = formatSummary(
    { killed: 6, evaluated: 6, survived: [], inconclusive: [], baselineRed: false, verdict: { label: "TEETH" } },
    {
      repo: "acoyfellow/cloudterm",
      sha: "ae257daab9024e9b",
      advisory: true,
      receipt: {
        ledgerUrl: "https://firstlight.customer0.dev/api/ledger?ledger=cloudterm-ci",
        entryHash: "c83dab8b5826a19919d2991fbbd8e055",
        keyId: "5dc896fba37854ba",
      },
    },
  );
  assert.equal(outputs.killed, "6");
  assert.equal(outputs.evaluated, "6");
  assert.equal(outputs.survived, "0");
  assert.equal(outputs.verdict, "TEETH");
  assert.equal(outputs.ledger_url, "https://firstlight.customer0.dev/api/ledger?ledger=cloudterm-ci");
  assert.equal(outputs.key_id, "5dc896fba37854ba");
  assert.match(markdown, /## Firstlight Verification — TEETH/);
  assert.match(markdown, /img\.shields\.io\/badge\/firstlight-/);
  assert.match(markdown, /Ed25519/);
  assert.match(markdown, /c83dab8b5826a199/);
});

test("renders surviving mutants table and fail-closed mode", () => {
  const { markdown, outputs } = formatSummary(
    {
      killed: 2,
      evaluated: 4,
      survived: [
        { file: "src/wcwidth.ts", line: 42, kind: "boundary", original: ">=", replacement: ">" },
        { file: "src/wcwidth.ts", line: 51, kind: "return", original: "return 2", replacement: "return 1" },
      ],
      inconclusive: [],
      baselineRed: false,
      verdict: { label: "SURVIVORS" },
    },
    { repo: "acoyfellow/cloudterm", sha: "1234567890abcdef", advisory: false, scoutUrl: "https://scout.customer0.dev" },
  );
  assert.equal(outputs.survived, "2");
  assert.match(markdown, /fail-closed/);
  assert.match(markdown, /### Surviving mutants/);
  assert.match(markdown, /`src\/wcwidth\.ts` \| 42 \| boundary/);
  assert.match(markdown, /scout\.customer0\.dev/);
});

test("handles baselineRed and empty diff honestly", () => {
  const red = formatSummary({ killed: 0, evaluated: 0, survived: [], inconclusive: [], baselineRed: true });
  assert.equal(red.outputs.baseline_red, "true");
  assert.match(red.markdown, /Baseline test command failed/);

  const empty = formatSummary({ killed: 0, evaluated: 0, survived: [], inconclusive: [], baselineRed: false });
  assert.equal(empty.outputs.verdict, "NO_MUTANTS");
  assert.match(empty.markdown, /No mutable lines were evaluated/);
});

test("omits Trust Report when no trustLedger is supplied", () => {
  const { markdown, outputs } = formatSummary(
    { killed: 6, evaluated: 6, survived: [], inconclusive: [], baselineRed: false, verdict: { label: "TEETH" } },
    { repo: "acoyfellow/cloudterm", sha: "ae257daab9024e9b" },
  );
  assert.doesNotMatch(markdown, /Trust Report/);
  assert.doesNotMatch(markdown, /Trusted \(TCB\)/);
  assert.equal(outputs.trust_proven, "0");
  assert.equal(outputs.trust_not_applicable, "0");
});

test("renders PDD 4-bucket Trust Report right below the Ed25519 badge (meta.trustLedger)", () => {
  const { markdown, outputs } = formatSummary(
    { killed: 6, evaluated: 6, survived: [], inconclusive: [], baselineRed: false, verdict: { label: "TEETH" } },
    {
      repo: "acoyfellow/cloudterm",
      sha: "ae257daab9024e9b",
      receipt: {
        ledgerUrl: "https://firstlight.customer0.dev/api/ledger?ledger=cloudterm-ci",
        entryHash: "c83dab8b5826a19919d2991fbbd8e055",
        keyId: "5dc896fba37854ba",
      },
      trustLedger: {
        proven: [{ claim: "wcwidth returns 0..2", evidence: "kani" }],
        tested: ["wide CJK = 2", "combining marks = 0"],
        trusted: ["Unicode tables"],
        notApplicable: ["network I/O"],
      },
    },
  );
  const lines = markdown.split("\n");
  const badgeIdx = lines.findIndex((l) => l.includes("img.shields.io/badge/firstlight-"));
  const reportIdx = lines.indexOf("### Trust Report");
  assert.ok(badgeIdx >= 0 && reportIdx === badgeIdx + 2, "Trust Report must follow the badge");
  assert.equal(lines[reportIdx + 2], "| Proven | Tested | Trusted (TCB) | Not applicable |");
  assert.equal(lines[reportIdx + 3], "|---|---|---|---|");
  assert.equal(lines[reportIdx + 4], "| **1** | **2** | **1** | **1** |");
  assert.equal(lines[reportIdx + 5], "| wcwidth returns 0..2 — _kani_ | wide CJK = 2 | Unicode tables | network I/O |");
  assert.equal(lines[reportIdx + 6], "|  | combining marks = 0 |  |  |");
  assert.ok(markdown.indexOf("Trust Report") < markdown.indexOf("**Subject:**"));
  assert.equal(outputs.trust_proven, "1");
  assert.equal(outputs.trust_tested, "2");
  assert.equal(outputs.trust_trusted, "1");
  assert.equal(outputs.trust_not_applicable, "1");
});

test("reads result.trustLedger in array form and escapes table-breaking content", () => {
  const { markdown, outputs } = formatSummary({
    killed: 1,
    evaluated: 1,
    survived: [],
    inconclusive: [],
    baselineRed: false,
    trustLedger: [
      { claim: "parser | lexer", bucket: "Proven" },
      { claim: "<script>x</script>", bucket: "TCB" },
      { claim: "gpu path", bucket: "not_applicable" },
      { claim: "ignored", bucket: "bogus" },
    ],
  });
  assert.match(markdown, /### Trust Report/);
  assert.match(markdown, /parser \\\| lexer/);
  assert.doesNotMatch(markdown, /<script>/);
  assert.equal(outputs.trust_proven, "1");
  assert.equal(outputs.trust_tested, "0");
  assert.equal(outputs.trust_trusted, "1");
  assert.equal(outputs.trust_not_applicable, "1");
});

test("CLI reads FIRSTLIGHT_TRUST_LEDGER file and degrades gracefully when missing", async () => {
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fl-trust-"));
  const resultPath = path.join(dir, "result.json");
  const ledgerPath = path.join(dir, "trust.json");
  const summaryPath = path.join(dir, "summary.md");
  fs.writeFileSync(resultPath, JSON.stringify({ killed: 2, evaluated: 2, survived: [], inconclusive: [], baselineRed: false }));
  fs.writeFileSync(ledgerPath, JSON.stringify({ buckets: { Proven: ["a"], Tested: ["b"], "Trusted (TCB)": ["c"], "Not applicable": ["d"] } }));
  const script = new URL("./format-summary.mjs", import.meta.url).pathname;
  const baseEnv = { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summaryPath };
  execFileSync(process.execPath, [script, resultPath], { env: { ...baseEnv, FIRSTLIGHT_TRUST_LEDGER: ledgerPath } });
  const summary = fs.readFileSync(summaryPath, "utf8");
  assert.match(summary, /### Trust Report/);
  assert.match(summary, /\| a \| b \| c \| d \|/);

  const out = execFileSync(process.execPath, [script, resultPath], {
    env: { ...baseEnv, FIRSTLIGHT_TRUST_LEDGER: path.join(dir, "missing.json") },
  }).toString();
  assert.doesNotMatch(out, /### Trust Report/);
  assert.match(out, /\*\*Trust ledger:\*\* could not read/);

  const none = execFileSync(process.execPath, [script, resultPath], { env: { PATH: process.env.PATH } }).toString();
  assert.doesNotMatch(none, /Trust/);
  fs.rmSync(dir, { recursive: true, force: true });
});
