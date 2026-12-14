import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const candidateDir = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate";
const termlabDir = "/Users/jcoeyman/cloudflare/termlab";
const nmDist = `${termlabDir}/node_modules/cloudterm/dist`;
const backupDist = "/Users/jcoeyman/cloudflare/.context/firstlight/termlab-cloudterm-dist-bak";
const receiptsDir = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts";
mkdirSync(receiptsDir, { recursive: true });

function runCmd(cmd: string[], cwd: string): string {
  const res = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", timeout: 180_000 });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd.join(" ")}\n${res.stdout}\n${res.stderr}`);
  }
  return `${res.stdout}\n${res.stderr}`;
}

const candidateSha = runCmd(["git", "rev-parse", "HEAD"], candidateDir).trim();
console.log(`Building candidate ${candidateSha.slice(0, 8)}...`);
runCmd(["bun", "run", "build"], candidateDir);

if (existsSync(backupDist)) rmSync(backupDist, { recursive: true, force: true });
cpSync(nmDist, backupDist, { recursive: true });

try {
  rmSync(nmDist, { recursive: true, force: true });
  cpSync(`${candidateDir}/dist`, nmDist, { recursive: true });

  console.log("Running termlab conformance.ts (18 VT cases)...");
  console.log(runCmd(["bun", "bench/conformance.ts", "cloudterm"], termlabDir).trim());
  const conf = JSON.parse(readFileSync(`${termlabDir}/bench/.out/conformance-results.json`, "utf8"));

  console.log("Running termlab usability.ts (10 usability cases)...");
  console.log(runCmd(["bun", "bench/usability.ts", "cloudterm"], termlabDir).trim());
  const use = JSON.parse(readFileSync(`${termlabDir}/bench/.out/usability-results.json`, "utf8"));

  console.log("Running termlab ax.ts (DOM + AXTree + input accessibility)...");
  console.log(runCmd(["bun", "bench/ax.ts", "cloudterm"], termlabDir).trim());
  const ax = JSON.parse(readFileSync(`${termlabDir}/bench/.out/ax-results.json`, "utf8"));

  const cTerm = conf.terminals?.[0];
  const uTerm = use.terminals?.[0];
  const aTerm = ax.terminals?.[0];

  const receipt = {
    timestamp: new Date().toISOString(),
    candidateSha,
    conformance: {
      passed: cTerm?.passed ?? 0,
      tested: cTerm?.tested ?? 0,
      total: cTerm?.total ?? 18,
      failed: cTerm?.failed ?? [],
      pass: (cTerm?.passed ?? 0) === 18 && (cTerm?.total ?? 18) === 18,
    },
    usability: {
      passed: uTerm?.passed ?? 0,
      total: uTerm?.total ?? 10,
      failed: uTerm?.failed ?? [],
      pass: (uTerm?.passed ?? 0) === 10 && (uTerm?.total ?? 10) === 10,
    },
    accessibility: {
      innerTextMatched: aTerm?.reads?.innerText?.matched ?? 0,
      innerTextTotal: aTerm?.reads?.innerText?.total ?? 11,
      a11yMatched: aTerm?.reads?.accessibility?.matched ?? 0,
      a11yTotal: aTerm?.reads?.accessibility?.total ?? 11,
      apiMatched: aTerm?.reads?.api?.matched ?? 0,
      apiTotal: aTerm?.reads?.api?.total ?? 11,
      baselineA11yMatched: 10,
      canvas: Boolean(aTerm?.canvas),
      domNodes: aTerm?.domNodes ?? null,
      inputPassed: aTerm?.input?.passed ?? 0,
      inputTotal: aTerm?.input?.total ?? 8,
      pass:
        !aTerm?.canvas &&
        (aTerm?.reads?.innerText?.matched ?? 0) === (aTerm?.reads?.innerText?.total ?? 11) &&
        (aTerm?.reads?.accessibility?.matched ?? 0) >= 10 &&
        (aTerm?.reads?.api?.matched ?? 0) === (aTerm?.reads?.api?.total ?? 11) &&
        (aTerm?.input?.passed ?? 0) === (aTerm?.input?.total ?? 8),
    },
    raw: { conformance: cTerm, usability: uTerm, ax: aTerm },
  };

  writeFileSync(`${receiptsDir}/termlab-verify.json`, JSON.stringify(receipt, null, 2) + "\n");
  console.log("VERIFICATION SUMMARY:", JSON.stringify({
    candidateSha: receipt.candidateSha.slice(0, 8),
    conformance: `${receipt.conformance.passed}/${receipt.conformance.total}`,
    usability: `${receipt.usability.passed}/${receipt.usability.total}`,
    innerText: `${receipt.accessibility.innerTextMatched}/${receipt.accessibility.innerTextTotal}`,
    a11y: `${receipt.accessibility.a11yMatched}/${receipt.accessibility.a11yTotal}`,
    input: `${receipt.accessibility.inputPassed}/${receipt.accessibility.inputTotal}`,
    allPass: receipt.conformance.pass && receipt.usability.pass && receipt.accessibility.pass,
  }, null, 2));

  if (!receipt.conformance.pass || !receipt.usability.pass || !receipt.accessibility.pass) {
    process.exitCode = 1;
  }
} finally {
  rmSync(nmDist, { recursive: true, force: true });
  cpSync(backupDist, nmDist, { recursive: true });
  rmSync(backupDist, { recursive: true, force: true });
}
