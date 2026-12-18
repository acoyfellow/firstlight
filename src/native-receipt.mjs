import { sha256Hex, verifyClaimCrypto } from '../worker/src/crypto.ts';

// The caller supplies trusted expectations, never values taken from the claim.
export async function verifyNativeReceipt(claim, pin, expected) {
  const signature = await verifyClaimCrypto(claim, pin.publicJwk, pin.keyId);
  if (!signature.ok) throw new Error(signature.reasons.join(', '));
  const { subjectId, subjectSha, harnessCode, instrumentId, plantedDefects } = expected;
  const hash = await sha256Hex(harnessCode);
  const c = claim.calibration;
  if (!subjectId || !/^[a-f0-9]{40}$/.test(subjectSha) || claim.subjectId !== subjectId ||
      claim.subjectSha !== subjectSha || claim.subjectDirty !== false) throw new Error('Subject mismatch');
  if (!harnessCode || claim.harnessHash !== hash || c.harnessHash !== hash ||
      !instrumentId || claim.instrumentId !== instrumentId || c.instrumentId !== instrumentId)
    throw new Error('Harness mismatch');
  const ids = plantedDefects.map(d => d.id);
  if (!ids.length || ids.length > 8 || new Set(ids).size !== ids.length ||
      c.defects.length !== ids.length || c.defects.some((d,i) => d.id !== ids[i] || d.caught !== true) ||
      c.passed !== true || c.controlPassed !== true || c.globalOutbound !== null ||
      c.isolateRuntime !== 'cloudflare-worker-loader' || claim.outcome.passed !== true ||
      claim.verdict !== 'VERIFIED' || claim.rejectionReasons.length) throw new Error('Calibration mismatch');
  return { claimId: claim.claimId, entryHash: claim.entryHash, subjectSha, harnessHash: hash, caught: ids.length };
}
