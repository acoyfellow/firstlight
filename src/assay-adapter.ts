import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const ASSAY_DEFAULT_MODEL = "gemini-4-neon" as const;

export const SEAT_FORBIDDEN_SECRET_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CF_API_TOKEN",
  "SPORE_AUTH_TOKEN",
] as const;

export interface AssayRelayConfig {
  upstreamUrl: string;
  upstreamHeader?: string;
  upstreamExtraHeaders?: Record<string, string>;
  upstreamTokenCommand: string;
  budgetUsd?: number;
  model?: string;
}

export interface AssayRelayEnv {
  ASSAY_UPSTREAM_URL: string;
  ASSAY_UPSTREAM_HEADER: string;
  ASSAY_UPSTREAM_EXTRA_HEADERS: string;
  ASSAY_UPSTREAM_TOKEN_COMMAND: string;
  ASSAY_BUDGET_USD?: string;
  ASSAY_MODEL?: string;
}

export interface AssaySeatSpec {
  id: string;
  prompt: string;
  writable: string[];
  readonly?: string[];
  hidden?: string[];
  test?: string;
  worstCaseUsdPerSeat?: number;
}

export interface CreateAssayPlanOptions {
  name: string;
  outPath: string;
  cwd?: string;
  model?: typeof ASSAY_DEFAULT_MODEL;
  hidden: string[];
  budgetUsd: number;
  worstCaseUsdPerSeat: number;
  seats: AssaySeatSpec[];
  relay?: AssayRelayConfig;
  testCommand?: string;
}

export interface AssayPlanSeat {
  id: string;
  prompt: string;
  writable: string[];
  readonly?: string[];
  hidden?: string[];
  test?: string;
  worstCaseUsdPerSeat: number;
}

export interface AssayPlan {
  version: 1;
  name: string;
  cwd?: string;
  model: typeof ASSAY_DEFAULT_MODEL;
  hidden: string[];
  budgetUsd: number;
  worstCaseUsdPerSeat: number;
  seats: AssayPlanSeat[];
  relayEnv?: AssayRelayEnv;
  testCommand?: string;
  createdAt: string;
}

export interface CreatedAssayPlan {
  path: string;
  plan: AssayPlan;
}

export type AssaySeatStatus = "passed" | "failed" | "blocked" | "interrupted" | "unknown";

export interface AssaySeatReceiptSummary {
  seat: string;
  receiptPath: string;
  status: AssaySeatStatus;
  passed: boolean | null;
  costUsd: number | null;
  turns: number | null;
  durationMs: number | null;
  model: string | null;
  error: string | null;
}

export interface AssayRunSummary {
  runDir: string;
  totalSeats: number;
  evaluatedSeats: number;
  passedSeats: number;
  failedSeats: number;
  blockedSeats: number;
  interruptedSeats: number;
  seatsWithUnknownCost: number;
  totalUsdSpent: number | null;
  passRate: number | null;
  seats: AssaySeatReceiptSummary[];
}

export type SubstrateFindingSeverity = "info" | "low" | "medium" | "high" | "critical";
export type SubstrateFindingStatus = "observed" | "reproduced" | "mitigated" | "blocked";

export interface SubstrateFinding {
  id: string;
  substrate: "spore" | "assay" | "spock" | "domain" | "workbench" | string;
  title: string;
  description: string;
  severity: SubstrateFindingSeverity;
  status: SubstrateFindingStatus;
  evidenceRef: string;
  provenance: string;
  recordedAt?: string;
  reproductionCommand?: string;
  environmentFingerprint?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RecordedSubstrateFinding extends SubstrateFinding {
  recordedAt: string;
}

export class AssayAdapterError extends Error {
  readonly code:
    | "INVALID_RELAY_CONFIG"
    | "INVALID_PLAN"
    | "SCOPE_OVERLAP"
    | "HIDDEN_SCOPE_VIOLATION"
    | "BUDGET_EXCEEDED"
    | "RECEIPTS_UNAVAILABLE"
    | "INVALID_FINDING";

