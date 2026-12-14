import { createHash } from "node:crypto";

export interface SporeConfig {
  baseUrl: string;
  box: string;
  authToken?: string;
  timeoutMs?: number;
}

export interface SporeExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface SporeFingerprint {
  baseUrl: string;
  box: string;
  fingerprint: string;
  step: number | null;
  runtime: Record<string, unknown>;
  capturedAt: string;
}

export interface SporeResetResult {
  ok: boolean;
  box: string;
  wiped: boolean;
  step: number | null;
  authRequired: boolean;
}

export interface SporeWriteResult {
  ok: boolean;
  path: string;
  bytesWritten: number;
  step: number | null;
  authRequired: boolean;
}

export interface SporeExecResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number | null;
  step: number | null;
  authRequired: boolean;
  error?: string;
}

export interface SporeRewindResult {
  ok: boolean;
  step: number | null;
  authRequired: boolean;
}

export interface SporeReproduceFile {
  path: string;
  content: string | Uint8Array;
}

export interface SporeReproduceResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number | null;
  step: number | null;
  environmentFingerprint: string | null;
  authRequired: boolean;
  error?: string;
}

export type SporeErrorCode =
  | "AUTH_REQUIRED"
  | "HTTP_ERROR"
  | "NETWORK_ERROR"
  | "INVALID_CONFIG"
  | "INVALID_RESPONSE";

export class SporeError extends Error {
  readonly status: number | null;
  readonly authRequired: boolean;
  readonly endpoint: string;
  readonly body: string | null;
  readonly code: SporeErrorCode;

  constructor(
    message: string,
    details: {
      status: number | null;
      authRequired: boolean;
      endpoint: string;
      body: string | null;
      code: SporeErrorCode;
    },
  ) {
    super(message);
    this.name = "SporeError";
    this.status = details.status;
    this.authRequired = details.authRequired;
    this.endpoint = details.endpoint;
    this.body = details.body;
    this.code = details.code;
  }
}

export function resolveSporeAuthToken(cfg: SporeConfig): string | undefined {
  const candidate = cfg.authToken ?? process.env.SPORE_AUTH_TOKEN;
  if (typeof candidate !== "string") {
    return undefined;
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function buildSporeHeaders(
  cfg: SporeConfig,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...extra,
  };
  const token = resolveSporeAuthToken(cfg);
  if (token !== undefined) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) {
    throw new SporeError("Spore baseUrl must be a non-empty URL", {
      status: null,
      authRequired: false,
      endpoint: "",
      body: null,
      code: "INVALID_CONFIG",
    });
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Unsupported protocol");
    }
  } catch {
    throw new SporeError(`Invalid Spore baseUrl: ${baseUrl}`, {
      status: null,
      authRequired: false,
      endpoint: trimmed,
      body: null,
      code: "INVALID_CONFIG",
    });
  }
  return trimmed;
}

function normalizeBox(box: string): string {
  const trimmed = box.trim();
  if (trimmed.length === 0) {
    throw new SporeError("Spore box name must be non-empty", {
      status: null,
      authRequired: false,
      endpoint: "",
      body: null,
      code: "INVALID_CONFIG",
    });
  }
  return trimmed;
}

function buildBoxEndpoint(cfg: SporeConfig, suffix: string): string {
  const base = normalizeBaseUrl(cfg.baseUrl);
  const box = normalizeBox(cfg.box);
  const joiner = suffix.includes("?") ? "&" : "?";
  return `${base}/api${suffix}${joiner}box=${encodeURIComponent(box)}`;
}

function asFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function sporeRequest(
  cfg: SporeConfig,
  suffix: string,
  init: {
    method: "GET" | "POST" | "PUT";
    body?: unknown;
    timeoutMs?: number;
  },
): Promise<Record<string, unknown>> {
  const endpoint = buildBoxEndpoint(cfg, suffix);
  const headers = buildSporeHeaders(
    cfg,
    init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
  );
  const timeoutMs = init.timeoutMs ?? cfg.timeoutMs;
  const signal =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: init.method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SporeError(`Spore request failed at ${endpoint}: ${message}`, {
      status: null,
      authRequired: false,
      endpoint,
      body: null,
      code: "NETWORK_ERROR",
    });
  }

  const rawText = await response.text();

  if (response.status === 401) {
    throw new SporeError(`Spore authentication required (HTTP 401) at ${endpoint}`, {
      status: 401,
      authRequired: true,
      endpoint,
      body: rawText.length > 0 ? rawText : null,
      code: "AUTH_REQUIRED",
    });
  }

  if (!response.ok) {
    throw new SporeError(`Spore HTTP ${response.status} at ${endpoint}`, {
      status: response.status,
      authRequired: false,
      endpoint,
      body: rawText.length > 0 ? rawText : null,
      code: "HTTP_ERROR",
    });
  }

  if (rawText.trim().length === 0) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SporeError(`Spore returned invalid JSON at ${endpoint}`, {
      status: response.status,
      authRequired: false,
      endpoint,
      body: rawText,
      code: "INVALID_RESPONSE",
    });
  }

  if (!isRecord(parsed)) {
    throw new SporeError(`Spore returned non-object JSON payload at ${endpoint}`, {
      status: response.status,
      authRequired: false,
      endpoint,
      body: rawText,
      code: "INVALID_RESPONSE",
    });
  }

  return parsed;
}

