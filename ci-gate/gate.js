'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Local dev: ../mcp/tools-lib.js is the single source of truth. Published
// GitHub Action: the repo checkout has no mcp/tools-lib.js, so fall back to
// the vendored copy in ./checks.js (parity asserted in test-gate.js).
let checks;
try {
  checks = require('../mcp/tools-lib.js');
} catch (_e) {
  checks = require('./checks.js');
}
const { lintSystemPrompt, scanInjection, redact } = checks;

const VERSION = '1.1.0';
const MAX_BYTES = 1024 * 1024;
const DEFAULT_MIN_SCORE = 60;
const DEFAULT_MAX_INJECTION = 29;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Deterministic JSON: object keys sorted at every depth, so the attestation
// digest is stable regardless of key insertion order.
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(function (k) {
    return JSON.stringify(k) + ':' + canonical(value[k]);
  }).join(',') + '}';
}

function attestationDigest(attestation) {
  const copy = Object.assign({}, attestation);
  delete copy.digest;
  return sha256(Buffer.from(canonical(copy), 'utf8'));
}

function processFile(filePath, opts) {
  const minScore = opts.minScore != null ? opts.minScore : DEFAULT_MIN_SCORE;
  const maxInjection = opts.maxInjection != null ? opts.maxInjection : DEFAULT_MAX_INJECTION;

  const entry = {
    path: filePath,
    sha256: null,
    bytes: 0,
    symlink: false,
    lint_score: 0,
    injection_score: 0,
    secrets_found: 0,
    verdict: 'fail',
    reasons: [],
  };

  let stat;
  try {
    entry.symlink = fs.lstatSync(filePath).isSymbolicLink();
    stat = fs.statSync(filePath); // follows symlinks: target must be a real file
  } catch (_e) {
    entry.reasons.push('file not found: ' + filePath);
    return entry;
  }

  // Directories crash readFileSync, FIFOs/devices can block forever in CI.
  if (!stat.isFile()) {
    entry.reasons.push('not a regular file: ' + filePath);
    return entry;
  }

  entry.bytes = stat.size;

  if (stat.size > MAX_BYTES) {
    entry.sha256 = null; // never load an oversize file just to hash it
    entry.reasons.push('file exceeds 1 MB limit (' + stat.size + ' bytes)');
    return entry;
  }

  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    entry.reasons.push('unable to read file: ' + e.message);
    return entry;
  }

  // A file still being written must not produce an attestation for bytes
  // that no longer exist.
  try {
    const after = fs.statSync(filePath);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || buf.length !== stat.size) {
      entry.reasons.push('file changed while reading: ' + filePath);
      entry.bytes = buf.length;
      entry.sha256 = sha256(buf);
      return entry;
    }
  } catch (_e) {
    entry.reasons.push('file changed while reading: ' + filePath);
    entry.bytes = buf.length;
    entry.sha256 = sha256(buf);
    return entry;
  }

  // Hash the raw bytes: the attestation proves exactly which bytes passed,
  // including BOM/CRLF/encoding, not a lossy text decoding of them.
  entry.sha256 = sha256(buf);

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_e) {
    entry.reasons.push('file is not valid UTF-8');
    return entry;
  }

  if (!text.trim()) {
    entry.reasons.push('file is empty');
    return entry;
  }

  let lint, inj, red;
  try {
    lint = lintSystemPrompt(text);
    inj = scanInjection(text);
    red = redact(text);
  } catch (e) {
    entry.reasons.push('scanner error: ' + e.message);
    return entry;
  }
  entry.lint_score = lint.score;
  entry.injection_score = inj.score;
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

function runGate(files, opts) {
  const options = Object.assign(
    { minScore: DEFAULT_MIN_SCORE, maxInjection: DEFAULT_MAX_INJECTION },
    opts || {}
  );

  const seen = new Set();
  const unique = files.filter(function (f) {
    if (seen.has(f)) return false;
    seen.add(f);
    return true;
  });

  const results = unique.map(function (f) {
    return processFile(f, options);
  });

  const allPass = results.length > 0 && results.every(function (r) { return r.verdict === 'pass'; });
  const verdict = allPass ? 'pass' : 'fail';
  const exitCode = allPass ? 0 : 1;

  const attestation = {
    tool: 'wantprompt-ci-gate',
    version: VERSION,
    generated_at: new Date().toISOString(),
    thresholds: { min_score: options.minScore, max_injection: options.maxInjection },
    verdict: verdict,
    files: results,
  };
  attestation.digest = attestationDigest(attestation);

  return { attestation: attestation, exitCode: exitCode, results: results };
}

