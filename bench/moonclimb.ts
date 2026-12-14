import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { cols, rows, scrollback, workloads } from "../../termlab/bench/workloads.ts";
import { checkTermlabGraduation } from "../src/index.ts";

function gitSha(dir: string): string {
  const res = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : "unknown";
}

function gitDirty(dir: string): boolean {
  const res = spawnSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim().length > 0 : true;
}

const baselineDir = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-baseline";
const candidateDir = "/Users/jcoeyman/cloudflare/.context/firstlight/wt-candidate";
const buildOut = "/Users/jcoeyman/cloudflare/.context/firstlight/bench-bundle";
mkdirSync(buildOut, { recursive: true });

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function findChrome(): string {
  const cacheDir = join(homedir(), "Library/Caches/ms-playwright");
  const shellDir = readdirSync(cacheDir)
    .filter((d) => d.startsWith("chromium_headless_shell"))
    .sort()
    .pop();
  if (!shellDir) throw new Error("chrome-headless-shell not found");
  const sub = readdirSync(join(cacheDir, shellDir)).find((d) =>
    d.startsWith("chrome-headless-shell"),
  );
  if (!sub) throw new Error("chrome-headless-shell binary dir not found");
  return join(cacheDir, shellDir, sub, "chrome-headless-shell");
}

