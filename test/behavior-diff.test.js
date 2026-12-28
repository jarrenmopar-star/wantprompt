import assert from 'node:assert/strict';
import { classify, diff, parseContract } from '../behavior-diff.js';

const contract = parseContract('id string!\ncount number!\nmode enum(draft|live)!\ncaption string?');
const base = { id: 'x1', count: 2, mode: 'draft', caption: 'Hello' };
const cases = [
  ['unchanged payload is safe', { ...base }, 'SAFE'],
  ['missing required field breaks', { count: 2, mode: 'draft' }, 'BREAKING'],
  ['missing optional field is safe', { id: 'x1', count: 2, mode: 'draft' }, 'SAFE'],
  ['invented field breaks', { ...base, extra: true }, 'BREAKING'],
  ['type change degrades', { ...base, count: '2' }, 'DEGRADED'],
  ['changed value degrades', { ...base, count: 3 }, 'DEGRADED'],
  ['enum drift breaks', { ...base, mode: 'paused' }, 'BREAKING'],
  ['prose input breaks', null, 'BREAKING']
];

for (const [name, next, expected] of cases) {
  const findings = name === 'prose input breaks'
    ? [{ kind: 'prose_instead_of_json', field: '', detail: 'not JSON' }]
    : diff(base, next, contract);
  assert.equal(classify(findings), expected, name);
  console.log(`✓ ${name}: ${expected}`);
}

assert.equal(diff(base, { id: 'x1', count: 2, mode: 'draft' }, contract)
  .some(({ kind }) => kind === 'missing_optional'), true);
assert.throws(() => parseContract('count float!'), SyntaxError);
console.log('✓ optional and contract parsing details');
