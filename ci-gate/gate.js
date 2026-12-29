'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  lintSystemPrompt,
  scanInjection,
  redact,
  estimateTokens,
} = require('../mcp/tools-lib.js');

const MAX_BYTES = 1024 * 1024;
const DEFAULT_MIN_SCORE = 60;
const DEFAULT_MAX_INJECTION = 29;

function processFile(filePath, opts) {
  const minScore = opts.minScore != null ? opts.minScore : DEFAULT_MIN_SCORE;
  const maxInjection = opts.maxInjection != null ? opts.maxInjection : DEFAULT_MAX_INJECTION;

  const entry = {
    path: filePath,
    sha256: '',
    bytes: 0,
    lint_score: 0,
    injection_score: 0,
    secrets_found: 0,
    verdict: 'fail',
    reasons: [],
  };

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_e) {
    entry.reasons.push('file not found: ' + filePath);
    return entry;
  }

  entry.bytes = stat.size;

  if (stat.size > MAX_BYTES) {
    entry.sha256 = null; // never load an oversize file just to hash it
    entry.reasons.push('file exceeds 1 MB limit (' + stat.size + ' bytes)');
    return entry;
  }

  if (stat.size === 0 || !fs.readFileSync(filePath,'utf8').trim()) {
    entry.sha256 = crypto.createHash('sha256').update('').digest('hex');
    entry.reasons.push('file is empty');
    return entry;
  }

  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    entry.reasons.push('unable to read file: ' + e.message);
    return entry;
  }

  entry.sha256 = crypto.createHash('sha256').update(text, 'utf8').digest('hex');

  const lint = lintSystemPrompt(text);
  entry.lint_score = lint.score;

  const inj = scanInjection(text);
  entry.injection_score = inj.score;

  const red = redact(text);
  entry.secrets_found = red.total;

  if (entry.lint_score < minScore) {
    entry.reasons.push('lint score ' + entry.lint_score + ' below threshold ' + minScore);
  }
  if (entry.injection_score > maxInjection) {
    entry.reasons.push('injection score ' + entry.injection_score + ' exceeds threshold ' + maxInjection);
  }
  if (entry.secrets_found > 0) {
    entry.reasons.push(entry.secrets_found + ' secret pattern(s) detected');
  }

  entry.verdict = entry.reasons.length === 0 ? 'pass' : 'fail';
  return entry;
}

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function runGate(files, opts) {
  const options = Object.assign(
    { minScore: DEFAULT_MIN_SCORE, maxInjection: DEFAULT_MAX_INJECTION },
    opts || {}
  );

  const results = files.map(function (f) {
    return processFile(f, options);
  });

  const allPass = results.every(function (r) { return r.verdict === 'pass'; });
  const verdict = allPass ? 'pass' : 'fail';
  const exitCode = allPass ? 0 : 1;

  const attestation = {
    tool: 'wantprompt-ci-gate',
    version: '1.0.0',
    generated_at: new Date().toISOString(),
    verdict: verdict,
    files: results,
  };

  return { attestation: attestation, exitCode: exitCode, results: results };
}

function parseArgs(argv) {
  var files = [], minScore = DEFAULT_MIN_SCORE, maxInjection = DEFAULT_MAX_INJECTION;
  var attestPath = null, json = false;
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a === '--min-score' || a === '--max-injection' || a === '--attest') {
      if (i + 1 >= argv.length) return { error: a + ' needs a value' };
      var v = argv[++i];
      if (a === '--attest') attestPath = v;
      else {
        var n = parseInt(v, 10);
        if (isNaN(n) || n < 0 || n > 100) return { error: a + ' must be 0-100' };
        if (a === '--min-score') minScore = n; else maxInjection = n;
      }
    } else if (a === '--json') json = true;
    else if (a.charAt(0) === '-') return { error: 'unknown flag: ' + a };
    else files.push(a);
  }
  return { files: files, minScore: minScore, maxInjection: maxInjection, attestPath: attestPath, json: json };
}

function main(argv) {
  var args = parseArgs(argv);
  if (args.error || !args.files.length) {
    console.error('usage: node gate.js [--min-score N] [--max-injection N] [--attest PATH] [--json] <prompt-file...>');
    if (args.error) console.error('error: ' + args.error);
    return 2;
  }
  var out = runGate(args.files, args);
  if (args.attestPath) fs.writeFileSync(args.attestPath, JSON.stringify(out.attestation, null, 2) + '\n');
  if (args.json) console.log(JSON.stringify(out.attestation, null, 2));
  else out.results.forEach(function (r) {
    console.log((r.verdict === 'pass' ? 'PASS' : 'FAIL') + ' ' + r.path +
      ' lint=' + r.lint_score + ' injection=' + r.injection_score + ' secrets=' + r.secrets_found +
      (r.reasons.length ? ' — ' + r.reasons.join('; ') : ''));
  });
  return out.exitCode;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { runGate: runGate, parseArgs: parseArgs, main: main };
