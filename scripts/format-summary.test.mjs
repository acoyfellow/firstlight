import test from "node:test";
import assert from "node:assert/strict";
import { formatSummary } from "./format-summary.mjs";

test("formats clean 6/6 TEETH result", () => {
  const { markdown, outputs } = formatSummary(
    { killed: 6, evaluated: 6, survived: [], inconclusive: [], baselineRed: false, verdict: { label: "TEETH" } },
    { repo: "acoyfellow/cloudterm", sha: "ae257daab9024e9b", advisory: true },
  );
  assert.equal(outputs.killed, "6");
  assert.equal(outputs.evaluated, "6");
  assert.equal(outputs.survived, "0");
  assert.equal(outputs.verdict, "TEETH");
  assert.match(markdown, /## Firstlight Verification — TEETH/);
  assert.match(markdown, /\*\*6\/6\*\* \(100%\)/);
  assert.match(markdown, /ae257daab902/);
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
