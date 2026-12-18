import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyStoredClaims } from "../src/cli.ts";

declare const Bun: {
  serve(options: {
    hostname?: string;
    port?: number;
    fetch(req: Request): Response | Promise<Response>;
  }): { port: number };
};

type MeasurementValue = number | "BLOCKED" | "UNAVAILABLE" | null;

interface GoldenPath {
  id: string;
  name: string;
  spec: string;
  domain: string;
  ownerFiles: string[];
}

interface GoldenPathsDoc {
  version: number;
  laws: string[];
  protectedFiles: string[];
  paths: GoldenPath[];
}

interface SpecInfo {
  name: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

interface ReceiptEntry {
  id: string;
  file: string;
  line: number;
  raw: string;
  parsed: Record<string, unknown> | null;
  timestamp: string | null;
  kind: string;
}

interface HardwareCounter {
  name: string;
  status: string;
  value: MeasurementValue;
  note: string | null;
}

interface FindingEntry {
  id: string;
  title: string;
  status: string;
  summary: string;
  evidenceLineage: string[];
  hardwareCounters: HardwareCounter[];
  sourceFile: string;
  line: number;
  timestamp: string | null;
  raw: Record<string, unknown>;
}

interface CalibrationEntry {
  id: string;
  instrument: string;
  status: string;
  plantedRegression: string | null;
  detected: boolean | null;
  blockedAsZeroViolation: boolean;
  sourceFile: string;
  line: number;
  timestamp: string | null;
  raw: Record<string, unknown>;
}

interface MoonclimbWorkload {
  id: string;
  name: string;
  baselineCpuMs: MeasurementValue;
  candidateCpuMs: MeasurementValue;
  baselineWallMs: MeasurementValue;
  candidateWallMs: MeasurementValue;
  speedup: MeasurementValue;
  status: string;
  sourceFile: string | null;
}

interface MoonclimbState {
  baselineVersion: string;
  candidateVersion: string | null;
  workloads: MoonclimbWorkload[];
  manyTerminal: MoonclimbWorkload | null;
  summary: {
    workloads2xCount: number;
    manyTerminal3x: boolean;
    regressed: boolean;
    graduated: boolean;
    evidenceCount: number;
  };
}

interface SubstrateFindingEntry {
  id: string;
  target: string;
  title: string;
  status: string;
  impact: string;
  sourceFile: string;
  line: number;
  timestamp: string | null;
  raw: Record<string, unknown>;
}

interface WorkbenchState {
  goldenPaths: GoldenPath[];
  laws: string[];
  specs: SpecInfo[];
  receipts: ReceiptEntry[];
  findings: FindingEntry[];
  calibration: CalibrationEntry[];
  moonclimb: MoonclimbState;
  substrateFindings: SubstrateFindingEntry[];
  receiptsDir: string;
  updatedAt: string;
}

const WORKBENCH_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(WORKBENCH_DIR, "..");
const GOLDEN_PATHS_FILE = join(REPO_ROOT, "golden-paths.json");
const SPECS_DIR = join(REPO_ROOT, "specs");
const INDEX_HTML_FILE = join(WORKBENCH_DIR, "index.html");

function resolveReceiptsDir(): string {
  const fromEnv = process.env.FIRSTLIGHT_RECEIPTS_DIR;
  if (fromEnv && fromEnv.trim().length > 0) {
    return resolve(fromEnv.trim());
  }
  const parentReceipts = resolve(REPO_ROOT, "../.context/firstlight/receipts");
  if (existsSync(parentReceipts)) {
    return parentReceipts;
  }
  const localReceipts = resolve(REPO_ROOT, ".context/firstlight/receipts");
  if (existsSync(localReceipts)) {
    return localReceipts;
  }
  return parentReceipts;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val !== null && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

function asString(val: unknown): string | null {
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  return null;
}

function asBoolean(val: unknown): boolean | null {
  if (typeof val === "boolean") {
    return val;
  }
  return null;
}

function normalizeMeasurement(val: unknown, statusHint?: unknown): MeasurementValue {
  const hint = asString(statusHint)?.toUpperCase();
  if (hint === "BLOCKED") {
    return "BLOCKED";
  }
  if (hint === "UNAVAILABLE") {
    return "UNAVAILABLE";
  }
  if (typeof val === "string") {
    const upper = val.trim().toUpperCase();
    if (upper === "BLOCKED") {
      return "BLOCKED";
    }
    if (upper === "UNAVAILABLE") {
      return "UNAVAILABLE";
    }
    const parsedNum = Number(val);
    if (val.trim().length > 0 && Number.isFinite(parsedNum)) {
      return parsedNum;
    }
    return null;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  return null;
}

function readGoldenPaths(): { goldenPaths: GoldenPath[]; laws: string[] } {
  try {
    if (!existsSync(GOLDEN_PATHS_FILE)) {
      return { goldenPaths: [], laws: [] };
    }
    const raw = readFileSync(GOLDEN_PATHS_FILE, "utf8");
    const doc = JSON.parse(raw) as Partial<GoldenPathsDoc>;
    const goldenPaths = Array.isArray(doc.paths) ? doc.paths : [];
    const laws = Array.isArray(doc.laws) ? doc.laws : [];
    return { goldenPaths, laws };
  } catch {
    return { goldenPaths: [], laws: [] };
  }
}

function readSpecs(): SpecInfo[] {
  try {
    if (!existsSync(SPECS_DIR)) {
      return [];
    }
    const entries = readdirSync(SPECS_DIR)
      .filter((name) => name.endsWith(".spock"))
      .sort();
    return entries.map((name) => {
      const fullPath = join(SPECS_DIR, name);
      const stat = statSync(fullPath);
      return {
        name,
        path: `specs/${name}`,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    });
  } catch {
    return [];
  }
}

function readReceipts(receiptsDir: string): ReceiptEntry[] {
  try {
    if (!existsSync(receiptsDir)) {
      return [];
    }
    const files = readdirSync(receiptsDir)
      .filter((name) => name.endsWith(".jsonl") || name.endsWith(".json"))
      .sort();
    const out: ReceiptEntry[] = [];
    for (const file of files) {
      const fullPath = join(receiptsDir, file);
      let content = "";
      try {
        content = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      if (file.endsWith(".json")) {
        const trimmed = content.trim();
        if (trimmed.length === 0) {
          continue;
        }
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = asRecord(JSON.parse(trimmed));
        } catch {
          parsed = null;
        }
        const fileStem = basename(file, ".json");
        const timestamp =
          asString(parsed?.timestamp) ??
          asString(parsed?.calibratedAt) ??
          asString(parsed?.recordedAt) ??
          null;
        out.push({
          id: `${file}:1`,
          file,
          line: 1,
          raw: trimmed,
          parsed,
          timestamp,
          kind: asString(parsed?.kind) ?? fileStem,
        });
        continue;
      }
      const lines = content.split(/\r?\n/);
      const fileStem = basename(file, ".jsonl");
      for (let idx = 0; idx < lines.length; idx += 1) {
        const raw = lines[idx]?.trim() ?? "";
        if (raw.length === 0) {
          continue;
        }
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = asRecord(JSON.parse(raw));
        } catch {
          parsed = null;
        }
        const timestamp =
          asString(parsed?.timestamp) ??
          asString(parsed?.ts) ??
          asString(parsed?.createdAt) ??
          asString(parsed?.recordedAt) ??
          null;
        const kind =
          asString(parsed?.kind) ??
          asString(parsed?.type) ??
          asString(parsed?.event) ??
          asString(parsed?.category) ??
          (parsed ? fileStem : "unparsed");
        out.push({
          id: `${file}:${idx + 1}`,
          file,
          line: idx + 1,
          raw,
          parsed,
          timestamp,
          kind,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function parseWorkload(rec: Record<string, unknown>, sourceFile: string): MoonclimbWorkload {
  const id =
    asString(rec.id) ??
    asString(rec.workloadId) ??
    asString(rec.workload) ??
    asString(rec.name) ??
    "unknown";
  const name = asString(rec.name) ?? asString(rec.workload) ?? id;
  const status = asString(rec.status)?.toUpperCase() ?? "RECORDED";
  const baselineCpuMs = normalizeMeasurement(
    rec.baselineCpuMs ?? rec.baseline_cpu_ms ?? rec.baselineCpu,
    rec.baselineCpuStatus
  );
  const candidateCpuMs = normalizeMeasurement(
    rec.candidateCpuMs ?? rec.candidate_cpu_ms ?? rec.candidateCpu,
    rec.candidateCpuStatus
  );
  const baselineWallMs = normalizeMeasurement(
    rec.baselineWallMs ?? rec.baseline_wall_ms ?? rec.baselineWall,
    rec.baselineWallStatus
  );
  const candidateWallMs = normalizeMeasurement(
    rec.candidateWallMs ?? rec.candidate_wall_ms ?? rec.candidateWall,
    rec.candidateWallStatus
  );
  let speedup = normalizeMeasurement(rec.speedup ?? rec.speedupRatio, rec.speedupStatus);
  if (
    speedup === null &&
    typeof baselineWallMs === "number" &&
    typeof candidateWallMs === "number" &&
    candidateWallMs > 0
  ) {
    speedup = Number((baselineWallMs / candidateWallMs).toFixed(2));
  }
  return {
    id,
    name,
    baselineCpuMs,
    candidateCpuMs,
    baselineWallMs,
    candidateWallMs,
    speedup,
    status,
    sourceFile,
  };
}

function extractMoonclimb(receipts: ReceiptEntry[]): MoonclimbState {
  let baselineVersion = "v0.0.21";
  let candidateVersion: string | null = null;
  const workloadMap = new Map<string, MoonclimbWorkload>();
  let manyTerminal: MoonclimbWorkload | null = null;
  let evidenceCount = 0;

  for (const entry of receipts) {
    if (!entry.parsed) {
      continue;
    }
    const fileLower = entry.file.toLowerCase();
    const kindLower = entry.kind.toLowerCase();
    if (fileLower === "termlab-verify.json") {
      continue;
    }
    const isMoonclimb =
      fileLower.includes("moonclimb") ||
      fileLower.includes("termlab") ||
      fileLower.includes("bench") ||
      kindLower.includes("moonclimb") ||
      kindLower.includes("benchmark") ||
      kindLower.includes("workload") ||
      kindLower.includes("termlab") ||
      kindLower.includes("many-terminal") ||
      kindLower.includes("many_terminal");

    if (!isMoonclimb) {
      continue;
    }
    evidenceCount += 1;
    const rec = entry.parsed;
    const baseVer = asString(rec.baselineVersion ?? rec.baseline_version);
    if (baseVer) {
      baselineVersion = baseVer;
    }
    const candVer = asString(rec.candidateVersion ?? rec.candidate_version ?? rec.candidate);
    if (candVer) {
      candidateVersion = candVer;
    }
    const candSha = asString(rec.candidateSha);
    if (candSha) {
      candidateVersion = candSha.slice(0, 12);
    }
    const baseSha = asString(rec.baselineSha);
    if (baseSha) {
      baselineVersion = `cloudterm@0.0.21 (${baseSha.slice(0, 12)})`;
    }

    if (Array.isArray(rec.workloads)) {
      for (const item of rec.workloads) {
        const wRec = asRecord(item);
        if (wRec) {
          const parsedWorkload = parseWorkload(wRec, entry.file);
          workloadMap.set(parsedWorkload.id, parsedWorkload);
        }
      }
    } else {
      const wMap = asRecord(rec.workloads);
      if (wMap) {
        for (const [wlId, val] of Object.entries(wMap)) {
          const wRec = asRecord(val);
          if (!wRec) continue;
          const parsedWorkload = parseWorkload({ id: wlId, name: wlId, ...wRec }, entry.file);
          if (wlId === "many-1000" || wlId.includes("many-terminal") || wlId.includes("many_terminal")) {
            manyTerminal = parsedWorkload;
          } else {
            workloadMap.set(parsedWorkload.id, parsedWorkload);
          }
        }
      }
    }

    const manyRec = asRecord(rec.manyTerminal ?? rec.many_terminal);
    if (manyRec) {
      manyTerminal = parseWorkload({ id: "many-terminal", name: "Many-Terminal", ...manyRec }, entry.file);
    }

    if (!Array.isArray(rec.workloads) && !asRecord(rec.workloads) && !manyRec) {
      const parsedWorkload = parseWorkload(rec, entry.file);
      const idLower = parsedWorkload.id.toLowerCase();
      if (
        idLower === "many-1000" ||
        idLower.includes("many-terminal") ||
        idLower.includes("many_terminal")
      ) {
        manyTerminal = parsedWorkload;
      } else if (parsedWorkload.id !== "unknown") {
        workloadMap.set(parsedWorkload.id, parsedWorkload);
      }
    }
  }

  const workloads = Array.from(workloadMap.values());
  const workloads2xCount = workloads.filter(
    (w) => typeof w.speedup === "number" && w.speedup >= 2
  ).length;
  const manyTerminal3x =
    manyTerminal !== null && typeof manyTerminal.speedup === "number" && manyTerminal.speedup >= 3;
  const summaryEntry = receipts.find((e) => e.file === "moonclimb-summary.json")?.parsed ?? null;
  const regressed =
    summaryEntry && typeof summaryEntry.maxRegressionPct === "number"
      ? summaryEntry.maxRegressionPct > 5 || summaryEntry.anyCanvas === true || summaryEntry.allTextInDom === false
      : workloads.some(
          (w) =>
            w.status === "REGRESSED" ||
            (typeof w.speedup === "number" && w.speedup < 1)
        ) ||
        (manyTerminal !== null &&
          (manyTerminal.status === "REGRESSED" ||
            (typeof manyTerminal.speedup === "number" && manyTerminal.speedup < 1)));
  const graduated =
    summaryEntry && typeof summaryEntry.gateReady === "boolean"
      ? summaryEntry.gateReady
      : workloads2xCount >= 4 && manyTerminal3x && !regressed;

  return {
    baselineVersion,
    candidateVersion,
    workloads,
    manyTerminal,
    summary: {
      workloads2xCount,
      manyTerminal3x,
      regressed,
      graduated,
      evidenceCount,
    },
  };
}

function extractHardwareCounters(rec: Record<string, unknown>): HardwareCounter[] {
  const rawCounters = rec.hardwareCounters ?? rec.hardware_counters ?? rec.counters;
  const out: HardwareCounter[] = [];
  if (Array.isArray(rawCounters)) {
    for (const item of rawCounters) {
      const c = asRecord(item);
      if (!c) {
        continue;
      }
      const status = asString(c.status)?.toUpperCase() ?? "UNAVAILABLE";
      out.push({
        name: asString(c.name) ?? asString(c.metric) ?? "counter",
        status,
        value: normalizeMeasurement(c.value, status),
        note: asString(c.note) ?? asString(c.reason),
      });
    }
  } else {
    const mapRec = asRecord(rawCounters);
    if (mapRec) {
      for (const [key, val] of Object.entries(mapRec)) {
        const sub = asRecord(val);
        if (sub) {
          const status = asString(sub.status)?.toUpperCase() ?? "UNAVAILABLE";
          out.push({
            name: key,
            status,
            value: normalizeMeasurement(sub.value, status),
            note: asString(sub.note) ?? asString(sub.reason),
          });
        } else {
          const norm = normalizeMeasurement(val);
          out.push({
            name: key,
            status: norm === "BLOCKED" ? "BLOCKED" : norm === "UNAVAILABLE" || norm === null ? "UNAVAILABLE" : "MEASURED",
            value: norm,
            note: null,
          });
        }
      }
    }
  }
  return out;
}

function extractFindings(receipts: ReceiptEntry[]): FindingEntry[] {
  const out: FindingEntry[] = [];
  for (const entry of receipts) {
    if (!entry.parsed) {
      continue;
    }
    const fileLower = entry.file.toLowerCase();
    const kindLower = entry.kind.toLowerCase();
    const isFinding =
      fileLower.includes("finding") ||
      fileLower.includes("investigation") ||
      fileLower.includes("discovery") ||
      kindLower.includes("finding") ||
      kindLower.includes("investigation") ||
      kindLower.includes("discovery") ||
      kindLower.includes("materialization");
    if (!isFinding || fileLower.includes("substrate") || kindLower.includes("substrate")) {
      continue;
    }
    const rec = entry.parsed;
    const rawLineage = rec.evidenceLineage ?? rec.evidence_lineage ?? rec.evidence ?? rec.provenance;
    const evidenceLineage: string[] = [];
    if (Array.isArray(rawLineage)) {
      for (const item of rawLineage) {
        const s = asString(item);
        if (s) {
          evidenceLineage.push(s);
        } else {
          const r = asRecord(item);
          const label = asString(r?.id) ?? asString(r?.ref) ?? asString(r?.path);
          if (label) {
            evidenceLineage.push(label);
          }
        }
      }
    } else {
      const single = asString(rawLineage);
      if (single) {
        evidenceLineage.push(single);
      }
    }

    out.push({
      id: asString(rec.id) ?? asString(rec.findingId) ?? entry.id,
      title: asString(rec.title) ?? asString(rec.name) ?? asString(rec.claim) ?? entry.kind,
      status: asString(rec.status)?.toUpperCase() ?? "PROVISIONAL",
      summary: asString(rec.summary) ?? asString(rec.description) ?? asString(rec.detail) ?? "",
      evidenceLineage,
      hardwareCounters: extractHardwareCounters(rec),
      sourceFile: entry.file,
      line: entry.line,
      timestamp: entry.timestamp,
      raw: rec,
    });
  }
  return out;
}

function extractCalibration(receipts: ReceiptEntry[]): CalibrationEntry[] {
  const out: CalibrationEntry[] = [];
  for (const entry of receipts) {
    if (!entry.parsed) {
      continue;
    }
    const fileLower = entry.file.toLowerCase();
    const kindLower = entry.kind.toLowerCase();
    const isCalibration =
      fileLower.includes("calibrat") ||
      fileLower.includes("instrument") ||
      fileLower.includes("regression") ||
      kindLower.includes("calibrat") ||
      kindLower.includes("instrument") ||
      kindLower.includes("planted");
    if (!isCalibration) {
      continue;
    }
    const rec = entry.parsed;
    if (Array.isArray(rec.checks)) {
      for (const item of rec.checks) {
        const c = asRecord(item);
        if (!c) continue;
        const passed = asBoolean(c.passed) ?? false;
        const plantedCaught = asBoolean(c.plantedCaught) ?? passed;
        out.push({
          id: asString(c.id) ?? entry.id,
          instrument: asString(c.name) ?? "instrument",
          status: passed ? "CALIBRATED" : "FAILED",
          plantedRegression: asString(c.name) ?? null,
          detected: plantedCaught,
          blockedAsZeroViolation: false,
          sourceFile: entry.file,
          line: entry.line,
          timestamp: entry.timestamp,
          raw: c,
        });
      }
      continue;
    }
    out.push({
      id: asString(rec.id) ?? entry.id,
      instrument: asString(rec.instrument) ?? asString(rec.name) ?? "instrument",
      status: asString(rec.status)?.toUpperCase() ?? "PROPOSED",
      plantedRegression:
        asString(rec.plantedRegression) ??
        asString(rec.planted_regression) ??
        asString(rec.regression) ??
        null,
      detected:
        asBoolean(rec.detected) ??
        asBoolean(rec.plantedDetected) ??
        asBoolean(rec.planted_detected),
      blockedAsZeroViolation:
        asBoolean(rec.blockedAsZeroViolation) ??
        asBoolean(rec.blocked_as_zero) ??
        false,
      sourceFile: entry.file,
      line: entry.line,
      timestamp: entry.timestamp,
      raw: rec,
    });
  }
  return out;
}

function extractSubstrateFindings(receipts: ReceiptEntry[]): SubstrateFindingEntry[] {
  const out: SubstrateFindingEntry[] = [];
  for (const entry of receipts) {
    if (!entry.parsed) {
      continue;
    }
    const fileLower = entry.file.toLowerCase();
    const kindLower = entry.kind.toLowerCase();
    const rec = entry.parsed;
    const substrateArr = Array.isArray(rec.substrateFixes)
      ? rec.substrateFixes
      : Array.isArray(rec.findingsAndSubstrateFixes)
        ? rec.findingsAndSubstrateFixes.filter((item) => {
            const s = asRecord(item);
            const id = asString(s?.id) ?? "";
            const kind = asString(s?.kind) ?? "";
            return id.includes("SUBSTRATE") || kind.toLowerCase().includes("substrate");
          })
        : null;
    if (substrateArr) {
      for (const item of substrateArr) {
        const s = asRecord(item);
        if (!s) continue;
        out.push({
          id: asString(s.id) ?? entry.id,
          target: asString(s.repo) ?? asString(s.file) ?? "substrate",
          title: asString(s.title) ?? asString(s.bug) ?? asString(s.fix) ?? "substrate fix",
          status: asString(s.status)?.toUpperCase() ?? "FIXED",
          impact: asString(s.summary) ?? asString(s.verified) ?? asString(s.fix) ?? "",
          sourceFile: entry.file,
          line: entry.line,
          timestamp: entry.timestamp,
          raw: s,
        });
      }
      continue;
    }
    const isSubstrate =
      fileLower.includes("substrate") ||
      fileLower.includes("assay") ||
      fileLower.includes("spore") ||
      kindLower.includes("substrate") ||
      kindLower.includes("assay") ||
      kindLower.includes("spore");
    if (!isSubstrate) {
      continue;
    }
    out.push({
      id: asString(rec.id) ?? entry.id,
      target: asString(rec.target) ?? asString(rec.component) ?? asString(rec.substrate) ?? "substrate",
      title: asString(rec.title) ?? asString(rec.name) ?? entry.kind,
      status: asString(rec.status)?.toUpperCase() ?? "RECORDED",
      impact: asString(rec.impact) ?? asString(rec.summary) ?? asString(rec.description) ?? "",
      sourceFile: entry.file,
      line: entry.line,
      timestamp: entry.timestamp,
      raw: rec,
    });
  }
  return out;
}

async function buildState(): Promise<WorkbenchState> {
  const receiptsDir = resolveReceiptsDir();
  const { goldenPaths, laws } = readGoldenPaths();
  const specs = readSpecs();
  const receipts = readReceipts(receiptsDir);
  const findings = extractFindings(receipts);
  const calibration = extractCalibration(receipts);
  const moonclimb = extractMoonclimb(receipts);
  const substrateFindings = extractSubstrateFindings(receipts);

  const claimCheck = await verifyStoredClaims();
  moonclimb.summary.graduated = claimCheck.ledger.graduated && !claimCheck.subject.dirty;

  return {
    goldenPaths,
    laws,
    specs,
    receipts,
    findings,
    calibration,
    calibrationsCount: calibration.length,
    moonclimb,
    substrateFindings,
    substrateFindingsCount: substrateFindings.length,
    claimLedger: claimCheck.ledger,
    claims: claimCheck.claims,
    receiptsDir,
    updatedAt: new Date().toISOString(),
  };
}

const port = Number(process.env.FIRSTLIGHT_PORT ?? 4176);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req: Request) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") {
      try {
        const html = readFileSync(INDEX_HTML_FILE, "utf8");
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      } catch {
        return new Response("workbench/index.html not found", {
          status: 500,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      return Response.json(
        { ok: true, service: "firstlight-workbench" },
        {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    if (req.method === "GET" && url.pathname === "/api/claims") {
      return Response.json(await verifyStoredClaims(), {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      return Response.json(await buildState(), {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    return Response.json(
      { error: "Not found" },
      {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      }
    );
  },
});

console.log(`firstlight-workbench listening on 127.0.0.1:${server.port}`);