function toUint8Array(bytes: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof bytes === "string") {
    return new TextEncoder().encode(bytes);
  }
  if (bytes instanceof Uint8Array) {
    return bytes;
  }
  return new Uint8Array(bytes);
}

export async function sporeFingerprint(cfg: SporeConfig): Promise<SporeFingerprint> {
  const data = await sporeRequest(cfg, "/status", { method: "GET" });
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  const box = normalizeBox(cfg.box);
  const explicitFingerprint =
    typeof data.fingerprint === "string" && data.fingerprint.trim().length > 0
      ? data.fingerprint.trim()
      : null;

  const computedFingerprint =
    explicitFingerprint ??
    createHash("sha256")
      .update(
        JSON.stringify({
          baseUrl,
          box,
          runtime: data,
        }),
      )
      .digest("hex");

  return {
    baseUrl,
    box,
    fingerprint: computedFingerprint,
    step: asFiniteNumberOrNull(data.step),
    runtime: data,
    capturedAt: new Date().toISOString(),
  };
}

export async function sporeReset(
  cfg: SporeConfig,
  wipe = false,
): Promise<SporeResetResult> {
  const suffix = wipe ? "/reset?wipe=1" : "/reset";
  const data = await sporeRequest(cfg, suffix, {
    method: "POST",
    body: { wipe: Boolean(wipe) },
  });
  const ok = data.ok === undefined ? true : Boolean(data.ok);
  if (!ok) {
    throw new SporeError(`Spore reset reported ok=false for box ${cfg.box}`, {
      status: 200,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/reset"),
      body: JSON.stringify(data),
      code: "HTTP_ERROR",
    });
  }
  return {
    ok: true,
    box: normalizeBox(cfg.box),
    wiped: Boolean(wipe),
    step: asFiniteNumberOrNull(data.step),
    authRequired: false,
  };
}

export async function sporeWriteFile(
  cfg: SporeConfig,
  path: string,
  bytes: Uint8Array | ArrayBuffer | string,
): Promise<SporeWriteResult> {
  const normalizedPath = path.trim();
  if (normalizedPath.length === 0) {
    throw new SporeError("Spore file path must be non-empty", {
      status: null,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/exec"),
      body: null,
      code: "INVALID_CONFIG",
    });
  }
  const payload = toUint8Array(bytes);
  const contentBase64 = Buffer.from(payload).toString("base64");
  const quotedPath = `'${normalizedPath.replace(/'/g, "'\\''")}'`;
  const dirCmd = `mkdir -p "$(dirname ${quotedPath})" && : > ${quotedPath}.b64`;
  const initRes = await sporeExec(cfg, dirCmd);
  if (!initRes.ok) {
    throw new SporeError(`Spore write init failed for path ${normalizedPath}: ${initRes.stderr}`, {
      status: 200,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/exec"),
      body: initRes.stderr,
      code: "HTTP_ERROR",
    });
  }
  const chunkSize = 24_000;
  let lastStep = initRes.step;
  for (let i = 0; i < contentBase64.length; i += chunkSize) {
    const chunk = contentBase64.slice(i, i + chunkSize);
    const appendRes = await sporeExec(cfg, `printf '%s' '${chunk}' >> ${quotedPath}.b64`);
    if (!appendRes.ok) {
      throw new SporeError(`Spore write chunk failed for path ${normalizedPath}: ${appendRes.stderr}`, {
        status: 200,
        authRequired: false,
        endpoint: buildBoxEndpoint(cfg, "/exec"),
        body: appendRes.stderr,
        code: "HTTP_ERROR",
      });
    }
    lastStep = appendRes.step ?? lastStep;
  }
  const decodeRes = await sporeExec(cfg, `base64 -d ${quotedPath}.b64 > ${quotedPath} && rm -f ${quotedPath}.b64`);
  if (!decodeRes.ok) {
    throw new SporeError(`Spore write decode failed for path ${normalizedPath}: ${decodeRes.stderr}`, {
      status: 200,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/exec"),
      body: decodeRes.stderr,
      code: "HTTP_ERROR",
    });
  }
  return {
    ok: true,
    path: normalizedPath,
    bytesWritten: payload.byteLength,
    step: decodeRes.step ?? lastStep,
    authRequired: false,
  };
}