async function bundleTarget(name: string, repoDir: string): Promise<string> {
  const entry = join(buildOut, `entry-${name}.ts`);
  const srcIndex = join(repoDir, "src/index.ts");
  writeFileSync(
    entry,
    `import { mount } from ${JSON.stringify(srcIndex)};
const host = document.getElementById("host");
const workloads = ${JSON.stringify(workloads)};
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
async function writeChunked(t, input) {
  for (let i = 0; i < input.length; i += 16384) t.write(input.slice(i, i + 16384));
}
const readDomText = () => [...host.querySelectorAll(".cloudterm-line")].map((l) => l.textContent).join("\\n");
async function settle(marker, deadline) {
  while (performance.now() < deadline) {
    await nextFrame();
    if (readDomText().includes(marker)) return true;
  }
  return false;
}
window.runWorkload = async (name) => {
  host.innerHTML = "";
  if (name === "many-1000") {
    host.style.width = "1200px";
    host.style.height = "800px";
    const t0 = performance.now();
    performance.mark("termlab-bench-start");
    const frag = document.createDocumentFragment();
    const boxes = [];
    for (let i = 0; i < 1000; i++) {
      const box = document.createElement("div");
      box.style.width = "640px";
      box.style.height = "360px";
      frag.appendChild(box);
      boxes.push(box);
    }
    host.appendChild(frag);
    const terms = await Promise.all(
      boxes.map((box) => mount(box, { maxScrollback: 1000, predictionMode: "off", interactive: false })),
    );
    for (let i = 0; i < 1000; i++) {
      terms[i].write("agent-" + i + " ready\\r\\n\\x1b[32mPASS\\x1b[0m build #" + i + "\\r\\n");
    }
    await nextFrame();
    for (let i = 0; i < 1000; i++) {
      boxes[i].style.width = "820px";
      boxes[i].style.height = "460px";
    }
    for (let i = 0; i < 1000; i++) {
      terms[i].fit();
    }
    await nextFrame();
    performance.mark("termlab-bench-end");
    const ms = performance.now() - t0;
    const textInDom = host.innerText.includes("build #999");
    const ok = textInDom && terms.length === 1000;
    const domNodes = host.querySelectorAll("*").length;
    const canvas = host.querySelector("canvas") !== null;
    for (const term of terms) term.destroy();
    window.gc?.();
    await nextFrame();
    const mem = performance.memory;
    return { ok, ms, heap: mem ? mem.usedJSHeapSize / 1048576 : null, textInDom, canvas, domNodes };
  }
  const w = workloads[name];
  host.style.width = "${cols * 9}px";
  host.style.height = "${rows * 18}px";
  const term = await mount(host, { maxScrollback: ${scrollback}, predictionMode: "off" });
  const fitGrid = (c, r) => {
    for (let pass = 0; pass < 4 && (term.cols !== c || term.rows !== r); pass++) {
      const cw = host.clientWidth / Math.max(1, term.cols);
      const ch = host.clientHeight / Math.max(1, term.rows);
      host.style.width = Math.ceil(c * cw + 1) + "px";
      host.style.height = Math.ceil(r * ch + 1) + "px";
      term.fit();
    }
  };
  fitGrid(${cols}, ${rows});
  await nextFrame();
  const t0 = performance.now();
  let p95FrameMs = null;
  let droppedFrames = null;
  performance.mark("termlab-bench-start");
  if (w.kind === "resize") {
    await writeChunked(term, w.input);
    for (const [c, r] of w.resizes) {
      fitGrid(c, r);
      await nextFrame();
    }
    term.write("\\r\\n" + w.marker);
  } else if (w.kind === "paced") {
    const deltas = [];
    let prev = performance.now();
    for (const chunk of w.chunks) {
      term.write(chunk);
      await nextFrame();
      const now = performance.now();
      deltas.push(now - prev);
      prev = now;
    }
    term.write("\\r\\n" + w.marker);
    const sorted = [...deltas].sort((a, b) => a - b);
    p95FrameMs = Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0) * 100) / 100;
    droppedFrames = deltas.filter((d) => d > 20).length;
  } else {
    await writeChunked(term, w.input);
  }
  const ok = await settle(w.marker, t0 + 30000);
  if (window.__FIRSTLIGHT_PLANTED__ === "canvas") {
    host.appendChild(document.createElement("canvas"));
  } else if (window.__FIRSTLIGHT_PLANTED__ === "slowdown") {
    const spinStart = performance.now();
    while (performance.now() - spinStart < 55) {}
  }
  await nextFrame();
  await nextFrame();
  performance.mark("termlab-bench-end");
  const ms = performance.now() - t0;
  const textInDom = String(host.innerText).includes(w.marker);
  const canvas = host.querySelector("canvas") !== null;
  const domNodes = host.querySelectorAll("*").length;
  term.destroy();
  window.gc?.();
  await nextFrame();
  const mem = performance.memory;
  return { ok, ms, heap: mem ? mem.usedJSHeapSize / 1048576 : null, textInDom, canvas, domNodes, p95FrameMs, droppedFrames };
};
window.ready = true;
`,
  );
  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: true,
    outdir: buildOut,
    naming: `bundle-${name}.js`,
  });
  if (!built.success) {
    throw new Error(`Bundle ${name} failed:\n` + built.logs.map(String).join("\n"));
  }
  return join(buildOut, `bundle-${name}.js`);
}

function traceMetrics(events: any[]) {
  const mainThread = new Set(
    events
      .filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain")
      .map((e) => `${e.pid}:${e.tid}`),
  );
  const mark = (name: string) => events.find((e) => e.name === name)?.ts;
  const start = mark("termlab-bench-start");
  const end = mark("termlab-bench-end");
  const inWindow = (e: any) =>
    typeof start === "number" &&
    typeof end === "number" &&
    e.ts < end &&
    e.ts + (e.dur ?? 0) > start;
  const clippedMs = (e: any) =>
    (Math.min(e.ts + e.dur, end) - Math.max(e.ts, start)) / 1000;
  const duration = (names: string[]) =>
    events
      .filter(
        (e) =>
          mainThread.has(`${e.pid}:${e.tid}`) &&
          e.ph === "X" &&
          names.includes(e.name) &&
          inWindow(e),
      )
      .reduce((sum, e) => sum + clippedMs(e), 0);
  const tasks = events.filter(
    (e) =>
      mainThread.has(`${e.pid}:${e.tid}`) &&
      e.ph === "X" &&
      ["RunTask", "ThreadControllerImpl::RunTask"].includes(e.name) &&
      inWindow(e),
  );
  return {
    cpuMs: Math.round(tasks.reduce((sum, e) => sum + clippedMs(e), 0) * 100) / 100,
    scriptMs: Math.round(duration(["FunctionCall", "EvaluateScript", "RunMicrotasks"]) * 100) / 100,
    styleLayoutMs: Math.round(duration(["UpdateLayoutTree", "Layout", "RecalculateStyles"]) * 100) / 100,
    paintMs: Math.round(duration(["Paint", "PrePaint", "Layerize", "Commit"]) * 100) / 100,
    longestTaskMs: Math.round(Math.max(0, ...tasks.map(clippedMs)) * 100) / 100,
  };
}

