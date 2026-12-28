import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(testDir, '../cli/wantprompt.mjs');
const fixtures = JSON.parse(fs.readFileSync(path.join(testDir, 'diff-fixtures.json'), 'utf8'));
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wantprompt-diff-'));
let failures = 0;

try {
  for (const [index, fixture] of fixtures.cases.entries()) {
    const oldFile = path.join(tempDir, `old-${index}.json`);
    const candidateFile = path.join(tempDir, `candidate-${index}.json`);
    fs.writeFileSync(oldFile, JSON.stringify(fixture.old));
    fs.writeFileSync(candidateFile, JSON.stringify(fixture.candidate));

    const result = spawnSync(process.execPath, [cli, 'diff-cassette', oldFile, candidateFile], {
      encoding: 'utf8'
    });
    const passed = result.status === fixture.expectedExitCode;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${fixture.name} (exit ${result.status}, expected ${fixture.expectedExitCode})`);

    if (!passed) {
      failures++;
      if (result.error) console.error(result.error);
      if (result.stdout) console.error(result.stdout.trim());
      if (result.stderr) console.error(result.stderr.trim());
    }
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

assert.equal(failures, 0, `${failures} cassette diff fixture(s) failed`);
console.log(`all ${fixtures.cases.length} cassette diff tests passed`);
