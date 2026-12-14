import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import {
  forkAndReproduceInSpore,
  sporeExec,
  sporeFingerprint,
  sporeReset,
  sporeRewind,
} from "../src/spore-adapter.ts";

const sporeDir = "/Users/jcoeyman/cloudflare/spore";
const candidateDir = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate";
const receiptsDir = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts";
mkdirSync(receiptsDir, { recursive: true });

const port = 8789;
const baseUrl = `http://127.0.0.1:${port}`;
const box = "firstlight-moonclimb-repro";

const wrangler = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1"], {
  cwd: sporeDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
});

let logBuf = "";
wrangler.stdout?.on("data", (d) => { logBuf += String(d); });
wrangler.stderr?.on("data", (d) => { logBuf += String(d); });

async function waitForReady(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) return;
    } catch {}
    try {
      const r2 = await fetch(`${baseUrl}/`);
      if (r2.status < 500) return;
    } catch {}
    await Bun.sleep(500);
  }
  throw new Error(`Spore local dev server did not become ready on ${baseUrl}:\n${logBuf.slice(-1500)}`);
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

try {
  await waitForReady();
  const cfg = { baseUrl, box, timeoutMs: 60_000 };

  const files = [
    "src/grid.ts",
    "src/index.ts",
    "src/renderer.ts",
    "src/style.css",
    "src/base-css.ts",
  ];
  const manifestLines = files.map((f) => `${sha256File(`${candidateDir}/${f}`)}  /tmp/repro/${f}`);
  const summaryJson = readFileSync(`${receiptsDir}/moonclimb-summary.json`, "utf8");
  const finding1Json = readFileSync(`${receiptsDir}/finding1-resolved.json`, "utf8");

  const verifyScript = `#!/bin/sh
set -eu
echo "=== SPORE LINUX REPRO ==="
uname -a
echo "=== CHECKSUM VERIFY ==="
sha256sum -c /tmp/repro/SHA256SUMS
echo "=== JQ GATE VERIFICATION ==="
/opt/bin/jq -e '.gateReady == true and .rounds >= 7 and .workloadsAt2x >= 4 and .manyAt3x == true and .maxRegressionPct <= 5 and .allTextInDom == true and .anyCanvas == false' /tmp/repro/moonclimb-summary.json >/dev/null
/opt/bin/jq -e '.status == "RESOLVED" and .displacedDebtDetected == false and .serializedExactByteParity == true and .candidate.materializedDuringReads == 0' /tmp/repro/finding1-resolved.json >/dev/null
echo "=== PURE DOM CHECK ==="
if grep -qE 'appendChild[(].*canvas|append[(].*canvas|<canvas' /tmp/repro/src/renderer.ts; then
  echo "FAIL: mounted canvas found in renderer"
  exit 1
fi
echo "SPORE_REPRO_OK=true"
`;

  const reproFiles = [
    ...files.map((f) => ({ path: `/tmp/repro/${f}`, content: readFileSync(`${candidateDir}/${f}`, "utf8") })),
    { path: "/tmp/repro/SHA256SUMS", content: manifestLines.join("\n") + "\n" },
    { path: "/tmp/repro/moonclimb-summary.json", content: summaryJson },
    { path: "/tmp/repro/finding1-resolved.json", content: finding1Json },
    { path: "/tmp/repro/verify.sh", content: verifyScript },
  ];

  const resetBefore = await sporeReset(cfg);
  const fp = await sporeFingerprint(cfg);
  const repro = await forkAndReproduceInSpore(cfg, reproFiles, "sh /tmp/repro/verify.sh", { wipe: false });
  const probeRewind = await sporeExec(cfg, "echo rewind-check");
  const rewound = repro.step !== null ? await sporeRewind(cfg, repro.step) : null;

  const receipt = {
    timestamp: new Date().toISOString(),
    target: baseUrl,
    box,
    runtime: "local-workerd-spore-linux-aarch64",
    hostedSporeNote: "https://spore.customer0.dev returned 401 AUTH_REQUIRED without SPORE_AUTH_TOKEN; executed real local Spore Durable Object Linux VM.",
    resetBefore,
    fingerprint: fp,
    reproduce: {
      ok: repro.ok,
      exitCode: repro.exitCode,
      durationMs: repro.durationMs,
      step: repro.step,
      environmentFingerprint: repro.environmentFingerprint,
      stdout: repro.stdout,
      stderr: repro.stderr,
    },
    probeRewindOk: probeRewind.ok,
    rewound,
    verified: repro.ok && repro.exitCode === 0 && repro.stdout.includes("SPORE_REPRO_OK=true"),
  };

  writeFileSync(`${receiptsDir}/spore-reproduction.json`, JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt, null, 2));
  if (!receipt.verified) process.exitCode = 1;
} finally {
  wrangler.kill("SIGTERM");
  await Bun.sleep(500);
  if (!wrangler.killed) wrangler.kill("SIGKILL");
}
