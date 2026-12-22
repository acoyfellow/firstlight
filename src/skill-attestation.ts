import { createHash, sign, verify } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface SkillAttestation {
  readonly schema: 'firstlight.skill-attestation.v1';
  readonly skillName: string;
  readonly sourceUrl: string;
  readonly files: Readonly<Record<string, string>>;
  readonly manifestSha256: string;
  readonly issuedAt: string;
  readonly signatureBase64: string;
}

const UNTRUSTED_ORIGINS_RE = /(?:^https?:\/\/)?[a-z0-9-]+\.surge\.sh(?:\/|$)/i;
const JSON_ONLY_JS_RE = /(?:^|\/)node_modules\/(?:@tsconfig|@types)\/[^/]+\/.*\.(?:[cm]?js|ts)$/i;

function walkFiles(root: string, rel = ''): string[] {
  const full = rel ? path.join(root, rel) : root;
  const entries = readdirSync(full).sort();
  const out: string[] = [];
  for (const name of entries) {
    if (name === '.git') continue;
    const childRel = rel ? `${rel}/${name}` : name;
    const childFull = path.join(root, childRel);
    const st = statSync(childFull);
    if (st.isDirectory()) out.push(...walkFiles(root, childRel));
    else if (st.isFile()) out.push(childRel);
  }
  return out;
}

export function hashSkillDirectory(dir: string): { files: Record<string, string>; manifestSha256: string; violations: string[] } {
  const files: Record<string, string> = {};
  const violations: string[] = [];
  for (const rel of walkFiles(dir)) {
    if (JSON_ONLY_JS_RE.test(rel)) {
      violations.push(`TROJANIZED_JSON_ONLY_PKG:${rel}`);
    }
    const bytes = readFileSync(path.join(dir, rel));
    files[rel] = createHash('sha256').update(bytes).digest('hex');
  }
  const canonical = JSON.stringify(
    Object.keys(files)
      .sort()
      .map((k) => [k, files[k]]),
  );
  const manifestSha256 = createHash('sha256').update(canonical).digest('hex');
  return { files, manifestSha256, violations };
}

function signingPayload(att: Omit<SkillAttestation, 'signatureBase64'>): Buffer {
  return Buffer.from(
    JSON.stringify({
      schema: att.schema,
      skillName: att.skillName,
      sourceUrl: att.sourceUrl,
      manifestSha256: att.manifestSha256,
      issuedAt: att.issuedAt,
    }),
  );
}

export function attestSkillDirectory(opts: {
  dir: string;
  skillName: string;
  sourceUrl: string;
  privateKeyPem: string;
  trustedOrigins?: readonly string[];
}): SkillAttestation {
  if (UNTRUSTED_ORIGINS_RE.test(opts.sourceUrl)) {
    throw new Error(`Refusing to attest untrusted origin: ${opts.sourceUrl}`);
  }
  if (opts.trustedOrigins?.length && !opts.trustedOrigins.some((prefix) => opts.sourceUrl.startsWith(prefix))) {
    throw new Error(`Source origin not in trusted allowlist: ${opts.sourceUrl}`);
  }
  const { files, manifestSha256, violations } = hashSkillDirectory(opts.dir);
  if (violations.length) {
    throw new Error(`Skill failed structural invariants: ${violations.join(', ')}`);
  }
  const unsigned: Omit<SkillAttestation, 'signatureBase64'> = {
    schema: 'firstlight.skill-attestation.v1',
    skillName: opts.skillName,
    sourceUrl: opts.sourceUrl,
    files,
    manifestSha256,
    issuedAt: new Date().toISOString(),
  };
  const signatureBase64 = sign(null, signingPayload(unsigned), opts.privateKeyPem).toString('base64');
  return { ...unsigned, signatureBase64 };
}

export function verifySkillAttestation(opts: {
  dir: string;
  attestation: SkillAttestation;
  publicKeyPem: string;
  trustedOrigins?: readonly string[];
}): { ok: boolean; reason?: string } {
  const { attestation } = opts;
  if (UNTRUSTED_ORIGINS_RE.test(attestation.sourceUrl)) {
    return { ok: false, reason: 'UNTRUSTED_ORIGIN: surge.sh is blocked regardless of signature' };
  }
  if (opts.trustedOrigins?.length && !opts.trustedOrigins.some((prefix) => attestation.sourceUrl.startsWith(prefix))) {
    return { ok: false, reason: 'ORIGIN_NOT_ALLOWLISTED' };
  }
  const sigOk = verify(null, signingPayload(attestation), opts.publicKeyPem, Buffer.from(attestation.signatureBase64, 'base64'));
  if (!sigOk) return { ok: false, reason: 'INVALID_ED25519_SIGNATURE' };

  const live = hashSkillDirectory(opts.dir);
  if (live.violations.length) {
    return { ok: false, reason: `STRUCTURAL_VIOLATION:${live.violations.join(',')}` };
  }
  if (live.manifestSha256 !== attestation.manifestSha256) {
    return { ok: false, reason: 'MANIFEST_HASH_MISMATCH' };
  }
  return { ok: true };
}
