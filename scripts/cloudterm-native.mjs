import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import { sha256Hex } from '../worker/src/crypto.ts';
import { verifyNativeReceipt } from '../src/native-receipt.mjs';

const [repo, subjectSha, reportPath, receiptPath] = process.argv.slice(2);
assert.match(subjectSha, /^[a-f0-9]{40}$/);
const git = (...args) => execFileSync('git', ['-C', repo, ...args]);
assert.equal(git('rev-parse','HEAD').toString().trim(), subjectSha);
assert.equal(git('status','--porcelain').length, 0);
const source = git('show', `${subjectSha}:src/wcwidth.ts`);
const tests = git('show', `${subjectSha}:src/wcwidth.test.ts`).toString();
const report = JSON.parse(readFileSync(reportPath,'utf8'));
const edits = report.mutants;
assert.equal(report.schema_version, 2);
assert.equal(report.total, 6);
assert.equal(report.killed, report.total);
assert.equal(edits.length, report.total);
assert.equal(new Set(edits.map(m => m.id)).size, edits.length);
const replacements = new Map([['<','<='],['>','>='],['true','false'],['false','true'],['===','!==']]);
const sources = [source, ...edits.map(m => {
  const {span_start:a, span_end:b} = m;
  assert(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b > a && b <= source.length);
  assert.equal(m.status, 'killed');
  assert.equal(source.subarray(a,b).toString(), m.original);
  assert(replacements.has(m.original) && replacements.get(m.original) === m.replacement);
  return Buffer.concat([source.subarray(0,a), Buffer.from(m.replacement), source.subarray(b)]);
})];
const variants = sources.map(bytes => {
  const js = stripTypeScriptTypes(bytes.toString()).replace('export function wcwidth','function wcwidth');
  return `(()=>{${js}\nreturn wcwidth;})()`;
});
const assertions = tests.replace(/^import .* from '(bun:test|\.\/wcwidth\.js)';$/gm,'');
const harnessCode = `// native report ${await sha256Hex(report)}; tests ${await sha256Hex(tests)}
const variants = [${variants.join(',\n')}];
export function measure({payload}) {
  const wcwidth = variants[payload.index];
  let assertions = 0, failures = 0;
  const describe = (_, fn) => fn(), test = describe;
  const expect = actual => ({toBe(expected){ assertions++; if (!Object.is(actual,expected)) failures++; }});
  ${assertions}
  const passed = assertions === 14 && failures === 0;
  return { passed, metrics:{assertions,failures}, defectsDetected:failures ? ['WIDTH_MISMATCH'] : [], summary: failures+' mismatches in '+assertions+' assertions' };
}`;
const request = { instrumentId:'cloudterm-native-width-v1', subjectId:'acoyfellow/cloudterm:src/wcwidth.ts',
  subjectSha, subjectDirty:false, harnessCode, controlPayload:{index:0}, candidatePayload:{index:0},
  requiredNumericMetrics:['assertions','failures'], plantedDefects:edits.map((m,i) => ({
    id:m.id, description:`${m.operator} at ${m.line}:${m.column}`, payload:{index:i+1}, expectDefect:'WIDTH_MISMATCH'
  })) };
if (!receiptPath) console.log(JSON.stringify(request));
else {
  const pin = { keyId:'a517fdf543209596', publicJwk:{kty:'OKP',crv:'Ed25519',x:'b3-67bpGwAnnlIdEfZ2aKdl_1wHrjNCRvOMYIF6dW9o'} };
  const {claim} = JSON.parse(readFileSync(receiptPath,'utf8'));
  const proof = await verifyNativeReceipt(claim,pin,request);
  assert.deepEqual(claim.outcome.metrics,{assertions:14, failures:0});
  console.log(JSON.stringify(proof));
}