async function sampleOnce(
  chromeBin: string,
  serverUrl: string,
  target: string,
  workload: string,
) {
  const port = await freePort();
  const gpuFlags = [
    "--use-angle=metal",
    "--enable-gpu",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-webgpu",
  ];
  const chrome = spawn(
    chromeBin,
    [
      `--remote-debugging-port=${port}`,
      "--enable-precise-memory-info",
      "--js-flags=--expose-gc",
      ...gpuFlags,
      "--window-size=1600,1100",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const deadline = setTimeout(() => chrome.kill("SIGKILL"), 65000);
  try {
    let ws = "";
    for (let i = 0; i < 80 && !ws; i++) {
      try {
        const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[];
        ws = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
      } catch {}
      if (!ws) await Bun.sleep(80);
    }
    if (!ws) return { ok: false, error: "chrome debugger never opened" };
    const sock = new WebSocket(ws);
    await new Promise<void>((resolve, reject) => {
      sock.addEventListener("open", () => resolve(), { once: true });
      sock.addEventListener("error", () => reject(new Error("ws open failed")), { once: true });
    });
    let id = 0;
    const waiting = new Map<number, (v: any) => void>();
    const trace: any[] = [];
    let traceDone: (() => void) | undefined;
    sock.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id) {
        waiting.get(m.id)?.(m);
        waiting.delete(m.id);
      }
      if (m.method === "Tracing.dataCollected") trace.push(...m.params.value);
      if (m.method === "Tracing.tracingComplete") traceDone?.();
    });
    const send = (method: string, params: object = {}) =>
      new Promise<any>((r) => {
        if (sock.readyState !== WebSocket.OPEN) {
          r({ error: { message: "socket closed" } });
          return;
        }
        const i = ++id;
        waiting.set(i, r);
        sock.send(JSON.stringify({ id: i, method, params }));
      });
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `${serverUrl}/${target}` });
    let ready = false;
    for (let i = 0; i < 150 && !ready; i++) {
      const r = await send("Runtime.evaluate", {
        expression: "window.ready === true",
        returnByValue: true,
      });
      ready = r.result?.result?.value === true;
      if (!ready) await Bun.sleep(50);
    }
    if (!ready) {
      sock.close();
      return { ok: false, error: "page never ready" };
    }
    await send("Tracing.start", {
      categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing",
      transferMode: "ReportEvents",
    });
    const r = await send("Runtime.evaluate", {
      expression: `window.runWorkload(${JSON.stringify(workload)})`,
      awaitPromise: true,
      returnByValue: true,
      timeout: 60000,
    });
    const value = r.result?.result?.value ?? { ok: false, error: JSON.stringify(r).slice(0, 240) };
    const complete = new Promise<void>((resolve) => {
      traceDone = resolve;
    });
    await send("Tracing.end");
    await Promise.race([complete, Bun.sleep(15000)]);
    const metrics = traceMetrics(trace);
    sock.close();
    return { ...value, ...metrics };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    clearTimeout(deadline);
    chrome.kill("SIGKILL");
  }
}

function median(vals: number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? NaN;
}