export async function sporeExec(
  cfg: SporeConfig,
  cmd: string | string[],
  opts?: SporeExecOptions,
): Promise<SporeExecResult> {
  const isValidCmd =
    (typeof cmd === "string" && cmd.trim().length > 0) ||
    (Array.isArray(cmd) && cmd.length > 0 && cmd.every((part) => typeof part === "string" && part.length > 0));
  if (!isValidCmd) {
    throw new SporeError("Spore exec command must be a non-empty string or argv array", {
      status: null,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/exec"),
      body: null,
      code: "INVALID_CONFIG",
    });
  }

  const startedAt = Date.now();
  const data = await sporeRequest(cfg, "/exec", {
    method: "POST",
    body: {
      cmd,
      cwd: opts?.cwd,
      env: opts?.env,
      timeoutMs: opts?.timeoutMs,
    },
    timeoutMs: opts?.timeoutMs,
  });
  const elapsedMs = Date.now() - startedAt;

  const exitCode = asFiniteNumberOrNull(data.exitCode);
  const durationMs = asFiniteNumberOrNull(data.durationMs) ?? elapsedMs;
  const stdout = asStringOrEmpty(data.stdout);
  const stderr = asStringOrEmpty(data.stderr);
  const step = asFiniteNumberOrNull(data.step);
  const reportedOk = typeof data.ok === "boolean" ? data.ok : null;
  const ok = exitCode === 0 && (reportedOk === null || reportedOk === true);

  return {
    ok,
    exitCode,
    stdout,
    stderr,
    durationMs,
    step,
    authRequired: false,
    error: typeof data.error === "string" ? data.error : undefined,
  };
}

export async function sporeRewind(
  cfg: SporeConfig,
  step: number,
): Promise<SporeRewindResult> {
  if (!Number.isInteger(step) || step < 0) {
    throw new SporeError(`Spore rewind step must be a non-negative integer, received ${String(step)}`, {
      status: null,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/rewind"),
      body: null,
      code: "INVALID_CONFIG",
    });
  }
  const data = await sporeRequest(cfg, "/rewind", {
    method: "POST",
    body: { step },
  });
  const ok = data.ok === undefined ? true : Boolean(data.ok);
  if (!ok) {
    throw new SporeError(`Spore rewind to step ${step} reported ok=false`, {
      status: 200,
      authRequired: false,
      endpoint: buildBoxEndpoint(cfg, "/rewind"),
      body: JSON.stringify(data),
      code: "HTTP_ERROR",
    });
  }
  return {
    ok: true,
    step: asFiniteNumberOrNull(data.step) ?? step,
    authRequired: false,
  };
}

function normalizeReproduceFiles(
  files: Record<string, string | Uint8Array> | ReadonlyArray<SporeReproduceFile>,
): SporeReproduceFile[] {
  if (Array.isArray(files)) {
    return files.map((file) => ({
      path: file.path,
      content: file.content,
    }));
  }
  return Object.entries(files).map(([path, content]) => ({
    path,
    content,
  }));
}

export async function forkAndReproduceInSpore(
  cfg: SporeConfig,
  files: Record<string, string | Uint8Array> | ReadonlyArray<SporeReproduceFile>,
  command: string | string[],
  opts?: SporeExecOptions & { wipe?: boolean },
): Promise<SporeReproduceResult> {
  try {
    await sporeReset(cfg, opts?.wipe ?? true);
    const fingerprint = await sporeFingerprint(cfg);
    const normalizedFiles = normalizeReproduceFiles(files);
    for (const file of normalizedFiles) {
      await sporeWriteFile(cfg, file.path, file.content);
    }
    const execResult = await sporeExec(cfg, command, opts);
    return {
      ok: execResult.ok,
      exitCode: execResult.exitCode,
      stdout: execResult.stdout,
      stderr: execResult.stderr,
      durationMs: execResult.durationMs,
      step: execResult.step ?? fingerprint.step,
      environmentFingerprint: fingerprint.fingerprint,
      authRequired: false,
      error: execResult.error,
    };
  } catch (err) {
    if (err instanceof SporeError) {
      return {
        ok: false,
        exitCode: null,
        stdout: "",
        stderr: err.body ?? err.message,
        durationMs: null,
        step: null,
        environmentFingerprint: null,
        authRequired: err.authRequired,
        error: err.message,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: message,
      durationMs: null,
      step: null,
      environmentFingerprint: null,
      authRequired: false,
      error: message,
    };
  }
}