  constructor(
    code:
      | "INVALID_RELAY_CONFIG"
      | "INVALID_PLAN"
      | "SCOPE_OVERLAP"
      | "HIDDEN_SCOPE_VIOLATION"
      | "BUDGET_EXCEEDED"
      | "RECEIPTS_UNAVAILABLE"
      | "INVALID_FINDING",
    message: string,
  ) {
    super(message);
    this.name = "AssayAdapterError";
    this.code = code;
  }
}

export function buildAssayRelayEnv(cfg: AssayRelayConfig): AssayRelayEnv {
  const upstreamUrl = cfg.upstreamUrl.trim();
  if (upstreamUrl.length === 0) {
    throw new AssayAdapterError("INVALID_RELAY_CONFIG", "ASSAY_UPSTREAM_URL must be non-empty");
  }
  try {
    const parsed = new URL(upstreamUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Unsupported protocol");
    }
  } catch {
    throw new AssayAdapterError(
      "INVALID_RELAY_CONFIG",
      `Invalid ASSAY_UPSTREAM_URL: ${cfg.upstreamUrl}`,
    );
  }

  const upstreamTokenCommand = cfg.upstreamTokenCommand.trim();
  if (upstreamTokenCommand.length === 0) {
    throw new AssayAdapterError(
      "INVALID_RELAY_CONFIG",
      "ASSAY_UPSTREAM_TOKEN_COMMAND must be non-empty so seats hold zero static keys",
    );
  }

  const upstreamHeader = (cfg.upstreamHeader ?? "Authorization").trim();
  if (upstreamHeader.length === 0) {
    throw new AssayAdapterError(
      "INVALID_RELAY_CONFIG",
      "ASSAY_UPSTREAM_HEADER must be non-empty",
    );
  }

  const extraHeaders: Record<string, string> = {};
  if (cfg.upstreamExtraHeaders !== undefined) {
    for (const [k, v] of Object.entries(cfg.upstreamExtraHeaders)) {
      const key = k.trim();
      if (key.length === 0) {
        throw new AssayAdapterError(
          "INVALID_RELAY_CONFIG",
          "ASSAY_UPSTREAM_EXTRA_HEADERS cannot contain an empty header name",
        );
      }
      extraHeaders[key] = v;
    }
  }

  const env: AssayRelayEnv = {
    ASSAY_UPSTREAM_URL: upstreamUrl,
    ASSAY_UPSTREAM_HEADER: upstreamHeader,
    ASSAY_UPSTREAM_EXTRA_HEADERS: JSON.stringify(extraHeaders),
    ASSAY_UPSTREAM_TOKEN_COMMAND: upstreamTokenCommand,
  };

  if (cfg.budgetUsd !== undefined) {
    if (!Number.isFinite(cfg.budgetUsd) || cfg.budgetUsd <= 0) {
      throw new AssayAdapterError(
        "INVALID_RELAY_CONFIG",
        `Relay budgetUsd must be a positive finite number, received ${String(cfg.budgetUsd)}`,
      );
    }
    env.ASSAY_BUDGET_USD = cfg.budgetUsd.toFixed(4);
  }

  if (cfg.model !== undefined) {
    const model = cfg.model.trim();
    if (model.length === 0) {
      throw new AssayAdapterError("INVALID_RELAY_CONFIG", "Relay model must be non-empty");
    }
    env.ASSAY_MODEL = model;
  }

  return env;
}

export function stripSeatSecrets(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const forbidden = new Set<string>(SEAT_FORBIDDEN_SECRET_ENV_KEYS);
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || forbidden.has(key)) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function normalizeScopePath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/");
  const strippedLeading = trimmed.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  const collapsed = strippedLeading.replace(/\/+/g, "/").replace(/\/+$/, "");
  return collapsed;
}

function scopesOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeScopePath(aRaw);
  const b = normalizeScopePath(bRaw);
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  if (a === b) {
    return true;
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function validateAssayPlan(opts: CreateAssayPlanOptions): AssayPlan {
  const name = opts.name.trim();
  if (name.length === 0) {
    throw new AssayAdapterError("INVALID_PLAN", "Assay plan name must be non-empty");
  }
  if (opts.outPath.trim().length === 0) {
    throw new AssayAdapterError("INVALID_PLAN", "Assay plan outPath must be non-empty");
  }

  const model = opts.model ?? ASSAY_DEFAULT_MODEL;
  if (model !== ASSAY_DEFAULT_MODEL) {
    throw new AssayAdapterError(
      "INVALID_PLAN",
      `Assay plan model must be "${ASSAY_DEFAULT_MODEL}", received "${String(model)}"`,
    );
  }

  if (!Number.isFinite(opts.budgetUsd) || opts.budgetUsd <= 0) {
    throw new AssayAdapterError(
      "INVALID_PLAN",
      `budgetUsd must be a positive finite number, received ${String(opts.budgetUsd)}`,
    );
  }
  if (!Number.isFinite(opts.worstCaseUsdPerSeat) || opts.worstCaseUsdPerSeat <= 0) {
    throw new AssayAdapterError(
      "INVALID_PLAN",
      `worstCaseUsdPerSeat must be a positive finite number, received ${String(opts.worstCaseUsdPerSeat)}`,
    );
  }
  if (!Array.isArray(opts.seats) || opts.seats.length === 0) {
    throw new AssayAdapterError("INVALID_PLAN", "Assay plan must define at least one seat");
  }

  const normalizedHidden = opts.hidden.map(normalizeScopePath).filter((p) => p.length > 0);
  const seenSeatIds = new Set<string>();
  const normalizedSeats: AssayPlanSeat[] = [];
  let totalWorstCaseUsd = 0;

  for (const seat of opts.seats) {
    const id = seat.id.trim();
    if (id.length === 0) {
      throw new AssayAdapterError("INVALID_PLAN", "Every seat must have a non-empty id");
    }
    if (seenSeatIds.has(id)) {
      throw new AssayAdapterError("INVALID_PLAN", `Duplicate seat id: ${id}`);
    }
    seenSeatIds.add(id);

    const prompt = seat.prompt.trim();
    if (prompt.length === 0) {
      throw new AssayAdapterError("INVALID_PLAN", `Seat "${id}" must have a non-empty prompt`);
    }

    if (!Array.isArray(seat.writable) || seat.writable.length === 0) {
      throw new AssayAdapterError(
        "INVALID_PLAN",
        `Seat "${id}" must declare at least one writable scope`,
      );
    }

    const normalizedWritable = seat.writable.map(normalizeScopePath);
    if (normalizedWritable.some((p) => p.length === 0)) {
      throw new AssayAdapterError(
        "INVALID_PLAN",
        `Seat "${id}" contains an empty writable path`,
      );
    }

    const seatWorstCase = seat.worstCaseUsdPerSeat ?? opts.worstCaseUsdPerSeat;
    if (!Number.isFinite(seatWorstCase) || seatWorstCase <= 0) {
      throw new AssayAdapterError(
        "INVALID_PLAN",
        `Seat "${id}" worstCaseUsdPerSeat must be positive`,
      );
    }
    totalWorstCaseUsd += seatWorstCase;

    const seatHidden = [
      ...normalizedHidden,
      ...(seat.hidden ?? []).map(normalizeScopePath).filter((p) => p.length > 0),
    ];

    for (const writablePath of normalizedWritable) {
      for (const hiddenPath of seatHidden) {
        if (scopesOverlap(writablePath, hiddenPath)) {
          throw new AssayAdapterError(
            "HIDDEN_SCOPE_VIOLATION",
            `Seat "${id}" writable scope "${writablePath}" overlaps hidden path "${hiddenPath}"`,
          );
        }
      }
    }

    normalizedSeats.push({
      id,
      prompt,
      writable: normalizedWritable,
      readonly: seat.readonly?.map(normalizeScopePath).filter((p) => p.length > 0),
      hidden: seat.hidden?.map(normalizeScopePath).filter((p) => p.length > 0),
      test: seat.test,
      worstCaseUsdPerSeat: seatWorstCase,
    });
  }

  if (totalWorstCaseUsd > opts.budgetUsd + 1e-9) {
    throw new AssayAdapterError(
      "BUDGET_EXCEEDED",
      `Sum of seat worst-case spend (${totalWorstCaseUsd.toFixed(4)} USD) exceeds budgetUsd (${opts.budgetUsd.toFixed(4)} USD)`,
    );
  }

  for (let i = 0; i < normalizedSeats.length; i++) {
    for (let j = i + 1; j < normalizedSeats.length; j++) {
      const seatA = normalizedSeats[i];
      const seatB = normalizedSeats[j];
      for (const pathA of seatA.writable) {
        for (const pathB of seatB.writable) {
          if (scopesOverlap(pathA, pathB)) {
            throw new AssayAdapterError(
              "SCOPE_OVERLAP",
              `Seats "${seatA.id}" ("${pathA}") and "${seatB.id}" ("${pathB}") have overlapping writable scopes`,
            );
          }
        }
      }
    }
  }

  const relayEnv = opts.relay
    ? buildAssayRelayEnv({
        ...opts.relay,
        budgetUsd: opts.relay.budgetUsd ?? opts.budgetUsd,
        model: opts.relay.model ?? model,
      })
    : undefined;

  return {
    version: 1,
    name,
    cwd: opts.cwd,
    model,
    hidden: normalizedHidden,
    budgetUsd: opts.budgetUsd,
    worstCaseUsdPerSeat: opts.worstCaseUsdPerSeat,
    seats: normalizedSeats,
    relayEnv,
    testCommand: opts.testCommand,
    createdAt: new Date().toISOString(),
  };
}

export function createAssayPlan(opts: CreateAssayPlanOptions): CreatedAssayPlan {
  const plan = validateAssayPlan(opts);
  const outPath = opts.outPath.trim();
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  return { path: outPath, plan };
}

function collectReceiptFiles(dir: string, depth = 0, maxDepth = 5): string[] {
  if (depth > maxDepth) {
    return [];
  }
  const results: string[] = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectReceiptFiles(fullPath, depth + 1, maxDepth));
    } else if (entry.isFile() && entry.name === "receipt.json") {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function extractCostUsd(raw: Record<string, unknown>): number | null {
  const directCandidates = [raw.costUsd, raw.spendUsd, raw.spentUsd, raw.usd];
  for (const candidate of directCandidates) {
    const num = extractFiniteNumber(candidate);
    if (num !== null && num >= 0) {
      return num;
    }
  }
  if (isRecord(raw.usage)) {
    const usageCandidates = [
      raw.usage.costUsd,
      raw.usage.spendUsd,
      raw.usage.spentUsd,
      raw.usage.usd,
    ];
    for (const candidate of usageCandidates) {
      const num = extractFiniteNumber(candidate);
      if (num !== null && num >= 0) {
        return num;
      }
    }
  }
  return null;
}

function extractSeatStatus(raw: Record<string, unknown>): {
  status: AssaySeatStatus;
  passed: boolean | null;
} {
  const rawStatus =
    typeof raw.status === "string"
      ? raw.status.trim().toLowerCase()
      : typeof raw.verdict === "string"
        ? raw.verdict.trim().toLowerCase()
        : null;

  if (rawStatus === "blocked" || rawStatus === "unavailable") {
    return { status: "blocked", passed: null };
  }
  if (rawStatus === "interrupted" || rawStatus === "stopped" || rawStatus === "cancelled") {
    return { status: "interrupted", passed: null };
  }
  if (rawStatus === "pass" || rawStatus === "passed" || rawStatus === "ok" || rawStatus === "success") {
    return { status: "passed", passed: true };
  }
  if (rawStatus === "fail" || rawStatus === "failed" || rawStatus === "error" || rawStatus === "rejected") {
    return { status: "failed", passed: false };
  }

  if (typeof raw.passed === "boolean") {
    return {
      status: raw.passed ? "passed" : "failed",
      passed: raw.passed,
    };
  }
  if (typeof raw.ok === "boolean") {
    return {
      status: raw.ok ? "passed" : "failed",
      passed: raw.ok,
    };
  }

  return { status: "unknown", passed: null };
}

export function parseAssayRunReceipts(runDir: string): AssayRunSummary {
  if (!existsSync(runDir) || !statSync(runDir).isDirectory()) {
    throw new AssayAdapterError(
      "RECEIPTS_UNAVAILABLE",
      `Assay run directory does not exist or is not a directory: ${runDir}`,
    );
  }

  const receiptPaths = collectReceiptFiles(runDir);
  const seats: AssaySeatReceiptSummary[] = [];

  for (const receiptPath of receiptPaths) {
    const fallbackSeat = basename(dirname(receiptPath));
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(receiptPath, "utf8"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      seats.push({
        seat: fallbackSeat,
        receiptPath,
        status: "blocked",
        passed: null,
        costUsd: null,
        turns: null,
        durationMs: null,
        model: null,
        error: `Malformed receipt.json: ${message}`,
      });
      continue;
    }

    if (!isRecord(parsed)) {
      seats.push({
        seat: fallbackSeat,
        receiptPath,
        status: "blocked",
        passed: null,
        costUsd: null,
        turns: null,
        durationMs: null,
        model: null,
        error: "Malformed receipt.json: root value must be an object",
      });
      continue;
    }

    const seatName =
      typeof parsed.seat === "string" && parsed.seat.trim().length > 0
        ? parsed.seat.trim()
        : typeof parsed.seatId === "string" && parsed.seatId.trim().length > 0
          ? parsed.seatId.trim()
          : typeof parsed.id === "string" && parsed.id.trim().length > 0
            ? parsed.id.trim()
            : fallbackSeat;

    const { status, passed } = extractSeatStatus(parsed);
    const costUsd = extractCostUsd(parsed);
    const turns = extractFiniteNumber(parsed.turns) ?? extractFiniteNumber(parsed.steps);
    const durationMs = extractFiniteNumber(parsed.durationMs);
    const model =
      typeof parsed.model === "string" && parsed.model.trim().length > 0
        ? parsed.model.trim()
        : null;
    const error =
      typeof parsed.error === "string" && parsed.error.trim().length > 0
        ? parsed.error.trim()
        : null;

    seats.push({
      seat: seatName,
      receiptPath,
      status,
      passed,
      costUsd,
      turns,
      durationMs,
      model,
      error,
    });
  }

  let passedSeats = 0;
  let failedSeats = 0;
  let blockedSeats = 0;
  let interruptedSeats = 0;
  let seatsWithUnknownCost = 0;
  let knownCostSum = 0;
  let knownCostCount = 0;

  for (const seat of seats) {
    if (seat.status === "passed") {
      passedSeats += 1;
    } else if (seat.status === "failed") {
      failedSeats += 1;
    } else if (seat.status === "blocked") {
      blockedSeats += 1;
    } else if (seat.status === "interrupted") {
      interruptedSeats += 1;
    }

    if (seat.costUsd === null) {
      seatsWithUnknownCost += 1;
    } else {
      knownCostSum += seat.costUsd;
      knownCostCount += 1;
    }
  }

  const evaluatedSeats = passedSeats + failedSeats;
  const totalUsdSpent =
    knownCostCount > 0 ? Number(knownCostSum.toFixed(6)) : null;
  const passRate =
    evaluatedSeats > 0 ? passedSeats / evaluatedSeats : null;

  return {
    runDir,
    totalSeats: seats.length,
    evaluatedSeats,
    passedSeats,
    failedSeats,
    blockedSeats,
    interruptedSeats,
    seatsWithUnknownCost,
    totalUsdSpent,
    passRate,
    seats,
  };
}

export function recordSubstrateFinding(
  jsonlPath: string,
  finding: SubstrateFinding,
): RecordedSubstrateFinding {
  const pathTrimmed = jsonlPath.trim();
  if (pathTrimmed.length === 0) {
    throw new AssayAdapterError("INVALID_FINDING", "jsonlPath must be non-empty");
  }
  const requiredFields: Array<[keyof SubstrateFinding, unknown]> = [
    ["id", finding.id],
    ["substrate", finding.substrate],
    ["title", finding.title],
    ["description", finding.description],
    ["evidenceRef", finding.evidenceRef],
    ["provenance", finding.provenance],
  ];
  for (const [field, value] of requiredFields) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new AssayAdapterError(
        "INVALID_FINDING",
        `SubstrateFinding.${String(field)} must be a non-empty string`,
      );
    }
  }

  const record: RecordedSubstrateFinding = {
    ...finding,
    recordedAt: finding.recordedAt ?? new Date().toISOString(),
  };

  mkdirSync(dirname(pathTrimmed), { recursive: true });
  appendFileSync(pathTrimmed, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}