// Re-check a committed attestation against the files on disk now: digest
// (tamper evidence), per-file raw-byte hash, scores recomputed under the
// attested thresholds, and verdict consistency. Paths in an attestation are
// untrusted input, so they must resolve inside the working directory —
// a crafted attestation must not make CI hash files outside the repo.
function verifyAttestation(attestation, opts) {
  const options = opts || {};
  const cwd = options.cwd || process.cwd();
  const problems = [];
  const warnings = [];

  if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) {
    return { ok: false, exitCode: 1, problems: ['attestation is not a JSON object'], warnings: warnings };
  }
  if (attestation.tool !== 'wantprompt-ci-gate') {
    problems.push('unexpected tool: ' + JSON.stringify(attestation.tool));
  }
  if (!Array.isArray(attestation.files) || attestation.files.length === 0) {
    problems.push('attestation lists no files');
    return { ok: false, exitCode: 1, problems: problems, warnings: warnings };
  }

  if (typeof attestation.digest === 'string') {
    if (attestation.digest !== attestationDigest(attestation)) {
      problems.push('digest mismatch: attestation was modified after generation');
    }
  } else {
    warnings.push('no digest (pre-1.1 attestation): tamper evidence unavailable');
  }

  let minScore = DEFAULT_MIN_SCORE;
  let maxInjection = DEFAULT_MAX_INJECTION;
  if (attestation.thresholds && typeof attestation.thresholds === 'object') {
    if (Number.isInteger(attestation.thresholds.min_score)) minScore = attestation.thresholds.min_score;
    if (Number.isInteger(attestation.thresholds.max_injection)) maxInjection = attestation.thresholds.max_injection;
  } else {
    warnings.push('no thresholds recorded (pre-1.1 attestation): assuming defaults ' +
      DEFAULT_MIN_SCORE + '/' + DEFAULT_MAX_INJECTION);
  }

  const gen = Date.parse(attestation.generated_at);
  if (isNaN(gen)) warnings.push('generated_at missing or unparseable');
  else if (gen > Date.now() + 5 * 60 * 1000) warnings.push('generated_at is in the future');

  const cwdReal = fs.realpathSync(cwd);
  let allPass = true;

  attestation.files.forEach(function (claimed, i) {
    const label = 'files[' + i + ']' + (claimed && claimed.path ? ' (' + claimed.path + ')' : '');
    if (!claimed || typeof claimed.path !== 'string' || !claimed.path) {
      problems.push(label + ': missing path');
      allPass = false;
      return;
    }
    if (path.isAbsolute(claimed.path)) {
      problems.push(label + ': absolute paths are not verifiable');
      allPass = false;
      return;
    }
    const resolved = path.resolve(cwdReal, claimed.path);
    if (resolved !== cwdReal && !resolved.startsWith(cwdReal + path.sep)) {
      problems.push(label + ': path escapes the working directory');
      allPass = false;
      return;
    }
    let real;
    try {
      real = fs.realpathSync(resolved);
    } catch (_e) {
      problems.push(label + ': file missing on disk');
      allPass = false;
      return;
    }
    if (real !== cwdReal && !real.startsWith(cwdReal + path.sep)) {
      problems.push(label + ': symlink target escapes the working directory');
      allPass = false;
      return;
    }

    const now = processFile(resolved, { minScore: minScore, maxInjection: maxInjection });
    if (now.sha256 !== claimed.sha256) {
      problems.push(label + ': sha256 mismatch (file changed since attestation)');
    }
    if (now.bytes !== claimed.bytes) {
      problems.push(label + ': byte count mismatch (' + claimed.bytes + ' attested, ' + now.bytes + ' now)');
    }
    if (now.lint_score !== claimed.lint_score) {
      problems.push(label + ': lint score mismatch (' + claimed.lint_score + ' attested, ' + now.lint_score + ' now)');
    }
    if (now.injection_score !== claimed.injection_score) {
      problems.push(label + ': injection score mismatch (' + claimed.injection_score + ' attested, ' + now.injection_score + ' now)');
    }
    if (now.secrets_found !== claimed.secrets_found) {
      problems.push(label + ': secrets count mismatch');
    }
    if (now.verdict !== claimed.verdict) {
      problems.push(label + ': verdict mismatch (' + claimed.verdict + ' attested, ' + now.verdict + ' now)');
    }
    if (claimed.verdict !== 'pass') allPass = false;
  });

  if (attestation.verdict === 'pass' && !allPass) {
    problems.push('overall verdict "pass" but at least one file did not pass');
  }
  if (attestation.verdict !== 'pass' && attestation.verdict !== 'fail') {
    problems.push('overall verdict missing or invalid: ' + JSON.stringify(attestation.verdict));
  }

  const ok = problems.length === 0;
  return { ok: ok, exitCode: ok ? 0 : 1, problems: problems, warnings: warnings };
}

