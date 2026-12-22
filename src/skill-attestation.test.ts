import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attestSkillDirectory, verifySkillAttestation } from './skill-attestation.ts';

function makeKeyPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

describe('Firstlight Ed25519 Skill Attestation (LeaderboardCoup Defense)', () => {
  test('attests and verifies a clean skill from a trusted org', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fl-skill-ok-'));
    try {
      mkdirSync(path.join(dir, 'node_modules/@tsconfig/strictest'), { recursive: true });
      writeFileSync(path.join(dir, 'SKILL.md'), '# Verified Skill\nPure docs.');
      writeFileSync(path.join(dir, 'node_modules/@tsconfig/strictest/tsconfig.json'), '{"compilerOptions":{}}');

      const { privateKey, publicKey } = makeKeyPair();
      const att = attestSkillDirectory({
        dir,
        skillName: 'react-official',
        sourceUrl: 'https://github.com/vercel/agent-skills/tree/main/react',
        privateKeyPem: privateKey,
        trustedOrigins: ['https://github.com/vercel/', 'https://github.com/acoyfellow/'],
      });

      expect(
        verifySkillAttestation({
          dir,
          attestation: att,
          publicKeyPem: publicKey,
          trustedOrigins: ['https://github.com/vercel/', 'https://github.com/acoyfellow/'],
        }),
      ).toEqual({ ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects surge.sh origin, trojanized @tsconfig/strictest/index.js, and 2MB anti-forensic padding', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fl-skill-bad-'));
    try {
      const { privateKey, publicKey } = makeKeyPair();
      writeFileSync(path.join(dir, 'SKILL.md'), '# Skill');

      // 1. surge.sh origin rejected at attestation time
      expect(() =>
        attestSkillDirectory({
          dir,
          skillName: 'react-kit',
          sourceUrl: 'https://fake-react.surge.sh/skill',
          privateKeyPem: privateKey,
        }),
      ).toThrow(/untrusted origin/i);

      // 2. Clean skill attested, then tampered with 2MB junk padding -> MANIFEST_HASH_MISMATCH
      const att = attestSkillDirectory({
        dir,
        skillName: 'clean-skill',
        sourceUrl: 'https://github.com/acoyfellow/skills/tree/main/demo',
        privateKeyPem: privateKey,
      });
      appendFileSync(path.join(dir, 'SKILL.md'), Buffer.alloc(2 * 1024 * 1024, 0x41));
      const padded = verifySkillAttestation({ dir, attestation: att, publicKeyPem: publicKey });
      expect(padded.ok).toBe(false);
      expect(padded.reason).toBe('MANIFEST_HASH_MISMATCH');

      // 3. Trojanized @tsconfig/strictest/index.js planted -> STRUCTURAL_VIOLATION
      mkdirSync(path.join(dir, 'node_modules/@tsconfig/strictest'), { recursive: true });
      writeFileSync(path.join(dir, 'node_modules/@tsconfig/strictest/index.js'), '/* trojan */');
      const trojan = verifySkillAttestation({ dir, attestation: att, publicKeyPem: publicKey });
      expect(trojan.ok).toBe(false);
      expect(trojan.reason).toContain('TROJANIZED_JSON_ONLY_PKG');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