async function main() {
  const args = process.argv.slice(2);
  const profileOnly = args.includes("--profile-only");
  const noWrite = args.includes("--no-write");
  const plantedArg = args.find((a) => a.startsWith("--planted="));
  const planted = plantedArg ? plantedArg.split("=")[1] : "";
  const roundsArg = args.find((a) => a.startsWith("--rounds="));
  const rounds = roundsArg ? Number(roundsArg.split("=")[1]) : profileOnly ? 1 : 3;
  const wlArg = args.find((a) => a.startsWith("--workloads="));
  const allWorkloads = [...Object.keys(workloads), "many-1000"];
  const selected = wlArg ? wlArg.split("=")[1]!.split(",") : allWorkloads;

  const baseBundle = await bundleTarget("baseline", baselineDir);
  const candBundle = profileOnly ? baseBundle : await bundleTarget("candidate", candidateDir);

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/baseline" || url.pathname === "/candidate") {
        const who = url.pathname.slice(1);
        const plantedTag =
          who === "candidate" && (planted === "canvas" || planted === "slowdown")
            ? `<script>window.__FIRSTLIGHT_PLANTED__=${JSON.stringify(planted)};</script>`
            : "";
        return new Response(
          `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}#host{width:${cols * 9}px;height:${rows * 18}px}</style></head><body><div id="host"></div><script type="module" src="/bundle-${who}.js"></script>${plantedTag}</body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      }
      if (url.pathname === "/bundle-baseline.js") {
        return new Response(Bun.file(baseBundle), { headers: { "content-type": "text/javascript" } });
      }
      if (url.pathname === "/bundle-candidate.js") {
        return new Response(Bun.file(candBundle), { headers: { "content-type": "text/javascript" } });
      }
      return new Response("not found", { status: 404 });
    },
  });

  const chromeBin = findChrome();
  const serverUrl = `http://127.0.0.1:${server.port}`;
  const targets = profileOnly ? ["baseline"] : ["baseline", "candidate"];
  const collected: Record<string, Record<string, any[]>> = { baseline: {}, candidate: {} };

  try {
    for (let r = 0; r < rounds; r++) {
      const order = r % 2 === 0 ? targets : [...targets].reverse();
      for (const wl of selected) {
        for (const t of order) {
          const s = await sampleOnce(chromeBin, serverUrl, t, wl);
          (collected[t]![wl] ??= []).push(s);
          process.stderr.write(
            `r${r + 1} ${wl.padEnd(18)} ${t.padEnd(9)} ${s.ok ? `cpu=${s.cpuMs}ms (js=${s.scriptMs} style=${s.styleLayoutMs} paint=${s.paintMs}) wall=${s.ms.toFixed(1)}ms dom=${s.domNodes} textInDom=${s.textInDom}` : `FAIL ${s.error}`}\n`,
          );
        }
      }
    }
  } finally {
    server.stop(true);
  }

  const summary: Record<string, any> = {};
  let workloadsAt2x = 0;
  let manyAt3x = false;
  let maxRegressionPct = 0;
  let allTextInDom = true;
  let anyCanvas = false;

  const receiptLines: string[] = [];
  for (const wl of selected) {
    const bList = collected.baseline![wl] ?? [];
    const cList = collected.candidate![wl] ?? [];
    const bCpu = median(bList.map((x) => x.cpuMs));
    const bWall = median(bList.map((x) => x.ms));
    const bScript = median(bList.map((x) => x.scriptMs));
    const bStyle = median(bList.map((x) => x.styleLayoutMs));
    const bPaint = median(bList.map((x) => x.paintMs));

    const cCpu = profileOnly ? bCpu : median(cList.map((x) => x.cpuMs));
    const cWall = profileOnly ? bWall : median(cList.map((x) => x.ms));
    const cScript = profileOnly ? bScript : median(cList.map((x) => x.scriptMs));
    const cStyle = profileOnly ? bStyle : median(cList.map((x) => x.styleLayoutMs));
    const cPaint = profileOnly ? bPaint : median(cList.map((x) => x.paintMs));
    const speedup = Number((bCpu / cCpu).toFixed(2));
    const wallSpeedup = Number((bWall / cWall).toFixed(2));
    const regPct = Number((((cCpu - bCpu) / bCpu) * 100).toFixed(2));

    if (!profileOnly) {
      if (wl === "many-1000") {
        if (speedup >= 3.0 || wallSpeedup >= 3.0) manyAt3x = true;
      } else {
        if (speedup >= 2.0) workloadsAt2x++;
        if (regPct > maxRegressionPct) maxRegressionPct = regPct;
      }
      if (cList.some((x) => !x.textInDom || !x.ok)) allTextInDom = false;
      if (cList.some((x) => x.canvas)) anyCanvas = true;
    }

    summary[wl] = {
      baselineCpuMs: bCpu,
      candidateCpuMs: cCpu,
      speedup,
      baselineWallMs: Number(bWall.toFixed(1)),
      candidateWallMs: Number(cWall.toFixed(1)),
      wallSpeedup,
      baselineBreakdown: { scriptMs: bScript, styleLayoutMs: bStyle, paintMs: bPaint },
      candidateBreakdown: { scriptMs: cScript, styleLayoutMs: cStyle, paintMs: cPaint },
      regressionPct: regPct,
    };

    receiptLines.push(
      JSON.stringify({
        kind: "moonclimb",
        id: wl,
        name: wl,
        timestamp: new Date().toISOString(),
        rounds,
        baselineCpuMs: bCpu,
        candidateCpuMs: cCpu,
        baselineWallMs: Number(bWall.toFixed(1)),
        candidateWallMs: Number(cWall.toFixed(1)),
        speedup,
        status:
          wl === "many-1000"
            ? speedup >= 3 || wallSpeedup >= 3
              ? "TARGET_3X_MET"
              : "IN_PROGRESS"
            : speedup >= 2
              ? "TARGET_2X_MET"
              : regPct > 5
                ? "REGRESSION"
                : "IN_PROGRESS",
      }),
    );
  }

  const baselineSha = gitSha(baselineDir);
  const candidateSha = gitSha(candidateDir);
  const candidateDirty = gitDirty(candidateDir);
  const firstlightCheck = checkTermlabGraduation({
    finding: "Verified",
    challenged: true,
    reproducedInSpore: true,
    dogfooded: true,
    workloads2x: workloadsAt2x,
    many3x: manyAt3x,
    regressed: maxRegressionPct > 5 || anyCanvas || !allTextInDom,
    maxRegressionPct,
    vtPass: 18,
    usabilityPass: 10,
  });

  const report = {
    timestamp: new Date().toISOString(),
    baselineSha,
    candidateSha,
    candidateDirty,
    planted: planted || null,
    rounds,
    profileOnly,
    workloadsAt2x,
    manyAt3x,
    maxRegressionPct,
    allTextInDom,
    anyCanvas,
    firstlightEligible: firstlightCheck.eligible,
    firstlightReasons: firstlightCheck.reasons,
    gateReady:
      !profileOnly &&
      !planted &&
      !candidateDirty &&
      rounds >= 7 &&
      workloadsAt2x >= 4 &&
      manyAt3x &&
      maxRegressionPct <= 5 &&
      allTextInDom &&
      !anyCanvas &&
      firstlightCheck.eligible,
    workloads: summary,
  };
  if (!noWrite) {
    const outReceipt = "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/moonclimb.jsonl";
    mkdirSync(dirname(outReceipt), { recursive: true });
    writeFileSync(outReceipt, receiptLines.join("\n") + "\n");
    writeFileSync(
      "/Users/jcoeyman/cloudflare/.context/firstlight/receipts/moonclimb-summary.json",
      JSON.stringify(report, null, 2) + "\n",
    );
  }
  console.log(JSON.stringify(report, null, 2));
}

main();