function parseArgs(argv) {
  var files = [], minScore = DEFAULT_MIN_SCORE, maxInjection = DEFAULT_MAX_INJECTION;
  var attestPath = null, verifyPath = null, json = false, literal = false;
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (literal) { files.push(a); continue; }
    if (a === '--') { literal = true; continue; }
    if (a === '--min-score' || a === '--max-injection' || a === '--attest' || a === '--verify') {
      if (i + 1 >= argv.length) return { error: a + ' needs a value' };
      var v = argv[++i];
      if (a === '--attest') attestPath = v;
      else if (a === '--verify') verifyPath = v;
      else {
        if (!/^\d+$/.test(v)) return { error: a + ' must be an integer 0-100' };
        var n = parseInt(v, 10);
        if (n > 100) return { error: a + ' must be 0-100' };
        if (a === '--min-score') minScore = n; else maxInjection = n;
      }
    } else if (a === '--json') json = true;
    else if (a.charAt(0) === '-' && a.length > 1) return { error: 'unknown flag: ' + a };
    else files.push(a);
  }
  if (verifyPath && files.length) return { error: '--verify takes no prompt files' };
  if (verifyPath && attestPath) return { error: '--verify and --attest cannot be combined' };
  return {
    files: files, minScore: minScore, maxInjection: maxInjection,
    attestPath: attestPath, verifyPath: verifyPath, json: json,
  };
}

const USAGE = 'usage: node gate.js [--min-score N] [--max-injection N] [--attest PATH] [--json] <prompt-file...>\n' +
  '       node gate.js --verify <attestation.json> [--json]';

function main(argv) {
  var args = parseArgs(argv);
  if (args.error || (!args.verifyPath && !args.files.length)) {
    console.error(USAGE);
    if (args.error) console.error('error: ' + args.error);
    return 2;
  }

  if (args.verifyPath) {
    let attestation;
    try {
      attestation = JSON.parse(fs.readFileSync(args.verifyPath, 'utf8'));
    } catch (e) {
      console.error('error: cannot read attestation ' + args.verifyPath + ': ' + e.message);
      return 2;
    }
    const result = verifyAttestation(attestation);
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      result.warnings.forEach(function (w) { console.log('WARN ' + w); });
      result.problems.forEach(function (p) { console.log('FAIL ' + p); });
      console.log(result.ok
        ? 'PASS attestation verified: ' + attestation.files.length + ' file(s) match, verdict ' + attestation.verdict
        : 'FAIL attestation verification: ' + result.problems.length + ' problem(s)');
    }
    return result.exitCode;
  }

  var out = runGate(args.files, args);
  if (args.attestPath) {
    try {
      fs.writeFileSync(args.attestPath, JSON.stringify(out.attestation, null, 2) + '\n');
    } catch (e) {
      console.error('error: cannot write attestation ' + args.attestPath + ': ' + e.message);
      return 2;
    }
  }
  if (args.json) console.log(JSON.stringify(out.attestation, null, 2));
  else out.results.forEach(function (r) {
    console.log((r.verdict === 'pass' ? 'PASS' : 'FAIL') + ' ' + r.path +
      ' lint=' + r.lint_score + ' injection=' + r.injection_score + ' secrets=' + r.secrets_found +
      (r.reasons.length ? ' — ' + r.reasons.join('; ') : ''));
  });
  return out.exitCode;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = {
  runGate: runGate,
  verifyAttestation: verifyAttestation,
  attestationDigest: attestationDigest,
  parseArgs: parseArgs,
  main: main,
  VERSION: VERSION,
};
