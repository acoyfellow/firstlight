import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyNativeReceipt } from '../../src/native-receipt.mjs';
import { sha256Hex } from '../../worker/src/crypto.ts';
const {claim} = JSON.parse(readFileSync(new URL('./receipt.json',import.meta.url)));
const pin = { keyId:'a517fdf543209596', publicJwk:{kty:'OKP',crv:'Ed25519',x:'b3-67bpGwAnnlIdEfZ2aKdl_1wHrjNCRvOMYIF6dW9o'} };
const request = JSON.parse(readFileSync(new URL('./request.json',import.meta.url)));

test('live native width receipt is signed and matches six edits', async () => {
  assert.equal(await sha256Hex(request.harnessCode),'3d6910d32e75c339c9134430a793ff9b538fd859c7ce09d5d60dc9c9973004f0');
  assert.equal((await verifyNativeReceipt(claim,pin,request)).caught,6);
});
test('a valid receipt cannot substitute another subject, instrument, harness or edit set', async () => {
  for (const delta of [{subjectSha:'a'.repeat(40)}, {subjectId:'other'}, {instrumentId:'other'},
    {harnessCode:request.harnessCode+' '}, {plantedDefects:request.plantedDefects.slice(1)}]) {
    await assert.rejects(verifyNativeReceipt(claim,pin,{...request,...delta}),/mismatch/);
  }
});
test('changing a signed field invalidates the receipt', async () => {
  await assert.rejects(verifyNativeReceipt({...claim,subjectSha:'a'.repeat(40)},pin,request),/ENTRY_HASH_TAMPERED/);
});
