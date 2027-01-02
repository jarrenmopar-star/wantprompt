'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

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

const VERSION = '1.13.0';
const MAX_BYTES = 1024 * 1024;
const DEFAULT_MIN_SCORE = 60;
const DEFAULT_MAX_INJECTION = 29;
const CONFIG_NAME = 'wantprompt-gate.json';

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

// --- policy config (v1.7.0) ---
// One committed wantprompt-gate.json defines the policy: candidate files,
// global thresholds, exclude patterns, and per-path threshold overrides
// (system prompts strict, examples lenient) — instead of repeating flags in
// every workflow. Precedence per dimension: explicit CLI flag > last matching
// override > config global > built-in default. The attestation records the
// config path + raw-byte sha256, the excluded candidates, and the effective
// thresholds on every file, all digest-covered, so --verify needs no config
// file and a policy change is visible in the proof. Config is strict:
// unknown keys, out-of-range thresholds, absolute or `..` patterns, and
// duplicate override patterns are usage errors (exit 2), never silently
// ignored — a typo'd policy must not quietly gate less.
const CONFIG_MAX_BYTES = 256 * 1024;
const CONFIG_KEYS = ['version', 'files', 'min_score', 'max_injection', 'exclude', 'overrides'];
const OVERRIDE_KEYS = ['pattern', 'min_score', 'max_injection'];

function configPatternError(p) {
  if (typeof p !== 'string' || p === '') return 'must be a non-empty string';
  if (p.length > 500) return 'exceeds 500 characters';
  if (/[\0-\x1f\x7f]/.test(p)) return 'contains control characters';
  if (path.isAbsolute(p)) return 'absolute paths are not allowed in config (keep it portable)';
  if (p.length > 1 && p.charAt(p.length - 1) === '/') return 'trailing slash: a pattern must name files, not a directory';
  const segs = p.split('/');
  for (let i = 0; i < segs.length; i++) {
    if (segs[i] === '..') return 'a ".." path segment is not allowed';
    if (segs[i] === '') return 'empty path segment';
    if (segs[i] !== '**') {
      const compiled = globCompileSegment(segs[i]);
      if (compiled.error) return compiled.error;
    }
  }
  return null;
}

function configThresholdError(v) {
  return Number.isInteger(v) && v >= 0 && v <= 100 ? null : 'must be an integer 0-100';
}

function validateConfig(config) {
  const problems = [];
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return ['config is not a JSON object'];
  }
  Object.keys(config).forEach(function (k) {
    if (CONFIG_KEYS.indexOf(k) === -1) problems.push('unknown key "' + k + '"');
  });
  if (config.version !== undefined && config.version !== 1) {
    problems.push('version must be 1');
  }
  ['min_score', 'max_injection'].forEach(function (k) {
    if (config[k] !== undefined) {
      const e = configThresholdError(config[k]);
      if (e) problems.push(k + ' ' + e);
    }
  });
  [['files', 500], ['exclude', 200]].forEach(function (pair) {
    const k = pair[0];
    if (config[k] === undefined) return;
    if (!Array.isArray(config[k])) { problems.push(k + ' must be an array of patterns'); return; }
    if (config[k].length > pair[1]) problems.push(k + ' lists more than ' + pair[1] + ' patterns');
    config[k].forEach(function (p, i) {
      const e = configPatternError(p);
      if (e) problems.push(k + '[' + i + '] ' + JSON.stringify(p) + ': ' + e);
    });
  });
  if (config.overrides !== undefined) {
    if (!Array.isArray(config.overrides)) {
      problems.push('overrides must be an array');
    } else {
      if (config.overrides.length > 200) problems.push('overrides lists more than 200 entries');
      const seenPatterns = new Set();
      config.overrides.forEach(function (o, i) {
        const label = 'overrides[' + i + ']';
        if (!o || typeof o !== 'object' || Array.isArray(o)) {
          problems.push(label + ' is not an object');
          return;
        }
        Object.keys(o).forEach(function (k) {
          if (OVERRIDE_KEYS.indexOf(k) === -1) problems.push(label + ': unknown key "' + k + '"');
        });
        const pe = configPatternError(o.pattern);
        if (pe) problems.push(label + '.pattern ' + JSON.stringify(o.pattern) + ': ' + pe);
        else if (seenPatterns.has(o.pattern)) {
          problems.push(label + ': duplicate override pattern ' + JSON.stringify(o.pattern));
        } else seenPatterns.add(o.pattern);
        let sets = 0;
        ['min_score', 'max_injection'].forEach(function (k) {
          if (o[k] !== undefined) {
            sets++;
            const e = configThresholdError(o[k]);
            if (e) problems.push(label + '.' + k + ' ' + e);
          }
        });
        if (sets === 0) problems.push(label + ' sets neither min_score nor max_injection');
      });
    }
  }
  return problems;
}

function loadConfigFile(configPath) {
  let stat;
  try { stat = fs.statSync(configPath); } catch (e) {
    return { error: 'cannot read config ' + configPath + ': ' + e.message };
  }
  if (!stat.isFile()) return { error: 'config is not a regular file: ' + configPath };
  if (stat.size > CONFIG_MAX_BYTES) {
    return { error: 'config exceeds 256 KB limit (' + stat.size + ' bytes): ' + configPath };
  }
  let buf;
  try { buf = fs.readFileSync(configPath); } catch (e) {
    return { error: 'cannot read config ' + configPath + ': ' + e.message };
  }
  let config;
  try { config = JSON.parse(buf.toString('utf8')); } catch (e) {
    return { error: 'cannot parse config ' + configPath + ': ' + e.message };
  }
  const problems = validateConfig(config);
  if (problems.length) return { error: 'invalid config ' + configPath + ': ' + problems.join('; ') };
  return { config: config, sha256: sha256(buf) };
}

// Match a config pattern against a candidate path (not a filesystem scan):
// `**` as a whole segment matches zero or more segments (dot segments
// included — the candidate was already selected, this only classifies it),
// other segments use the glob segment rules incl. the leading-dot rule, and
// a literal pattern matches the path itself or anything under it as a
// directory prefix (exclude: ["prompts/drafts"]).
function matchPathPattern(pattern, p) {
  let rel = String(p).split(path.sep).join('/');
  if (rel.startsWith('./')) rel = rel.slice(2);
  const pat = pattern.startsWith('./') ? pattern.slice(2) : pattern;
  if (!globHasMagic(pat)) return rel === pat || rel.startsWith(pat + '/');
  const pSegs = pat.split('/');
  const sSegs = rel.split('/');
  const memo = new Map();
  function go(pi, si) {
    const key = pi + ':' + si;
    if (memo.has(key)) return memo.get(key);
    let ok;
    if (pi === pSegs.length) ok = si === sSegs.length;
    else if (pSegs[pi] === '**') {
      ok = go(pi + 1, si) || (si < sSegs.length && go(pi, si + 1));
    } else if (si >= sSegs.length) ok = false;
    else {
      const compiled = globCompileSegment(pSegs[pi]);
      ok = !compiled.error &&
        globSegmentMatches(compiled.re, sSegs[si], pSegs[pi].charAt(0) === '.') &&
        go(pi + 1, si + 1);
    }
    memo.set(key, ok);
    return ok;
  }
  return go(0, 0);
}

// A pattern matches a candidate in its given form, or — for an absolute
// candidate inside cwd — in repo-relative form, so committed relative
// overrides still apply when CI passes absolute paths.
function matchCandidate(pattern, filePath, cwd) {
  if (matchPathPattern(pattern, filePath)) return true;
  if (path.isAbsolute(filePath)) {
    const rel = path.relative(cwd || process.cwd(), filePath).split(path.sep).join('/');
    if (rel && rel !== '..' && !rel.startsWith('../')) return matchPathPattern(pattern, rel);
  }
  return false;
}

// Effective thresholds for one file. opts: {minScore, maxInjection} global
// base (config global or default, resolved by the caller), overrides from
// config (last match wins per dimension), cliMinScore/cliMaxInjection when
// the flag was explicit (null otherwise) — an explicit flag wins outright.
function effectiveThresholds(filePath, opts) {
  const o = opts || {};
  let minScore = o.minScore != null ? o.minScore : DEFAULT_MIN_SCORE;
  let maxInjection = o.maxInjection != null ? o.maxInjection : DEFAULT_MAX_INJECTION;
  (o.overrides || []).forEach(function (ov) {
    if (!ov || typeof ov.pattern !== 'string') return;
    if (!matchCandidate(ov.pattern, filePath, o.cwd)) return;
    if (Number.isInteger(ov.min_score)) minScore = ov.min_score;
    if (Number.isInteger(ov.max_injection)) maxInjection = ov.max_injection;
  });
  if (o.cliMinScore != null) minScore = o.cliMinScore;
  if (o.cliMaxInjection != null) maxInjection = o.cliMaxInjection;
  return { min_score: minScore, max_injection: maxInjection };
}

// --changed-from REF validation: fail-closed. Only characters that cannot be
// used to inject options or path traversal into a git rev-parse/diff call.
function changedFromRefError(ref) {
  if (ref === '') return '--changed-from needs a non-empty ref';
  if (ref.charAt(0) === '-') return '--changed-from ref must not start with "-": ' + ref;
  if (/[\s\0-\x1f\x7f]/.test(ref)) return '--changed-from ref contains whitespace or control characters: ' + ref;
  if (ref.indexOf('..') !== -1) return '--changed-from ref must not contain "..": ' + ref;
  if (ref.indexOf('@{') !== -1) return '--changed-from ref must not contain "@{": ' + ref;
  if (ref.indexOf('\\') !== -1) return '--changed-from ref must not contain backslash: ' + ref;
  if (/[:?*[]/.test(ref)) return '--changed-from ref contains a forbidden character: ' + ref;
  if (/[^A-Za-z0-9.\/_\-~^]/.test(ref)) return '--changed-from ref contains a forbidden character: ' + ref;
  return null;
}

const GIT_TIMEOUT = 30000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

// Run one git command (execFileSync only, never a shell, never a string-built
// command) at repoRoot. Any failure is surfaced as a changed-set error so the
// caller fails closed instead of gating all or gating none.
function gitCapture(args, repoRoot, op) {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT,
      maxBuffer: GIT_MAX_BUFFER,
      cwd: repoRoot,
    });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('git binary not found');
    throw new Error(op + ' failed: ' + e.message);
  }
}

// Union of changed paths vs REF: three-dot diff (merge-base -> HEAD), unstaged
// vs index, staged vs HEAD, plus untracked files. Parse -z name-status:
// STATUS\0path\0 normally, R100/C100\0old\0new\0 for renames/copies (both
// paths enter the set). Deleted files stay in the set.
function computeChangedSet(ref) {
  var repoRoot;
  try {
    repoRoot = gitCapture(['rev-parse', '--show-toplevel'], null,
      'git rev-parse --show-toplevel').replace(/\r?\n$/, '');
  } catch (e) {
    return { error: 'not a git repository (' + e.message + ')' };
  }
  try {
    gitCapture(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], repoRoot,
      'git rev-parse --verify --quiet ' + ref + '^{commit}');
  } catch (e) {
    return { error: 'ref does not resolve to a commit: ' + e.message };
  }
  var changed = new Set();
  var collect = function (out) {
    var tokens = String(out).split('\0');
    for (var i = 0; i < tokens.length; ) {
      var status = tokens[i++];
      if (status === '') continue;
      var twoPaths = (status.charAt(0) === 'R' || status.charAt(0) === 'C');
      if (twoPaths) {
        var old = tokens[i++];
        var nu = tokens[i++];
        if (old) changed.add(old);
        if (nu) changed.add(nu);
      } else {
        var p = tokens[i++];
        if (p) changed.add(p);
      }
    }
  };
  var ops = [
    ['diff', '--name-status', '-z', '-M', ref + '...HEAD', '--'],
    ['diff', '--name-status', '-z', '-M', '--'],
    ['diff', '--cached', '--name-status', '-z', '-M', '--'],
  ];
  for (var o = 0; o < ops.length; o++) {
    try {
      collect(gitCapture(ops[o], repoRoot, 'git ' + ops[o].join(' ')));
    } catch (e) {
      return { error: e.message };
    }
  }
  // ls-files emits plain NUL-separated paths, NOT name-status pairs: feeding
  // it through collect() would treat every other path as a status token and
  // silently drop untracked candidates from the changed set.
  try {
    var untracked = gitCapture(['ls-files', '--others', '--exclude-standard', '-z'],
      repoRoot, 'git ls-files --others');
    untracked.split('\0').forEach(function (p) { if (p) changed.add(p); });
  } catch (e) {
    return { error: e.message };
  }
  return { set: changed, repoRoot: repoRoot };
}

// Resolve a CLI candidate against cwd and return its repo-relative POSIX path
// versus repo root, or null when it lies outside the repository (it cannot be
// proved unchanged, so gating it would be unsound).
function candidateRepoPath(candidate, repoRoot) {
  var resolved = path.resolve(process.cwd(), candidate);
  // git reports the real repo root; resolve symlinks in the candidate's
  // parent (the candidate itself may be deleted) so a symlinked checkout
  // path (e.g. /tmp on macOS) still matches instead of erroring outside-repo.
  try {
    resolved = path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
  } catch (_e) { /* parent gone too: fall through with the lexical path */ }
  var root = repoRoot;
  try { root = fs.realpathSync(repoRoot); } catch (_e) { /* keep lexical */ }
  if (resolved !== root && resolved.indexOf(root + path.sep) !== 0) return null;
  return path.relative(root, resolved).split(path.sep).join('/');
}

// --- explain findings (v1.8) ---
// A bare "lint score 42 below threshold 60" tells nobody what to change.
// The scanners already produce findings + fixes; surface them (capped,
// secret-safe) in console, annotations, job summary and SARIF messages.
// Lint msg/fix are templated text, still run through redact() and capped.
// Injection findings contribute type/count/weight ONLY — never the matched
// text (a base64-blob match could carry a secret fragment). Secret findings
// contribute rule name/count only — never a value.
const MAX_FINDINGS = 8;
const FINDING_TEXT_CAP = 300;

function findingText(s) {
  const clean = redact(String(s == null ? '' : s)).redacted.replace(/\s+/g, ' ').trim();
  return clean.length > FINDING_TEXT_CAP ? clean.slice(0, FINDING_TEXT_CAP - 1) + '…' : clean;
}

function buildFindings(lint, inj, red) {
  const out = [];
  const rank = { bad: 0, warn: 1, good: 2 };
  const lintFindings = (lint && Array.isArray(lint.findings) ? lint.findings : [])
    .filter(function (f) { return f && f.level !== 'good'; })
    .slice()
    .sort(function (a, b) { return (rank[a.level] != null ? rank[a.level] : 1) - (rank[b.level] != null ? rank[b.level] : 1); });
  lintFindings.slice(0, 5).forEach(function (f) {
    out.push({ kind: 'lint', level: f.level === 'bad' ? 'bad' : 'warn',
      msg: findingText(f.msg), fix: findingText(f.fix) });
  });
  const byType = {};
  (inj && Array.isArray(inj.findings) ? inj.findings : []).forEach(function (f) {
    if (!f || typeof f.type !== 'string') return;
    const cur = byType[f.type] || { kind: 'injection', type: f.type, count: 0, weight: 0 };
    cur.count++;
    if (Number.isFinite(f.weight)) cur.weight = Math.max(cur.weight, f.weight);
    byType[f.type] = cur;
  });
  Object.keys(byType).map(function (k) { return byType[k]; })
    .sort(function (a, b) { return b.weight - a.weight || b.count - a.count; })
    .slice(0, 5)
    .forEach(function (f) { out.push(f); });
  const counts = (red && red.counts) || {};
  Object.keys(counts).sort().slice(0, 5).forEach(function (name) {
    out.push({ kind: 'secret', type: name, count: counts[name] });
  });
  return out.slice(0, MAX_FINDINGS);
}

function explainLine(f) {
  if (!f) return '';
  if (f.kind === 'lint') return '[' + f.level + '] ' + f.msg + (f.fix ? ' Fix: ' + f.fix : '');
  if (f.kind === 'injection') {
    return 'injection pattern ' + f.type + ' ×' + f.count + ' (weight ' + f.weight +
      ' each) — remove it, or quote it as data the model must not obey.';
  }
  if (f.kind === 'secret') {
    return 'secret pattern ' + f.type + ' ×' + f.count +
      ' (values never reported) — remove it and rotate the credential if it was real.';
  }
  return '';
}

function explainLines(r) {
  return (r && Array.isArray(r.findings) ? r.findings : [])
    .map(explainLine).filter(Boolean);
}

// One-line top finding for annotations/SARIF, bounded.
function topExplain(r) {
  const lines = explainLines(r);
  if (!lines.length) return '';
  const s = ' Top finding: ' + lines[0];
  return s.length > 400 ? s.slice(0, 399) + '…' : s;
}

// Machine-readable explain report (v1.12): the structured findings behind
// --explain --json. Deliberately a SIBLING of the attestation, never inside
// it: findings are display-only, so the attested schema/digest stay exactly
// as before and `attested: false` says so in the output itself. A consumer
// that saves the whole wrapper and feeds it to --verify fails closed (it is
// not an attestation); the nested attestation verifies on its own.
// Findings inherit buildFindings' safety: lint msg/fix redacted + capped,
// injection type/count/weight only, secret rule/count only.
function explainReport(results) {
  return {
    attested: false,
    files: (Array.isArray(results) ? results : []).map(function (r) {
      return {
        path: r.path,
        verdict: r.verdict,
        findings: Array.isArray(r.findings) ? r.findings : [],
        lines: explainLines(r),
      };
    }),
  };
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
    structural: false,
    reasons: [],
    // Display-only explain findings (v1.8): why it failed + how to fix it.
    // Stripped before the attestation is built, so the attested schema and
    // digest are unchanged and old attestations still verify.
    findings: [],
    // Effective thresholds this file was judged under (config overrides
    // included), digest-covered so --verify recomputes the same verdict
    // without needing the config file.
    thresholds: { min_score: minScore, max_injection: maxInjection },
  };

  let stat;
  try {
    entry.symlink = fs.lstatSync(filePath).isSymbolicLink();
    stat = fs.statSync(filePath); // follows symlinks: target must be a real file
  } catch (_e) {
    entry.structural = true;
    entry.reasons.push('file not found: ' + filePath);
    return entry;
  }

  // Directories crash readFileSync, FIFOs/devices can block forever in CI.
  if (!stat.isFile()) {
    entry.structural = true;
    entry.reasons.push('not a regular file: ' + filePath);
    return entry;
  }

  entry.bytes = stat.size;

  if (stat.size > MAX_BYTES) {
    entry.sha256 = null; // never load an oversize file just to hash it
    entry.structural = true;
    entry.reasons.push('file exceeds 1 MB limit (' + stat.size + ' bytes)');
    return entry;
  }

  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    entry.structural = true;
    entry.reasons.push('unable to read file: ' + e.message);
    return entry;
  }

  // A file still being written must not produce an attestation for bytes
  // that no longer exist.
  try {
    const after = fs.statSync(filePath);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || buf.length !== stat.size) {
      entry.structural = true;
    entry.reasons.push('file changed while reading: ' + filePath);
      entry.bytes = buf.length;
      entry.sha256 = sha256(buf);
      return entry;
    }
  } catch (_e) {
    entry.structural = true;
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
    entry.structural = true;
    entry.reasons.push('file is not valid UTF-8');
    return entry;
  }

  if (!text.trim()) {
    entry.structural = true;
    entry.reasons.push('file is empty');
    return entry;
  }

  let lint, inj, red;
  try {
    lint = lintSystemPrompt(text);
    inj = scanInjection(text);
    red = redact(text);
  } catch (e) {
    entry.structural = true;
    entry.reasons.push('scanner error: ' + e.message);
    return entry;
  }
  entry.lint_score = lint.score;
  entry.injection_score = inj.score;
  entry.secrets_found = red.total;
  entry.findings = buildFindings(lint, inj, red);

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
    const eff = effectiveThresholds(f, options);
    return processFile(f, { minScore: eff.min_score, maxInjection: eff.max_injection });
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
    // Attested entries carry no display findings (see processFile): schema
    // and digest stay exactly as pre-v1.8, old attestations still verify.
    files: results.map(function (r) {
      const copy = Object.assign({}, r);
      delete copy.findings;
      return copy;
    }),
  };
  // Baseline ratchet: attestation.verdict stays absolute (every file vs
  // thresholds); attestation.ratchet is the adoption verdict — legacy
  // failures grandfathered, only regressions fail. Digest covers both.
  let finalExit = exitCode;
  if (options.baseline) {
    attestation.ratchet = compareBaseline(results, options.baseline, options);
    finalExit = attestation.ratchet.verdict === 'pass' ? 0 : 1;
  }
  // Changed-files mode: the changed_from block is part of the attested state,
  // so it is added before the digest and covered by it.
  if (options.changedFromAtt) attestation.changed_from = options.changedFromAtt;
  // Policy provenance: config path + raw-byte hash + excluded candidates,
  // covered by the digest like everything else attested.
  if (options.configAtt) attestation.config = options.configAtt;
  attestation.digest = attestationDigest(attestation);

  return { attestation: attestation, exitCode: finalExit, results: results };
}

// --- baseline ratchet (v1.2) ---
// Turning a gate on for legacy prompts fails CI on day one, so nobody turns
// it on. A baseline is a prior attestation: files already failing are
// grandfathered, and the run fails only on regression — lint drop,
// injection rise, new secrets, a new failing file, pass->fail, structural
// errors (missing/oversize/invalid: never grandfathered), or loosening the
// thresholds the baseline was recorded under.
function baselineKey(p) { return path.normalize(p); }

function validateBaseline(baseline) {
  const problems = [];
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    return ['baseline is not a JSON object'];
  }
  if (baseline.tool !== 'wantprompt-ci-gate') problems.push('unexpected tool: ' + JSON.stringify(baseline.tool));
  if (typeof baseline.digest !== 'string' || !baseline.digest) {
    problems.push('baseline has no digest: re-create it with --update-baseline (tamper evidence required)');
  } else if (baseline.digest !== attestationDigest(baseline)) {
    problems.push('baseline digest mismatch: baseline was modified after generation');
  }
  if (!Array.isArray(baseline.files) || baseline.files.length === 0) {
    problems.push('baseline lists no files');
    return problems;
  }
  const seen = new Set();
  baseline.files.forEach(function (f, i) {
    const label = 'baseline files[' + i + ']' + (f && f.path ? ' (' + f.path + ')' : '');
    if (!f || typeof f.path !== 'string' || !f.path) { problems.push(label + ': missing path'); return; }
    if (path.isAbsolute(f.path)) problems.push(label + ': absolute paths are not allowed in a baseline');
    const key = baselineKey(f.path);
    if (key === '..' || key.startsWith('..' + path.sep)) problems.push(label + ': path escapes the working directory');
    if (seen.has(key)) problems.push(label + ': duplicate baseline path');
    seen.add(key);
    [['lint_score', 100], ['injection_score', 100], ['secrets_found', 100000]].forEach(function (pair) {
      if (!Number.isInteger(f[pair[0]]) || f[pair[0]] < 0 || f[pair[0]] > pair[1]) {
        problems.push(label + ': ' + pair[0] + ' missing or out of range');
      }
    });
    if (f.verdict !== 'pass' && f.verdict !== 'fail') problems.push(label + ': verdict missing or invalid');
    if (f.thresholds !== undefined) {
      const ft = f.thresholds;
      if (!ft || typeof ft !== 'object' || Array.isArray(ft) ||
          configThresholdError(ft.min_score) || configThresholdError(ft.max_injection)) {
        problems.push(label + ': thresholds missing or out of range');
      }
    }
  });
  return problems;
}

function loadBaselineFile(baselinePath) {
  let stat;
  try { stat = fs.statSync(baselinePath); } catch (e) {
    return { error: 'cannot read baseline ' + baselinePath + ': ' + e.message };
  }
  if (!stat.isFile()) return { error: 'baseline is not a regular file: ' + baselinePath };
  if (stat.size > 10 * 1024 * 1024) return { error: 'baseline exceeds 10 MB limit (' + stat.size + ' bytes)' };
  let baseline;
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  } catch (e) {
    return { error: 'cannot parse baseline ' + baselinePath + ': ' + e.message };
  }
  const problems = validateBaseline(baseline);
  if (problems.length) return { error: 'invalid baseline: ' + problems.join('; ') };
  return { baseline: baseline };
}

function compareBaseline(results, baseline, opts) {
  const regressions = [];
  const grandfathered = [];
  const improved = [];
  const newFiles = [];
  const baseByKey = new Map();
  baseline.files.forEach(function (f) { baseByKey.set(baselineKey(f.path), f); });

  // Threshold loosening is judged per file on effective thresholds (config
  // overrides included): loosening the global while an override keeps a
  // file strict is not a regression for that file, and loosening one
  // file's override is — even when the global never moved. Files not gated
  // this run are not judged (removed_files warns separately), except on a
  // zero-gated run, where the baseline still binds every recorded file.
  const bt = baseline.thresholds;
  const resultByKey = new Map();
  results.forEach(function (r) { resultByKey.set(baselineKey(r.path), r); });
  const judged = results.length === 0 ? baseline.files : baseline.files.filter(function (f) {
    return resultByKey.has(baselineKey(f.path));
  });
  if (judged.length === 0 && bt) {
    if (Number.isInteger(bt.min_score) && opts.minScore < bt.min_score) {
      regressions.push('min-score loosened vs baseline (' + bt.min_score + ' -> ' + opts.minScore + ')');
    }
    if (Number.isInteger(bt.max_injection) && opts.maxInjection > bt.max_injection) {
      regressions.push('max-injection loosened vs baseline (' + bt.max_injection + ' -> ' + opts.maxInjection + ')');
    }
  }
  judged.forEach(function (f) {
    const baseEff = (f.thresholds && Number.isInteger(f.thresholds.min_score) &&
        Number.isInteger(f.thresholds.max_injection))
      ? f.thresholds
      : (bt && Number.isInteger(bt.min_score) && Number.isInteger(bt.max_injection) ? bt : null);
    if (!baseEff) return;
    const cur = resultByKey.get(baselineKey(f.path));
    const curEff = cur && cur.thresholds ? cur.thresholds : effectiveThresholds(f.path, opts);
    if (curEff.min_score < baseEff.min_score) {
      regressions.push(f.path + ': min-score loosened vs baseline (' +
        baseEff.min_score + ' -> ' + curEff.min_score + ')');
    }
    if (curEff.max_injection > baseEff.max_injection) {
      regressions.push(f.path + ': max-injection loosened vs baseline (' +
        baseEff.max_injection + ' -> ' + curEff.max_injection + ')');
    }
  });

  const currentKeys = new Set();
  results.forEach(function (r) {
    const key = baselineKey(r.path);
    currentKeys.add(key);
    const base = baseByKey.get(key);
    if (r.structural) {
      regressions.push(r.path + ': structural error (' + r.reasons.join('; ') + ') — never grandfathered');
      return;
    }
    if (!base) {
      newFiles.push(r.path);
      if (r.verdict !== 'pass') {
        regressions.push(r.path + ': new file fails the gate (' + r.reasons.join('; ') + ')');
      }
      return;
    }
    const before = regressions.length;
    if (r.lint_score < base.lint_score) {
      regressions.push(r.path + ': lint score dropped ' + base.lint_score + ' -> ' + r.lint_score);
    }
    if (r.injection_score > base.injection_score) {
      regressions.push(r.path + ': injection score rose ' + base.injection_score + ' -> ' + r.injection_score);
    }
    if (r.secrets_found > base.secrets_found) {
      regressions.push(r.path + ': secret patterns rose ' + base.secrets_found + ' -> ' + r.secrets_found);
    }
    if (base.verdict === 'pass' && r.verdict !== 'pass' && regressions.length === before) {
      regressions.push(r.path + ': was passing in baseline, now fails (' + r.reasons.join('; ') + ')');
    }
    if (regressions.length === before) {
      if (r.verdict !== 'pass') grandfathered.push(r.path);
      else if (base.verdict !== 'pass') improved.push(r.path);
    }
  });

  const removedFiles = baseline.files
    .filter(function (f) { return !currentKeys.has(baselineKey(f.path)); })
    .map(function (f) { return f.path; });

  return {
    verdict: regressions.length === 0 ? 'pass' : 'fail',
    baseline_digest: baseline.digest || null,
    regressions: regressions,
    grandfathered: grandfathered,
    improved: improved,
    new_files: newFiles,
    removed_files: removedFiles,
  };
}

// Changed-files attestation exception: an empty files list verifies only when
// the digest is present and matches, changed_from is an object with gated ===
// 0, skipped an array, ref a non-empty string, and the verdict is pass.
function changedFromEmptyOk(attestation) {
  if (attestation.verdict !== 'pass') return false;
  if (typeof attestation.digest !== 'string' || !attestation.digest) return false;
  if (attestation.digest !== attestationDigest(attestation)) return false;
  var cf = attestation.changed_from;
  if (!cf || typeof cf !== 'object' || Array.isArray(cf)) return false;
  if (cf.gated !== 0) return false;
  if (!Array.isArray(cf.skipped)) return false;
  if (cf.candidates !== cf.skipped.length) return false;
  if (typeof cf.ref !== 'string' || cf.ref === '') return false;
  return true;
}


// --- attestation freshness gate (v1.13) ---
// --verify proves the files still match the attestation; it does not prove
// anyone re-ran the gate lately. A committed attestation from a year ago
// verifies forever while thresholds, checks, and the prompts' context rot
// around it. --max-age-days N (verify only) binds verification to the
// digest-covered generated_at: older than N days fails, exactly N passes,
// and anything unprovable (missing/impossible/non-ISO timestamp, or a
// future date beyond clock skew that would stay "fresh" indefinitely)
// fails closed. Ungated verify keeps the pre-1.13 warning behavior.
const MAX_AGE_DAYS_LIMIT = 3650;
const FRESHNESS_SKEW_MS = 5 * 60 * 1000;

// Strict ISO 8601 parse: Date.parse rolls impossible dates over
// (2027-02-30 -> Mar 2) and accepts free-text dates, either of which could
// launder a stale attestation into a fresh-looking one. Validate every
// component (leap years included) and compute the instant arithmetically.
// Returns epoch ms, or null. Accepts Z or a numeric offset.
function parseGeneratedAt(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return null;
  const year = +m[1], month = +m[2], day = +m[3];
  const hour = +m[4], minute = +m[5], second = +m[6];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  let offsetMs = 0;
  if (m[8] !== 'Z') {
    const offHour = +m[8].slice(1, 3), offMinute = +m[8].slice(4, 6);
    if (offHour > 14 || offMinute > 59 || (offHour === 14 && offMinute > 0)) return null;
    offsetMs = (offHour * 60 + offMinute) * 60000 * (m[8].charAt(0) === '-' ? -1 : 1);
  }
  const fracMs = m[7] ? Math.round(parseFloat('0' + m[7]) * 1000) : 0;
  return Date.UTC(year, month - 1, day, hour, minute, second, fracMs) - offsetMs;
}

function maxAgeDaysError(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value <= 0 || value > MAX_AGE_DAYS_LIMIT) {
    return '--max-age-days must be a number > 0 and <= ' + MAX_AGE_DAYS_LIMIT +
      ' (e.g. 30 or 0.5)';
  }
  return null;
}

function formatDays(days) {
  const rounded = Math.round(days * 1000) / 1000;
  // A sub-milli-day limit/age must not render as "0" in the failure line.
  return String(rounded === 0 && days !== 0 ? days : rounded);
}

// Returns null when ungated; otherwise { freshness, problems } where
// freshness is the machine-readable block carried in the verify result.
function checkFreshness(attestation, options) {
  if (options.maxAgeDays === undefined || options.maxAgeDays === null) return null;
  const problems = [];
  const generatedAt = attestation && typeof attestation.generated_at === 'string'
    ? attestation.generated_at : null;
  const freshness = {
    max_age_days: options.maxAgeDays,
    generated_at: generatedAt,
    age_days: null,
    fresh: false,
  };
  const limitError = maxAgeDaysError(options.maxAgeDays);
  if (limitError) { problems.push(limitError); return { freshness: freshness, problems: problems }; }
  const now = options.now === undefined ? Date.now()
    : (options.now instanceof Date ? options.now.getTime() : Number(options.now));
  if (!Number.isFinite(now)) {
    problems.push('freshness check time is invalid; --max-age-days fails closed');
    return { freshness: freshness, problems: problems };
  }
  const gen = parseGeneratedAt(generatedAt);
  if (gen === null) {
    // Never echo the raw value: it is untrusted and unbounded.
    problems.push('attestation freshness unprovable: generated_at missing or ' +
      'not a valid ISO 8601 timestamp; --max-age-days fails closed');
    return { freshness: freshness, problems: problems };
  }
  const ageMs = now - gen;
  freshness.age_days = Math.round((ageMs / 86400000) * 1000) / 1000;
  if (gen > now + FRESHNESS_SKEW_MS) {
    problems.push('attestation generated_at ' + generatedAt + ' is in the future ' +
      'beyond clock skew; --max-age-days fails closed');
  } else if (ageMs > options.maxAgeDays * 86400000) {
    problems.push('attestation is stale: generated_at ' + generatedAt + ' is ' +
      formatDays(ageMs / 86400000) + ' day(s) old, over --max-age-days ' +
      formatDays(options.maxAgeDays) + '; re-run the gate and commit a fresh attestation');
  } else {
    freshness.fresh = true;
  }
  return { freshness: freshness, problems: problems };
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
  const freshnessCheck = checkFreshness(attestation, options);
  if (freshnessCheck) problems.push.apply(problems, freshnessCheck.problems);
  const earlyResult = function () {
    const r = { ok: false, exitCode: 1, problems: problems, warnings: warnings };
    if (freshnessCheck) r.freshness = freshnessCheck.freshness;
    return r;
  };

  if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) {
    problems.push('attestation is not a JSON object');
    return earlyResult();
  }
  if (attestation.tool !== 'wantprompt-ci-gate') {
    problems.push('unexpected tool: ' + JSON.stringify(attestation.tool));
  }
  if (!Array.isArray(attestation.files)) {
    problems.push('attestation files is not an array');
    return earlyResult();
  }
  // An empty files list passes verification only for a changed-from run that
  // gated nothing: digest present and matching, changed_from an object with
  // gated === 0, skipped an array, ref a non-empty string, verdict pass.
  if (attestation.files.length === 0 && !changedFromEmptyOk(attestation)) {
    problems.push('attestation lists no files');
    return earlyResult();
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

  if (!freshnessCheck) {
    const gen = parseGeneratedAt(attestation.generated_at);
    if (gen === null) warnings.push('generated_at missing or unparseable');
    else if (gen > Date.now() + FRESHNESS_SKEW_MS) warnings.push('generated_at is in the future');
  }

  const cwdReal = fs.realpathSync(cwd);
  let allPass = true;
  // --explain (v1.12): findings recomputed from the files on disk NOW, only
  // for entries that passed every path check above (a crafted attestation
  // cannot make verify read outside the working directory for findings).
  const explainFiles = [];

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

    // Per-file effective thresholds (v1.7.0 config overrides) win over the
    // attested global; a malformed per-file block is a verification problem,
    // never silently replaced by the global.
    let fileMin = minScore, fileMax = maxInjection;
    if (claimed.thresholds !== undefined) {
      const ct = claimed.thresholds;
      if (ct && typeof ct === 'object' && !Array.isArray(ct) &&
          !configThresholdError(ct.min_score) && !configThresholdError(ct.max_injection)) {
        fileMin = ct.min_score;
        fileMax = ct.max_injection;
      } else {
        problems.push(label + ': thresholds missing or out of range');
        allPass = false;
      }
    }
    const now = processFile(resolved, { minScore: fileMin, maxInjection: fileMax });
    if (options.explain) {
      explainFiles.push({ path: claimed.path, verdict: now.verdict,
        findings: now.findings, lines: explainLines(now) });
    }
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
    if (Object.prototype.hasOwnProperty.call(claimed, 'structural') && now.structural !== claimed.structural) {
      problems.push(label + ': structural flag mismatch');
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
  const result = { ok: ok, exitCode: ok ? 0 : 1, problems: problems, warnings: warnings };
  if (freshnessCheck) result.freshness = freshnessCheck.freshness;
  if (options.explain) result.explain = { attested: false, files: explainFiles };
  return result;
}

// --- GitHub Actions annotations + job summary (v1.3) ---
// A red X with a log line is where prompt gates go to be ignored. In
// Actions, failures become file annotations on the PR diff, grandfathered
// legacy failures become warnings (never errors — the ratchet passed),
// and a markdown table lands in the job summary. Filenames and reasons
// are untrusted: workflow-command data escapes %/CR/LF, properties also
// escape : and , (a raw newline in a filename would otherwise forge a
// second workflow command); summary cells escape markdown structure.
// Secret values never appear: reasons carry counts only, as everywhere.
const MAX_ANNOTATIONS = 50;
const MAX_SUMMARY_ROWS = 200;

function escapeCommandData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
function escapeCommandProperty(s) {
  return escapeCommandData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

// Repo-relative path for the file= property, or null when the path is
// outside the working directory (GitHub cannot annotate it, and echoing
// an absolute runner path helps nobody). The path still appears, escaped,
// in the message text.
function annotationPath(p, cwd) {
  let rel = p;
  if (path.isAbsolute(p)) rel = path.relative(cwd || process.cwd(), p);
  rel = rel.split(path.sep).join('/');
  if (rel.startsWith('./')) rel = rel.slice(2);
  if (!rel || rel === '..' || rel.startsWith('../')) return null;
  return rel;
}

function annotationLine(level, file, message, cwd) {
  const rel = file ? annotationPath(file, cwd) : null;
  const props = (rel ? 'file=' + escapeCommandProperty(rel) + ',' : '') +
    'title=' + escapeCommandProperty('WantPrompt CI Gate');
  return '::' + level + ' ' + props + '::' + escapeCommandData(message);
}

function capAnnotations(lines) {
  if (lines.length <= MAX_ANNOTATIONS) return lines;
  const kept = lines.slice(0, MAX_ANNOTATIONS - 1);
  kept.push(annotationLine('warning', null,
    (lines.length - kept.length) + ' more WantPrompt annotation(s) truncated; see the job summary / attestation'));
  return kept;
}

// mode: 'gate' (absolute, or ratchet when attestation.ratchet present) or
// 'baseline' (recording a baseline: failures are grandfathered warnings).
function gateAnnotations(out, mode, cwd) {
  const lines = [];
  const ratchet = out.attestation.ratchet;
  if (mode === 'baseline') {
    out.results.forEach(function (r) {
      if (r.verdict !== 'pass') {
        lines.push(annotationLine('warning', r.path,
          'grandfathered in new baseline: ' + r.reasons.join('; ') +
          ' (lint=' + r.lint_score + ' injection=' + r.injection_score + ' secrets=' + r.secrets_found + ')' +
          topExplain(r), cwd));
      }
    });
    lines.push(annotationLine('notice', null,
      'baseline recorded: ' + out.results.length + ' file(s), ' +
      out.results.filter(function (r) { return r.verdict !== 'pass'; }).length +
      ' grandfathered failure(s); CI now fails only on regression', cwd));
    return capAnnotations(lines);
  }
  if (ratchet) {
    const known = out.results.map(function (r) { return r.path; });
    ratchet.regressions.forEach(function (reg) {
      const hit = known.filter(function (p) { return reg.startsWith(p + ': '); })[0];
      lines.push(annotationLine('error', hit || null, 'regression vs baseline: ' + reg, cwd));
    });
    ratchet.grandfathered.forEach(function (f) {
      lines.push(annotationLine('warning', f, 'grandfathered by baseline, still failing — fix and re-baseline to lock it in', cwd));
    });
    ratchet.improved.forEach(function (f) {
      lines.push(annotationLine('notice', f, 'now passing, was failing in baseline — re-baseline to lock the gain in', cwd));
    });
    ratchet.removed_files.forEach(function (f) {
      lines.push(annotationLine('warning', f, 'in baseline but not gated this run', cwd));
    });
    if (ratchet.verdict === 'pass' && !ratchet.regressions.length) {
      lines.push(annotationLine('notice', null,
        'ratchet pass: no regressions vs baseline (' + ratchet.grandfathered.length + ' grandfathered)', cwd));
    }
    return capAnnotations(lines);
  }
  out.results.forEach(function (r) {
    if (r.verdict !== 'pass') {
      lines.push(annotationLine('error', r.path,
        r.reasons.join('; ') + ' (lint=' + r.lint_score + ' injection=' + r.injection_score +
        ' secrets=' + r.secrets_found + ')' + topExplain(r), cwd));
    }
  });
  if (!lines.length) {
    if (out.attestation.changed_from && out.attestation.changed_from.gated === 0) {
      lines.push(annotationLine('notice', null,
        'no candidate prompt files changed vs ' + out.attestation.changed_from.ref, cwd));
    } else {
      lines.push(annotationLine('notice', null,
        'all ' + out.results.length + ' prompt file(s) passed the gate', cwd));
    }
  }
  return capAnnotations(lines);
}

function verifyAnnotations(result, attestation, cwd) {
  const lines = [];
  result.problems.forEach(function (p) {
    const m = p.match(/^files\[\d+\] \((.+)\): /);
    lines.push(annotationLine('error', m ? m[1] : null, 'attestation verification: ' + p, cwd));
  });
  result.warnings.forEach(function (w) {
    lines.push(annotationLine('warning', null, 'attestation verification: ' + w, cwd));
  });
  if (result.ok) {
    lines.push(annotationLine('notice', null,
      'attestation verified: ' + attestation.files.length + ' file(s) match, verdict ' + attestation.verdict, cwd));
  }
  return capAnnotations(lines);
}

// --- SARIF 2.1.0 for GitHub code scanning (v1.4) ---
// Pure builders: no I/O in here. gateSarif(out, mode, cwd) turns a gate/ratchet/
// baseline run into a SARIF log; verifySarif(result, attestation, cwd) turns a
// --verify result into one. The CLI writes the object to PATH after the normal
// report, so stdout stays pure and exit codes are unchanged by a successful
// write (a failed write exits 2, like --attest).
//
// Filenames are untrusted. URIs are built per path segment with
// encodeURIComponent so spaces, '#', '?', '%', newlines, backslashes and
// non-ASCII cannot break or forge a URI (on POSIX a backslash is a literal
// filename character and is encoded, not treated as a separator). A path
// outside the working directory gets no location at all (never a '../' or
// absolute URI). GitHub code scanning requires at least one location per
// result and rejects the whole upload otherwise, so unlocated results are
// OMITTED from the log and counted in run.properties.omittedUnlocatedResults
// (they still fail CI via exit code + annotations). Fingerprints are stable
// across score changes and runs: located results hash ruleId + '\n' + uri;
// unlocated results use a message-independent key (threshold-loosening
// regressions are keyed by the loosened dimension, verification problems by
// category), so score/threshold churn does not mint duplicate alerts.
const SARIF_RULE_DEFS = [
  {
    id: 'wantprompt/lint-below-threshold',
    severity: '3.0',
    name: 'Prompt lint below threshold',
    level: 'error',
    short: 'Prompt scores below the lint threshold',
    full: 'The prompt lints below the minimum score. The linter flags contradictions, vague wording, a missing role, output format, hard boundaries or example, or excessive all-caps.',
    help: 'Plain English: the model is likely to guess or drift because the instructions do not say enough. Replace vague words with measurable rules, add a role, an output format, one or two hard negatives, and a short input/output example.',
  },
  {
    id: 'wantprompt/injection-above-threshold',
    severity: '7.0',
    name: 'Prompt injection pattern above threshold',
    level: 'error',
    short: 'Prompt contains injection-like instructions',
    full: 'The prompt contains injection patterns such as instruction overrides, system-prompt extraction, role hijack, authority claims, delimiter spoofing, urgency pressure, tool coercion, invisible Unicode, or base64 blobs.',
    help: 'Plain English: text in the prompt may try to redirect the model or reveal its instructions. Remove or neutralise the request, and keep instructions from user data clearly scoped as data, not commands.',
  },
  {
    id: 'wantprompt/secret-detected',
    severity: '8.0',
    name: 'Secret pattern detected',
    level: 'error',
    short: 'Prompt contains a secret pattern',
    full: 'The prompt contains a credential-like value (API key, token, private key, card number, email, phone, IP address, or a long token). Only the count is reported; the value is never included in SARIF, annotations, or summaries.',
    help: 'Plain English: a secret may end up in logs, artifacts, or a shared prompt. Replace it with an environment variable or a runtime lookup, and rotate anything that was committed.',
  },
  {
    id: 'wantprompt/structural-error',
    severity: '5.0',
    name: 'Prompt file could not be read or scanned',
    level: 'error',
    short: 'Prompt file is missing, oversized, or unreadable',
    full: 'The file is missing, not a regular file, exceeds the size limit, is empty, is not valid UTF-8, changed while being read, or the scanner threw an error. Structural files are never grandfathered by a baseline.',
    help: 'Plain English: the gate could not trust this file, so it fails instead of guessing. Fix the path or file, keep it under the size limit, and save valid UTF-8 text.',
  },
  {
    id: 'wantprompt/regression',
    severity: '6.0',
    name: 'Prompt quality regressed vs baseline',
    level: 'error',
    short: 'Prompt regressed since the baseline',
    full: 'A file now scores worse than the recorded baseline (lint drop, injection rise, new secret patterns, a new failing file, or pass-to-fail), or the thresholds were loosened. Improved and removed files produce no result.',
    help: 'Plain English: something got worse than the locked-in baseline. Restore the previous score or re-baseline deliberately after reviewing the change.',
  },
  {
    id: 'wantprompt/grandfathered-failure',
    severity: '3.0',
    name: 'Known failure carried over from baseline',
    level: 'warning',
    short: 'Baseline-grandfathered failure still present',
    full: 'The file was already failing when the baseline was recorded and is not a regression, so the ratchet passes but the failure remains. It is reported as a warning until fixed and re-baselined.',
    help: 'Plain English: this is a known legacy failure, not a new regression. Fix it and run --update-baseline to lock the improvement in; it stays a warning until then.',
  },
  {
    id: 'wantprompt/attestation-mismatch',
    severity: '7.0',
    name: 'Committed attestation does not match files',
    level: 'error',
    short: 'Attestation verification found a mismatch',
    full: 'A committed attestation does not match the files on disk: digest, per-file hash, byte count, score, secret count, structural flag, verdict, path, or overall verdict is inconsistent. Warnings from pre-1.1 attestations use the same rule at warning level.',
    help: 'Plain English: the proof does not match the current prompt bytes. Re-run the gate to refresh the attestation, or investigate a tampered or drifted file before trusting the result.',
  },
];

const SARIF_RULE_IDS = SARIF_RULE_DEFS.map(function (r) { return r.id; });

function sarifRule(rule) {
  return {
    id: rule.id,
    name: rule.name,
    shortDescription: { text: rule.short },
    fullDescription: { text: rule.full },
    help: { text: rule.help },
    helpUri: 'https://wantprompt.com/proof.html',
    properties: { tags: ['security', 'prompt'], 'security-severity': rule.severity },
    defaultConfiguration: { level: rule.level },
  };
}

function clampCount(v, max) {
  return Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0;
}
function sarifCounts(r) {
  // Counts may come from a committed attestation (untrusted): clamp ranges
  // and pin verdict to the two gate constants, never echo arbitrary strings.
  return {
    lintScore: clampCount(r.lint_score, 100),
    injectionScore: clampCount(r.injection_score, 100),
    secretsFound: clampCount(r.secrets_found, 100000),
    verdict: r.verdict === 'pass' ? 'pass' : 'fail',
  };
}

const EMPTY_COUNTS = { lintScore: 0, injectionScore: 0, secretsFound: 0, verdict: 'fail' };

// Repo-relative percent-encoded URI, or null when the path is outside cwd.
// Per-segment encoding keeps '/', while '#', '?', '%', newlines, backslashes
// and non-ASCII become escapes; a backslash is a literal POSIX character.
function sarifUri(p, cwd) {
  if (typeof p !== 'string') return null;
  let rel = p;
  if (path.isAbsolute(p)) rel = path.relative(cwd || process.cwd(), p);
  rel = rel.split(path.sep).join('/');
  if (rel.startsWith('./')) rel = rel.slice(2);
  rel = path.posix.normalize(rel);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return null;
  return rel.split('/').map(function (seg) { return encodeURIComponent(seg); }).join('/');
}

// ruleId + '\n' + (uri for located results, stable unlocated key otherwise).
// Documented in the block above: unlocated identities carry no volatile
// numbers, so re-runs after score/threshold changes keep one alert per issue.
function sarifFingerprint(ruleId, p, cwd, unlocatedKey) {
  const uri = p ? sarifUri(p, cwd) : null;
  return sha256(Buffer.from(ruleId + '\n' + (uri || unlocatedKey || 'unlocated'), 'utf8'));
}

function makeSarifResult(ruleId, level, message, p, cwd, unlocatedKey, properties) {
  const uri = p ? sarifUri(p, cwd) : null;
  const result = {
    ruleId: ruleId,
    ruleIndex: SARIF_RULE_IDS.indexOf(ruleId),
    level: level,
    message: { text: message },
    partialFingerprints: { primaryLocationLineHash: sarifFingerprint(ruleId, p, cwd, unlocatedKey) },
    properties: properties ? Object.assign({}, properties) : Object.assign({}, EMPTY_COUNTS),
  };
  if (uri) {
    result.locations = [{
      physicalLocation: {
        artifactLocation: { uri: uri },
        region: { startLine: 1 },
      },
    }];
  }
  return result;
}

// Message for an unlocated (outside-cwd) result: it must still name the file.
function sarifTextFor(p, cwd, text) {
  return sarifUri(p, cwd) ? text : 'outside working directory: ' + p + ': ' + text;
}

function grandfatheredDetail(r, thresholds) {
  const dims = [];
  if (r.lint_score < thresholds.min_score) dims.push('lint=' + r.lint_score + ' (below ' + thresholds.min_score + ')');
  if (r.injection_score > thresholds.max_injection) dims.push('injection=' + r.injection_score + ' (above ' + thresholds.max_injection + ')');
  if (r.secrets_found > 0) dims.push('secrets=' + r.secrets_found);
  return dims.length ? dims.join(', ') : 'failing vs thresholds';
}

function findResult(results, p) {
  for (let i = 0; i < results.length; i++) if (results[i].path === p) return results[i];
  return null;
}

// Unlocated regression identities: threshold loosening names no file, so key
// on the loosened dimension only (no volatile old/new values).
function regressionUnlocatedKey(reg) {
  if (/^min-score loosened/.test(reg)) return 'regression:min-score-loosening';
  if (/^max-injection loosened/.test(reg)) return 'regression:max-injection-loosening';
  return 'regression:unlocated';
}

// Unlocated verification categories: key on the problem kind, never on a path
// or embedded values, so a re-run after unrelated edits stays stable.
function verifyUnlocatedKey(message) {
  if (/digest/.test(message)) return 'attestation:digest';
  if (/overall verdict/.test(message)) return 'attestation:verdict';
  if (/lists no files/.test(message)) return 'attestation:files';
  if (/unexpected tool/.test(message)) return 'attestation:tool';
  if (/not a JSON object/.test(message)) return 'attestation:shape';
  if (/escapes the working directory|absolute paths|missing on disk|symlink target/.test(message)) return 'attestation:path';
  return 'attestation:unlocated';
}

const VERIFY_FILE_RE = /^files\[\d+\] \((.+)\): /;

function dimensionResultsForFile(r, thresholds, cwd) {
  const results = [];
  const props = sarifCounts(r);
  const scored = Number.isFinite(r.lint_score) || Number.isFinite(r.injection_score) || Number.isFinite(r.secrets_found);
  if (!scored) {
    // Partial/synthetic result without scores: still emit deterministic
    // per-dimension results named by the reasons so counts and the 1000 cap
    // stay meaningful. Real processFile entries always carry scores, so this
    // branch only affects synthetic callers.
    const text = (r.reasons || []).join('; ');
    if (/injection/i.test(text)) {
      results.push(makeSarifResult('wantprompt/injection-above-threshold', 'error',
        sarifTextFor(r.path, cwd, text), r.path, cwd, r.path, props));
    }
    if (/secret/i.test(text)) {
      results.push(makeSarifResult('wantprompt/secret-detected', 'error',
        sarifTextFor(r.path, cwd, text), r.path, cwd, r.path, props));
    }
    if (/lint/i.test(text)) {
      results.push(makeSarifResult('wantprompt/lint-below-threshold', 'error',
        sarifTextFor(r.path, cwd, text), r.path, cwd, r.path, props));
    }
    if (!results.length) {
      results.push(makeSarifResult('wantprompt/lint-below-threshold', 'error',
        sarifTextFor(r.path, cwd, 'lint score not reported below threshold ' + thresholds.min_score + ' (' + text + ')'),
        r.path, cwd, r.path, props));
    }
    return results;
  }
  if (r.lint_score < thresholds.min_score) {
    results.push(makeSarifResult(
      'wantprompt/lint-below-threshold', 'error',
      sarifTextFor(r.path, cwd, 'lint score ' + r.lint_score + ' below threshold ' + thresholds.min_score + topExplain(r)),
      r.path, cwd, r.path, props));
  }
  if (r.injection_score > thresholds.max_injection) {
    results.push(makeSarifResult(
      'wantprompt/injection-above-threshold', 'error',
      sarifTextFor(r.path, cwd, 'injection score ' + r.injection_score + ' exceeds threshold ' + thresholds.max_injection + topExplain(r)),
      r.path, cwd, r.path, props));
  }
  if (r.secrets_found > 0) {
    results.push(makeSarifResult(
      'wantprompt/secret-detected', 'error',
      sarifTextFor(r.path, cwd, r.secrets_found + ' secret pattern(s) detected (values never reported)' + topExplain(r)),
      r.path, cwd, r.path, props));
  }
  return results;
}

function sarifRun(results) {
  return {
    tool: {
      driver: {
        name: 'WantPrompt CI Gate',
        informationUri: 'https://wantprompt.com',
        version: VERSION,
        rules: SARIF_RULE_DEFS.map(sarifRule),
      },
    },
    // No automationDetails.id: an in-file id overrides the upload-sarif
    // step's category input, which would block multi-category uploads
    // (e.g. gate + verify). The uploader names the category.
    columnKind: 'utf16CodeUnits',
    invocations: [{ executionSuccessful: true }],
    results: results,
  };
}

// Cap at 1000 results, keep first 1000 in input order, and report the count
// at run level instead of adding a synthetic warning result.
function finalizeSarif(results) {
  const located = results.filter(function (r) { return r.locations && r.locations.length; });
  const omitted = results.length - located.length;
  const total = located.length;
  const kept = total > 1000 ? located.slice(0, 1000) : located;
  const run = sarifRun(kept);
  const props = {};
  if (total > 1000) props.truncatedResults = total - 1000;
  if (omitted > 0) props.omittedUnlocatedResults = omitted;
  if (Object.keys(props).length) run.properties = props;
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [run],
  };
}

// mode: 'gate' (absolute), 'ratchet' when attestation.ratchet is present, or
// 'baseline' (recording a baseline: failures are grandfathered warnings).
function gateSarif(out, mode, cwd) {
  const cwdReal = cwd || process.cwd();
  const attestation = out.attestation || {};
  const thresholds = attestation.thresholds || { min_score: DEFAULT_MIN_SCORE, max_injection: DEFAULT_MAX_INJECTION };
  const results = out.results || [];
  const ratchet = attestation.ratchet;
  const effMode = ratchet ? 'ratchet'
    : (mode === 'baseline' || mode === 'update-baseline') ? 'baseline'
    : 'gate';
  const built = [];

  if (effMode === 'ratchet') {
    const known = results.map(function (r) { return r.path; });
    ratchet.regressions.forEach(function (reg) {
      const hit = known.filter(function (p) { return reg.startsWith(p + ': '); })[0] || null;
      const current = hit ? findResult(results, hit) : null;
      const message = hit
        ? sarifTextFor(hit, cwdReal, 'regression vs baseline: ' + reg)
        : 'regression vs baseline: ' + reg;
      built.push(makeSarifResult(
        'wantprompt/regression', 'error',
        message,
        hit, cwdReal,
        hit ? null : regressionUnlocatedKey(reg),
        current ? sarifCounts(current) : Object.assign({}, EMPTY_COUNTS)));
    });
    ratchet.grandfathered.forEach(function (f) {
      const r = findResult(results, f);
      built.push(makeSarifResult(
        'wantprompt/grandfathered-failure', 'warning',
        sarifTextFor(f, cwdReal, 'grandfathered by baseline, still failing — ' +
          (r ? grandfatheredDetail(r, r.thresholds || thresholds) : 'failing')),
        f, cwdReal, f, r ? sarifCounts(r) : Object.assign({}, EMPTY_COUNTS)));
    });
  } else if (effMode === 'baseline') {
    results.forEach(function (r) {
      if (r.structural) {
        built.push(makeSarifResult(
          'wantprompt/structural-error', 'error',
          sarifTextFor(r.path, cwdReal, r.reasons.join('; ')),
          r.path, cwdReal, r.path, sarifCounts(r)));
      } else if (r.verdict !== 'pass') {
        built.push(makeSarifResult(
          'wantprompt/grandfathered-failure', 'warning',
          sarifTextFor(r.path, cwdReal, 'grandfathered in new baseline: ' + grandfatheredDetail(r, r.thresholds || thresholds)),
          r.path, cwdReal, r.path, sarifCounts(r)));
      }
    });
  } else {
    results.forEach(function (r) {
      if (r.structural) {
        built.push(makeSarifResult(
          'wantprompt/structural-error', 'error',
          sarifTextFor(r.path, cwdReal, r.reasons.join('; ')),
          r.path, cwdReal, r.path, sarifCounts(r)));
      } else if (r.verdict !== 'pass') {
        built.push.apply(built, dimensionResultsForFile(r, r.thresholds || thresholds, cwdReal));
      }
    });
  }
  return finalizeSarif(built);
}

// verifySarif: each problem -> attestation-mismatch error located on the file
// named by the verifyAnnotations regex when that path is inside cwd; warnings
// -> the same rule at warning level (legacy attestations can verify ok while
// warning, e.g. a missing digest). A fully clean verification yields [].
function verifySarif(result, attestation, cwd) {
  const cwdReal = cwd || process.cwd();
  const files = attestation && Array.isArray(attestation.files) ? attestation.files : [];
  const built = [];
  const add = function (level, message, p, counts, unlocatedKey) {
    const uri = p ? sarifUri(p, cwdReal) : null;
    built.push(makeSarifResult(
      'wantprompt/attestation-mismatch', level, message, p || null, cwdReal,
      uri ? null : (unlocatedKey || verifyUnlocatedKey(message)),
      counts || Object.assign({}, EMPTY_COUNTS)));
  };

  (result.problems || []).forEach(function (p) {
    const m = p.match(VERIFY_FILE_RE);
    if (!m) {
      add('error', 'attestation verification: ' + p, null, null, verifyUnlocatedKey(p));
      return;
    }
    const idx = Number(/^files\[(\d+)\]/.exec(p)[1]);
    const claimed = files[idx] || null;
    add('error', 'attestation verification: ' + p, m[1], claimed ? sarifCounts(claimed) : Object.assign({}, EMPTY_COUNTS),
      verifyUnlocatedKey(m[1]));
  });
  (result.warnings || []).forEach(function (w) {
    add('warning', 'attestation verification: ' + w, null, null, verifyUnlocatedKey(w));
  });
  return finalizeSarif(built);
}

// --- JUnit XML for non-GitHub CI (v1.9) ---
// GitLab, Jenkins, Azure DevOps, CircleCI and Buildkite render JUnit XML
// natively; SARIF only helps on GitHub. --junit PATH mirrors --sarif: file
// output in every verdict mode, stdout (--json) stays pure, an unwritable
// path exits 2 after the normal report, and the output may not overwrite
// any input. One testcase per gated file: pass = clean, threshold failure =
// <failure> with reasons + explain findings, structural problem = <error>,
// grandfathered / unchanged-skipped = <skipped>. Ratchet regressions are
// failures on the file they name (threshold loosening names no file, so it
// lands on a synthetic "(baseline)" testcase). Verify mode: one testcase
// per attested file, problems fail the file they name (or "(attestation)"),
// warnings are skipped. No timestamp/hostname: the report is deterministic
// for identical inputs, so it diffs cleanly in artifacts. Secret safety is
// inherited: bodies carry reasons + explain lines only, never file content
// or secret values.
const JUNIT_MESSAGE_CAP = 500;
const JUNIT_BODY_CAP = 4000;

// XML 1.0 forbids most control characters outright (a hostile filename can
// carry them); replace anything unrepresentable with U+FFFD instead of
// emitting a report every parser rejects. Lone surrogates likewise.
function xmlClean(s) {
  return String(s == null ? '' : s).replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '�');
}

function xmlAttr(s) {
  return xmlClean(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // Attribute whitespace is normalized to spaces by parsers unless it is
    // a character reference; keep newline/tab filenames round-trippable.
    .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
}

function xmlText(s) {
  return xmlClean(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;');
}

function junitCap(s, cap) {
  const str = String(s == null ? '' : s);
  return str.length > cap ? str.slice(0, cap - 1) + '…' : str;
}

// cases: [{name, classname, status: pass|failure|error|skipped,
//          type, message, body}]
function junitXml(cases) {
  const counts = { tests: cases.length, failures: 0, errors: 0, skipped: 0 };
  cases.forEach(function (c) {
    if (c.status === 'failure') counts.failures++;
    else if (c.status === 'error') counts.errors++;
    else if (c.status === 'skipped') counts.skipped++;
  });
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuites tests="' + counts.tests + '" failures="' + counts.failures +
      '" errors="' + counts.errors + '" skipped="' + counts.skipped + '">',
    '  <testsuite name="wantprompt-ci-gate" tests="' + counts.tests +
      '" failures="' + counts.failures + '" errors="' + counts.errors +
      '" skipped="' + counts.skipped + '">'];
  cases.forEach(function (c) {
    const head = '    <testcase classname="' + xmlAttr(c.classname || 'wantprompt.prompt') +
      '" name="' + xmlAttr(c.name) + '"';
    if (c.status === 'pass') {
      lines.push(head + '/>');
    } else if (c.status === 'skipped') {
      lines.push(head + '>');
      lines.push('      <skipped message="' +
        xmlAttr(junitCap(c.message, JUNIT_MESSAGE_CAP)) + '"/>');
      lines.push('    </testcase>');
    } else {
      const tag = c.status === 'error' ? 'error' : 'failure';
      lines.push(head + '>');
      lines.push('      <' + tag + ' message="' +
        xmlAttr(junitCap(c.message, JUNIT_MESSAGE_CAP)) + '" type="' +
        xmlAttr(c.type || tag) + '">' +
        xmlText(junitCap(c.body || c.message, JUNIT_BODY_CAP)) +
        '</' + tag + '>');
      lines.push('    </testcase>');
    }
  });
  lines.push('  </testsuite>', '</testsuites>', '');
  return lines.join('\n');
}

function junitScores(r) {
  return 'lint=' + r.lint_score + ' injection=' + r.injection_score +
    ' secrets=' + r.secrets_found;
}

function junitFailureBody(r) {
  const lines = [junitScores(r) +
    ' (min_score=' + (r.thresholds ? r.thresholds.min_score : DEFAULT_MIN_SCORE) +
    ' max_injection=' + (r.thresholds ? r.thresholds.max_injection : DEFAULT_MAX_INJECTION) + ')'];
  (r.reasons || []).forEach(function (x) { lines.push(x); });
  explainLines(r).forEach(function (x) { lines.push('- ' + x); });
  return lines.join('\n');
}

// mode mirrors gateSarif: 'gate' | 'baseline' (recording), ratchet when
// attestation.ratchet is present.
function gateJunit(out, mode) {
  const attestation = out.attestation || {};
  const thresholds = attestation.thresholds ||
    { min_score: DEFAULT_MIN_SCORE, max_injection: DEFAULT_MAX_INJECTION };
  const results = out.results || [];
  const ratchet = attestation.ratchet;
  const cases = [];

  if (ratchet) {
    const grandfathered = new Set(ratchet.grandfathered || []);
    const regressionsByFile = new Map();
    const unlocated = [];
    (ratchet.regressions || []).forEach(function (reg) {
      const hit = results.map(function (r) { return r.path; })
        .filter(function (p) { return reg.startsWith(p + ': '); })[0] || null;
      if (hit) {
        if (!regressionsByFile.has(hit)) regressionsByFile.set(hit, []);
        regressionsByFile.get(hit).push(reg);
      } else unlocated.push(reg);
    });
    results.forEach(function (r) {
      const regs = regressionsByFile.get(r.path);
      if (regs && regs.length) {
        cases.push({ name: r.path, status: r.structural ? 'error' : 'failure',
          type: r.structural ? 'structural' : 'regression',
          message: regs.join('; '),
          body: regs.join('\n') + '\n' + junitFailureBody(r) });
      } else if (grandfathered.has(r.path)) {
        cases.push({ name: r.path, status: 'skipped',
          message: 'grandfathered by baseline, still failing — ' +
            grandfatheredDetail(r, r.thresholds || thresholds) });
      } else if (r.structural) {
        // Structural is always a regression above; keep a fail-closed
        // fallback so a synthetic ratchet can never render it as a pass.
        cases.push({ name: r.path, status: 'error', type: 'structural',
          message: (r.reasons || []).join('; '), body: junitFailureBody(r) });
      } else if (r.verdict !== 'pass') {
        cases.push({ name: r.path, status: 'failure', type: 'gate',
          message: junitScores(r) + ' — ' + (r.reasons || []).join('; '),
          body: junitFailureBody(r) });
      } else {
        cases.push({ name: r.path, status: 'pass' });
      }
    });
    unlocated.forEach(function (reg) {
      cases.push({ name: '(baseline)', classname: 'wantprompt.baseline',
        status: 'failure', type: 'regression',
        message: 'regression vs baseline: ' + reg, body: reg });
    });
    (ratchet.removed_files || []).forEach(function (f) {
      cases.push({ name: f, status: 'skipped',
        message: 'in baseline but not gated this run' });
    });
  } else if (mode === 'baseline') {
    results.forEach(function (r) {
      if (r.structural) {
        cases.push({ name: r.path, status: 'error', type: 'structural',
          message: (r.reasons || []).join('; '), body: junitFailureBody(r) });
      } else if (r.verdict !== 'pass') {
        cases.push({ name: r.path, status: 'skipped',
          message: 'grandfathered in new baseline: ' +
            grandfatheredDetail(r, r.thresholds || thresholds) });
      } else {
        cases.push({ name: r.path, status: 'pass' });
      }
    });
  } else {
    results.forEach(function (r) {
      if (r.structural) {
        cases.push({ name: r.path, status: 'error', type: 'structural',
          message: (r.reasons || []).join('; '), body: junitFailureBody(r) });
      } else if (r.verdict !== 'pass') {
        cases.push({ name: r.path, status: 'failure', type: 'gate',
          message: junitScores(r) + ' — ' + (r.reasons || []).join('; '),
          body: junitFailureBody(r) });
      } else {
        cases.push({ name: r.path, status: 'pass' });
      }
    });
  }

  // Changed-from skips are real coverage information for the report reader:
  // unchanged candidates render as skipped, never silently absent.
  const cf = attestation.changed_from;
  if (cf && Array.isArray(cf.skipped)) {
    cf.skipped.forEach(function (p) {
      cases.push({ name: p, status: 'skipped',
        message: 'unchanged vs ' + cf.ref + ', not gated' });
    });
  }
  return junitXml(cases);
}

function verifyJunit(result, attestation) {
  const files = attestation && Array.isArray(attestation.files)
    ? attestation.files : [];
  const problemsByFile = new Map();
  const unlocated = [];
  (result.problems || []).forEach(function (p) {
    const m = p.match(VERIFY_FILE_RE);
    if (m) {
      if (!problemsByFile.has(m[1])) problemsByFile.set(m[1], []);
      problemsByFile.get(m[1]).push(p);
    } else unlocated.push(p);
  });
  const cases = [];
  const seen = new Set();
  files.forEach(function (f) {
    const name = f && typeof f.path === 'string' ? f.path : '(unknown file)';
    seen.add(name);
    const probs = problemsByFile.get(name);
    if (probs && probs.length) {
      cases.push({ name: name, classname: 'wantprompt.attestation',
        status: 'failure', type: 'attestation-mismatch',
        message: probs.join('; '), body: probs.join('\n') });
    } else {
      cases.push({ name: name, classname: 'wantprompt.attestation',
        status: 'pass' });
    }
  });
  // A problem naming a file the attestation does not list still fails.
  problemsByFile.forEach(function (probs, name) {
    if (seen.has(name)) return;
    cases.push({ name: name, classname: 'wantprompt.attestation',
      status: 'failure', type: 'attestation-mismatch',
      message: probs.join('; '), body: probs.join('\n') });
  });
  unlocated.forEach(function (p) {
    cases.push({ name: '(attestation)', classname: 'wantprompt.attestation',
      status: 'failure', type: 'attestation-mismatch',
      message: p, body: p });
  });
  (result.warnings || []).forEach(function (w) {
    cases.push({ name: '(attestation)', classname: 'wantprompt.attestation',
      status: 'skipped', message: 'warning: ' + w });
  });
  return junitXml(cases);
}

// --- GitLab Code Quality report (v1.10) ---
// GitLab renders a CodeClimate-format JSON array in the merge-request
// widget (artifacts:reports:codequality) — the one surface SARIF and JUnit
// cannot reach there: SARIF is GitHub-only, JUnit lands in the test report,
// neither annotates the MR diff. --codequality PATH mirrors --sarif/--junit:
// file output in every verdict mode, stdout (--json) stays pure, overwrite
// of any input/output refused, unwritable path exits 2 after the report.
//
// The issues are derived from the SARIF results for the same run, so the
// three reports can never disagree about which (file, dimension) failed:
// per-dimension errors, structural, ratchet regressions, grandfathered
// warnings and verify mismatches map 1:1, and the SARIF 1000-result cap and
// unlocated omission (outside-cwd paths, threshold-loosening regressions,
// legacy verify warnings — GitLab requires a repo-relative path on every
// issue) are inherited; omitted findings still fail CI via exit code.
// Fingerprints reuse the SARIF partialFingerprints (sha256 of rule + uri),
// so score churn does not mint duplicate MR issues. location.path is the
// decoded repo-relative path (GitLab matches it against the diff; a
// percent-encoded path would never match), description carries the SARIF
// message incl. the top explain finding, and content.body carries the rule
// help. Secret safety is inherited: count only, never the value. An
// all-pass run writes [], which is what clears fixed issues from the MR.
const CODEQUALITY_SEVERITY = {
  'wantprompt/lint-below-threshold': 'major',
  'wantprompt/injection-above-threshold': 'critical',
  'wantprompt/secret-detected': 'blocker',
  'wantprompt/structural-error': 'major',
  'wantprompt/regression': 'major',
  'wantprompt/grandfathered-failure': 'minor',
  'wantprompt/attestation-mismatch': 'critical',
};
const CODEQUALITY_CATEGORY = {
  'wantprompt/lint-below-threshold': 'Style',
  'wantprompt/injection-above-threshold': 'Security',
  'wantprompt/secret-detected': 'Security',
  'wantprompt/structural-error': 'Bug Risk',
  'wantprompt/regression': 'Bug Risk',
  'wantprompt/grandfathered-failure': 'Style',
  'wantprompt/attestation-mismatch': 'Security',
};
const CODEQUALITY_DESCRIPTION_CAP = 1000;

function codeQualityPath(uri) {
  return uri.split('/').map(function (seg) {
    try { return decodeURIComponent(seg); } catch (_e) { return seg; }
  }).join('/');
}

function codeQualityFromSarif(sarif) {
  const run = sarif && Array.isArray(sarif.runs) ? sarif.runs[0] : null;
  const results = run && Array.isArray(run.results) ? run.results : [];
  const helpByRule = {};
  SARIF_RULE_DEFS.forEach(function (r) { helpByRule[r.id] = r.help; });
  const issues = [];
  results.forEach(function (r) {
    const loc = r.locations && r.locations[0] &&
      r.locations[0].physicalLocation;
    const uri = loc && loc.artifactLocation && loc.artifactLocation.uri;
    if (!uri) return; // GitLab rejects the whole report without a path
    const fingerprint = r.partialFingerprints &&
      /^[0-9a-f]{64}$/.test(r.partialFingerprints.primaryLocationLineHash || '')
      ? r.partialFingerprints.primaryLocationLineHash
      : sha256(Buffer.from(String(r.ruleId) + '\n' + uri, 'utf8'));
    const issue = {
      type: 'issue',
      check_name: r.ruleId,
      description: junitCap(r.message && r.message.text, CODEQUALITY_DESCRIPTION_CAP),
      categories: [CODEQUALITY_CATEGORY[r.ruleId] || 'Bug Risk'],
      // A warning-level result (grandfathered, legacy verify) is never
      // rendered above minor, whatever its rule's error severity is.
      severity: r.level === 'warning'
        ? 'minor'
        : (CODEQUALITY_SEVERITY[r.ruleId] || 'major'),
      fingerprint: fingerprint,
      location: {
        path: codeQualityPath(uri),
        lines: { begin: 1 },
      },
    };
    if (helpByRule[r.ruleId]) issue.content = { body: helpByRule[r.ruleId] };
    issues.push(issue);
  });
  return issues;
}

function gateCodeQuality(out, mode, cwd) {
  return codeQualityFromSarif(gateSarif(out, mode, cwd));
}

function verifyCodeQuality(result, attestation, cwd) {
  return codeQualityFromSarif(verifySarif(result, attestation, cwd));
}

// --- Checkstyle XML for Jenkins / Warnings NG (v1.11) ---
// Jenkins (Warnings Next Generation checkstyle parser), SonarQube's
// checkstyle plugin and several other CI dashboards consume Checkstyle XML
// and nothing else this gate emits: SARIF is GitHub-only, JUnit lands in
// the test report, Code Quality is GitLab's widget. --checkstyle PATH
// mirrors --sarif/--junit/--codequality: file output in every verdict
// mode, stdout (--json) stays pure, overwrite of any input/output refused,
// unwritable path exits 2 after the report.
//
// Issues are derived from the SARIF results for the same run, so every
// report agrees about which (file, dimension) failed; the SARIF
// 1000-result cap and unlocated omission (outside-cwd paths,
// threshold-loosening regressions, legacy verify warnings) are inherited —
// omitted findings still fail CI via the exit code. Checkstyle severity
// has no blocker/critical tier, so SARIF error -> "error" (secret and
// injection included), warning -> "warning", anything else -> "info";
// source carries the rule id so Jenkins can group/filter by rule. File
// names are the decoded repo-relative path (a percent-encoded name would
// never match the workspace file), grouped in first-seen order with
// errors in SARIF order. Messages are capped and XML-escaped (hostile
// filenames cannot break the report); secret findings carry the count
// only, never the value. An all-pass run writes an empty <checkstyle>
// element, which is what clears fixed warnings from the Jenkins trend.
const CHECKSTYLE_MESSAGE_CAP = 1000;

function checkstyleFromSarif(sarif) {
  const run = sarif && Array.isArray(sarif.runs) ? sarif.runs[0] : null;
  const results = run && Array.isArray(run.results) ? run.results : [];
  const byFile = new Map();
  results.forEach(function (r) {
    const loc = r.locations && r.locations[0] &&
      r.locations[0].physicalLocation;
    const uri = loc && loc.artifactLocation && loc.artifactLocation.uri;
    if (!uri) return; // unlocated: inherited SARIF omission, see above
    const name = codeQualityPath(uri);
    if (!byFile.has(name)) byFile.set(name, []);
    byFile.get(name).push({
      severity: r.level === 'error' ? 'error'
        : r.level === 'warning' ? 'warning' : 'info',
      message: junitCap(r.message && r.message.text, CHECKSTYLE_MESSAGE_CAP),
      source: String(r.ruleId || 'wantprompt/unknown'),
    });
  });
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<checkstyle version="8.0">'];
  byFile.forEach(function (errors, name) {
    lines.push('  <file name="' + xmlAttr(name) + '">');
    errors.forEach(function (e) {
      lines.push('    <error line="1" column="1" severity="' + e.severity +
        '" message="' + xmlAttr(e.message) +
        '" source="' + xmlAttr(e.source) + '"/>');
    });
    lines.push('  </file>');
  });
  lines.push('</checkstyle>', '');
  return lines.join('\n');
}

function gateCheckstyle(out, mode, cwd) {
  return checkstyleFromSarif(gateSarif(out, mode, cwd));
}

function verifyCheckstyle(result, attestation, cwd) {
  return checkstyleFromSarif(verifySarif(result, attestation, cwd));
}

function mdCell(s) {
  return String(s).replace(/\r\n|\r|\n/g, ' ')
    .replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/`/g, '\\`')
    .replace(/\[/g, '\\[').replace(/\]/g, '\\]')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function gateSummary(out, mode) {
  const ratchet = out.attestation.ratchet;
  const lines = ['## WantPrompt CI Gate', ''];
  if (mode === 'baseline') {
    lines.push('Baseline recorded: **' + out.results.length + ' file(s)**, ' +
      out.results.filter(function (r) { return r.verdict !== 'pass'; }).length +
      ' grandfathered failure(s). CI now fails only on regression.', '');
  } else if (ratchet) {
    lines.push('Ratchet verdict: **' + ratchet.verdict.toUpperCase() + '** vs baseline' +
      ' (absolute verdict: ' + out.attestation.verdict + ', ' +
      ratchet.grandfathered.length + ' grandfathered, ' +
      ratchet.regressions.length + ' regression(s)).', '');
    ratchet.regressions.forEach(function (r) { lines.push('- Regression: ' + mdCell(r)); });
    if (ratchet.regressions.length) lines.push('');
  } else {
    lines.push('Verdict: **' + out.attestation.verdict.toUpperCase() + '** — ' +
      out.results.filter(function (r) { return r.verdict === 'pass'; }).length + '/' +
      out.results.length + ' prompt file(s) passed (min lint ' +
      out.attestation.thresholds.min_score + ', max injection ' +
      out.attestation.thresholds.max_injection + ').', '');
    if (out.attestation.changed_from && out.attestation.changed_from.skipped.length) {
      lines.push('Skipped (unchanged vs ' + out.attestation.changed_from.ref + '): **' +
        out.attestation.changed_from.skipped.length + '** file(s): ' +
        mdCell(out.attestation.changed_from.skipped.join(', ')), '');
    }
  }
  if (out.attestation.config) {
    const cfg = out.attestation.config;
    lines.push('Policy config: `' + mdCell(cfg.path) + '` (sha256 `' +
      String(cfg.sha256 || '').slice(0, 12) + '…`' +
      (cfg.excluded && cfg.excluded.length
        ? ', ' + cfg.excluded.length + ' candidate(s) excluded: ' + mdCell(cfg.excluded.join(', '))
        : '') + ').', '');
  }
  lines.push('| File | Verdict | Lint | Injection | Secrets | Reasons |',
    '|---|---|---:|---:|---:|---|');
  out.results.slice(0, MAX_SUMMARY_ROWS).forEach(function (r) {
    const reasons = r.reasons.join('; ');
    lines.push('| ' + mdCell(r.path) + ' | ' + r.verdict + ' | ' + r.lint_score +
      ' | ' + r.injection_score + ' | ' + r.secrets_found + ' | ' +
      mdCell(reasons.length > 300 ? reasons.slice(0, 300) + '…' : reasons) + ' |');
  });
  if (out.results.length > MAX_SUMMARY_ROWS) {
    lines.push('', '_' + (out.results.length - MAX_SUMMARY_ROWS) +
      ' more file(s) omitted from this table; see the attestation._');
  }
  const explained = out.results.filter(function (r) {
    return r.verdict !== 'pass' && explainLines(r).length;
  }).slice(0, 50);
  if (explained.length) {
    lines.push('', '### Why files failed — top findings and fixes', '');
    explained.forEach(function (r) {
      lines.push('**' + mdCell(r.path) + '**');
      explainLines(r).forEach(function (l) { lines.push('- ' + mdCell(l)); });
      lines.push('');
    });
  }
  lines.push('', 'Attestation digest: `' + out.attestation.digest + '`', '');
  return lines.join('\n');
}

function verifySummary(result, attestation) {
  const lines = ['## WantPrompt CI Gate — attestation verification', '',
    result.ok
      ? '**PASS** — ' + attestation.files.length + ' file(s) match the attestation (verdict ' +
        mdCell(attestation.verdict) + ').'
      : '**FAIL** — ' + result.problems.length + ' problem(s).', ''];
  result.problems.forEach(function (p) { lines.push('- ' + mdCell(p)); });
  result.warnings.forEach(function (w) { lines.push('- Warning: ' + mdCell(w)); });
  lines.push('');
  return lines.join('\n');
}

// Summary/output writes must never flip a gate verdict: a runner that
// cannot take the summary still gets the true exit code, with a stderr
// note. Values written to GITHUB_OUTPUT are gate constants/counts only.
function appendEnvFile(env, key, content) {
  const target = env && env[key];
  if (!target) return false;
  try {
    fs.appendFileSync(target, content);
    return true;
  } catch (e) {
    console.error('warning: cannot write ' + key + ' (' + target + '): ' + e.message);
    return false;
  }
}

function emitGithub(lines, summary, outputs, args, env) {
  const annotationsOn = args.annotations != null
    ? args.annotations
    : !!(env && env.GITHUB_ACTIONS === 'true');
  if (annotationsOn && !args.json) {
    lines.forEach(function (l) { console.log(l); });
  }
  appendEnvFile(env, 'GITHUB_STEP_SUMMARY', summary);
  if (outputs) {
    appendEnvFile(env, 'GITHUB_OUTPUT',
      Object.keys(outputs).map(function (k) { return k + '=' + outputs[k]; }).join('\n') + '\n');
  }
}

// SARIF is file output: it never pollutes stdout (--json stays pure JSON).
// A write failure exits 2 after the normal report, like an unwritable --attest.
function writeSarifFile(args, sarif) {
  if (!args.sarifPath) return true;
  const target = path.resolve(args.sarifPath);
  const protectedPaths = (args.files || []).concat(
    [args.verifyPath, args.baselinePath, args.updateBaselinePath, args.attestPath,
     args.configPath, args.junitPath, args.codeQualityPath, args.checkstylePath].filter(Boolean));
  for (let i = 0; i < protectedPaths.length; i++) {
    if (path.resolve(protectedPaths[i]) === target) {
      console.error('error: --sarif path ' + args.sarifPath +
        ' would overwrite ' + protectedPaths[i] + '; refusing');
      return false;
    }
  }
  try {
    fs.writeFileSync(args.sarifPath, JSON.stringify(sarif, null, 2) + '\n');
    return true;
  } catch (e) {
    console.error('error: cannot write SARIF ' + args.sarifPath + ': ' + e.message);
    return false;
  }
}

// Same contract as writeSarifFile: file output, overwrite refusal against
// every input (and the SARIF output), write failure exits 2 after report.
function writeJunitFile(args, xml) {
  if (!args.junitPath) return true;
  const target = path.resolve(args.junitPath);
  const protectedPaths = (args.files || []).concat(
    [args.verifyPath, args.baselinePath, args.updateBaselinePath, args.attestPath,
     args.configPath, args.sarifPath, args.codeQualityPath, args.checkstylePath].filter(Boolean));
  for (let i = 0; i < protectedPaths.length; i++) {
    if (path.resolve(protectedPaths[i]) === target) {
      console.error('error: --junit path ' + args.junitPath +
        ' would overwrite ' + protectedPaths[i] + '; refusing');
      return false;
    }
  }
  try {
    fs.writeFileSync(args.junitPath, xml);
    return true;
  } catch (e) {
    console.error('error: cannot write JUnit ' + args.junitPath + ': ' + e.message);
    return false;
  }
}

// Same contract as writeSarifFile/writeJunitFile.
function writeCodeQualityFile(args, issues) {
  if (!args.codeQualityPath) return true;
  const target = path.resolve(args.codeQualityPath);
  const protectedPaths = (args.files || []).concat(
    [args.verifyPath, args.baselinePath, args.updateBaselinePath, args.attestPath,
     args.configPath, args.sarifPath, args.junitPath, args.checkstylePath].filter(Boolean));
  for (let i = 0; i < protectedPaths.length; i++) {
    if (path.resolve(protectedPaths[i]) === target) {
      console.error('error: --codequality path ' + args.codeQualityPath +
        ' would overwrite ' + protectedPaths[i] + '; refusing');
      return false;
    }
  }
  try {
    fs.writeFileSync(args.codeQualityPath, JSON.stringify(issues, null, 2) + '\n');
    return true;
  } catch (e) {
    console.error('error: cannot write Code Quality report ' +
      args.codeQualityPath + ': ' + e.message);
    return false;
  }
}

// Same contract as writeSarifFile/writeJunitFile/writeCodeQualityFile.
function writeCheckstyleFile(args, xml) {
  if (!args.checkstylePath) return true;
  const target = path.resolve(args.checkstylePath);
  const protectedPaths = (args.files || []).concat(
    [args.verifyPath, args.baselinePath, args.updateBaselinePath, args.attestPath,
     args.configPath, args.sarifPath, args.junitPath, args.codeQualityPath].filter(Boolean));
  for (let i = 0; i < protectedPaths.length; i++) {
    if (path.resolve(protectedPaths[i]) === target) {
      console.error('error: --checkstyle path ' + args.checkstylePath +
        ' would overwrite ' + protectedPaths[i] + '; refusing');
      return false;
    }
  }
  try {
    fs.writeFileSync(args.checkstylePath, xml);
    return true;
  } catch (e) {
    console.error('error: cannot write Checkstyle report ' +
      args.checkstylePath + ': ' + e.message);
    return false;
  }
}

function parseArgs(argv) {
  var files = [], minScore = DEFAULT_MIN_SCORE, maxInjection = DEFAULT_MAX_INJECTION;
  var cliMinScore = null, cliMaxInjection = null;
  var attestPath = null, verifyPath = null, baselinePath = null, updateBaselinePath = null, sarifPath = null, junitPath = null, codeQualityPath = null, checkstylePath = null, json = false, literal = false, annotations = null, changedFrom = null;
  var configPath = null, noConfig = false, explain = false, maxAgeDays = null;
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (literal) { files.push(a); continue; }
    if (a === '--') { literal = true; continue; }
    if (a.indexOf('--sarif=') === 0) {
      if (sarifPath !== null) return { error: '--sarif can only be used once' };
      sarifPath = a.slice('--sarif='.length);
      if (!sarifPath) return { error: '--sarif needs a path' };
      continue;
    }
    if (a.indexOf('--junit=') === 0) {
      if (junitPath !== null) return { error: '--junit can only be used once' };
      junitPath = a.slice('--junit='.length);
      if (!junitPath) return { error: '--junit needs a path' };
      continue;
    }
    if (a.indexOf('--codequality=') === 0) {
      if (codeQualityPath !== null) return { error: '--codequality can only be used once' };
      codeQualityPath = a.slice('--codequality='.length);
      if (!codeQualityPath) return { error: '--codequality needs a path' };
      continue;
    }
    if (a.indexOf('--checkstyle=') === 0) {
      if (checkstylePath !== null) return { error: '--checkstyle can only be used once' };
      checkstylePath = a.slice('--checkstyle='.length);
      if (!checkstylePath) return { error: '--checkstyle needs a path' };
      continue;
    }
    if (a.indexOf('--changed-from=') === 0) {
      if (changedFrom !== null) return { error: '--changed-from can only be used once' };
      changedFrom = a.slice('--changed-from='.length);
      continue;
    }
    if (a === '--changed-from') {
      if (i + 1 >= argv.length) return { error: '--changed-from needs a ref' };
      if (changedFrom !== null) return { error: '--changed-from can only be used once' };
      changedFrom = argv[++i];
      continue;
    }
    if (a.indexOf('--max-age-days=') === 0 || a === '--max-age-days') {
      if (maxAgeDays !== null) return { error: '--max-age-days can only be used once' };
      var mad = a === '--max-age-days' ? argv[++i] : a.slice('--max-age-days='.length);
      if (mad === undefined || mad === '') return { error: '--max-age-days needs a value' };
      if (!/^\d+(\.\d+)?$/.test(mad)) return { error: maxAgeDaysError(NaN) };
      maxAgeDays = Number(mad);
      var madErr = maxAgeDaysError(maxAgeDays);
      if (madErr) return { error: madErr };
      continue;
    }
    if (a.indexOf('--config=') === 0) {
      if (configPath !== null) return { error: '--config can only be used once' };
      configPath = a.slice('--config='.length);
      if (!configPath) return { error: '--config needs a path' };
      continue;
    }
    if (a === '--no-config') { noConfig = true; continue; }
    if (a === '--min-score' || a === '--max-injection' || a === '--attest' || a === '--verify' || a === '--baseline' || a === '--update-baseline' || a === '--sarif' || a === '--junit' || a === '--codequality' || a === '--checkstyle' || a === '--config') {
      if (i + 1 >= argv.length) return { error: a + ' needs a value' };
      var v = argv[++i];
      if (a === '--config') {
        if (configPath !== null) return { error: '--config can only be used once' };
        if (v === '') return { error: '--config needs a path' };
        configPath = v;
      }
      else if (a === '--attest') attestPath = v;
      else if (a === '--verify') verifyPath = v;
      else if (a === '--baseline') baselinePath = v;
      else if (a === '--update-baseline') updateBaselinePath = v;
      else if (a === '--sarif') {
        if (sarifPath !== null) return { error: '--sarif can only be used once' };
        if (v === '') return { error: '--sarif needs a path' };
        sarifPath = v;
      }
      else if (a === '--junit') {
        if (junitPath !== null) return { error: '--junit can only be used once' };
        if (v === '') return { error: '--junit needs a path' };
        junitPath = v;
      }
      else if (a === '--codequality') {
        if (codeQualityPath !== null) return { error: '--codequality can only be used once' };
        if (v === '') return { error: '--codequality needs a path' };
        codeQualityPath = v;
      }
      else if (a === '--checkstyle') {
        if (checkstylePath !== null) return { error: '--checkstyle can only be used once' };
        if (v === '') return { error: '--checkstyle needs a path' };
        checkstylePath = v;
      }
      else {
        if (!/^\d+$/.test(v)) return { error: a + ' must be an integer 0-100' };
        var n = parseInt(v, 10);
        if (n > 100) return { error: a + ' must be 0-100' };
        if (a === '--min-score') { minScore = n; cliMinScore = n; }
        else { maxInjection = n; cliMaxInjection = n; }
      }
    } else if (a === '--json') json = true;
    else if (a === '--explain') explain = true;
    else if (a === '--annotations' || a === '--no-annotations') {
      var want = a === '--annotations';
      if (annotations !== null && annotations !== want) {
        return { error: '--annotations and --no-annotations cannot be combined' };
      }
      annotations = want;
    }
    else if (a.charAt(0) === '-' && a.length > 1) return { error: 'unknown flag: ' + a };
    else files.push(a);
  }
  var refErr = changedFrom !== null ? changedFromRefError(changedFrom) : null;
  if (refErr) return { error: refErr };
  if (changedFrom && verifyPath) return { error: '--changed-from cannot be combined with --verify' };
  if (changedFrom && updateBaselinePath) return { error: '--changed-from cannot be combined with --update-baseline' };
  if (verifyPath && files.length) return { error: '--verify takes no prompt files' };
  if (verifyPath && attestPath) return { error: '--verify and --attest cannot be combined' };
  if (verifyPath && (baselinePath || updateBaselinePath)) return { error: '--verify cannot be combined with --baseline/--update-baseline' };
  if (baselinePath && updateBaselinePath) return { error: '--baseline and --update-baseline cannot be combined' };
  if (updateBaselinePath && attestPath) return { error: '--update-baseline writes the attestation itself; drop --attest' };
  if (configPath && noConfig) return { error: '--config and --no-config cannot be combined' };
  if (maxAgeDays !== null && !verifyPath) {
    return { error: '--max-age-days only applies with --verify (a fresh gate run is fresh by construction)' };
  }
  if (configPath && verifyPath) {
    return { error: '--config cannot be combined with --verify (the attestation records the effective thresholds)' };
  }
  return {
    files: files, minScore: minScore, maxInjection: maxInjection,
    cliMinScore: cliMinScore, cliMaxInjection: cliMaxInjection,
      attestPath: attestPath, verifyPath: verifyPath, baselinePath: baselinePath,
      updateBaselinePath: updateBaselinePath, sarifPath: sarifPath, junitPath: junitPath,
      codeQualityPath: codeQualityPath, checkstylePath: checkstylePath, json: json, annotations: annotations,
    changedFrom: changedFrom, configPath: configPath, noConfig: noConfig, explain: explain,
    maxAgeDays: maxAgeDays,
  };
}

// --- v1.6.0 glob candidate expansion ---
// A candidate argument containing `*`, `?` or `[` is a glob pattern unless a
// file with that exact literal name exists (back-compat for weird filenames).
// `*` = any run within one path segment (never `/`); `?` = one char within a
// segment; `**` as a WHOLE segment = zero or more directories; `[...]` is a
// character class with ranges and `[!...]`/`[^...]` negation; `**` inside a
// segment behaves as `*`. No brace expansion, no extglob, backslash is a
// literal character, and there is no escaping.
// Dot rule: `*`/`?`/`[...]` never match a leading dot of a segment unless the
// pattern segment itself starts with a dot; `**` never descends into
// dot-directories. An explicit literal dot segment works (`.github/**/*.md`).
// Only regular files match (symlinked files count); symlinked directories are
// never traversed (cycle safety). Zero matches = hard error naming the pattern.
// Caps: >5000 matched files total or >50000 directory entries scanned for one
// pattern = hard error exit 2 naming the pattern. Relative patterns resolve
// against cwd and matches are reported in the same relative form; absolute
// patterns are anchored at their static prefix.
const GLOB_MAX_FILES = 5000;
const GLOB_MAX_ENTRIES = 50000;

function globHasMagic(p) {
  return p.indexOf('*') !== -1 || p.indexOf('?') !== -1 || p.indexOf('[') !== -1;
}

function globEscapeChar(c) {
  return /[.+^${}()|\\]/.test(c) ? '\\' + c : c;
}

function globClassBody(body) {
  var out = '', i = 0, pending = null;
  while (i < body.length) {
    var c = body.charAt(i);
    if (c === '\\') {
      if (pending != null) { out += globEscapeChar(pending); pending = null; }
      pending = c; i++; continue;
    }
    if (c === '-' && pending != null && i + 1 < body.length) {
      var nxt = body.charAt(i + 1);
      if (nxt !== '[' && nxt !== ']') {
        out += globEscapeChar(pending) + '-' + globEscapeChar(nxt);
        pending = null; i += 2; continue;
      }
    }
    if (pending != null) { out += globEscapeChar(pending); pending = null; }
    pending = c; i++;
  }
  if (pending != null) out += globEscapeChar(pending);
  try { new RegExp('[' + out + ']'); } catch (_e) { return { error: 'invalid character class' }; }
  return { out: out };
}

function globCompileSegment(seg) {
  var out = '', i = 0, pending = null;
  while (i < seg.length) {
    var c = seg.charAt(i);
    if (c === '*') {
      if (pending != null) { out += globEscapeChar(pending); pending = null; }
      out += '[\\s\\S]*'; i++;
    } else if (c === '?') {
      if (pending != null) { out += globEscapeChar(pending); pending = null; }
      out += '[\\s\\S]'; i++;
    } else if (c === '[') {
      if (pending != null) { out += globEscapeChar(pending); pending = null; }
      var close = seg.indexOf(']', i + 1);
      if (close === -1) return { error: 'unterminated character class' };
      var body = seg.slice(i + 1, close);
      if (body === '') return { error: 'empty character class' };
      var negate = false;
      if (body.charAt(0) === '!' || body.charAt(0) === '^') { negate = true; body = body.slice(1); }
      if (body === '') return { error: 'empty character class' };
      var cls = globClassBody(body);
      if (cls.error) return cls;
      out += negate ? '[^' + cls.out + ']' : '[' + cls.out + ']';
      i = close + 1;
    } else {
      if (pending != null) { out += globEscapeChar(pending); pending = null; }
      pending = c; i++;
    }
  }
  if (pending != null) out += globEscapeChar(pending);
  try { return { re: new RegExp('^' + out + '$') }; } catch (_e) { return { error: 'invalid character class' }; }
}

function globSegmentMatches(re, name, segStartsWithDot) {
  if (!segStartsWithDot && name.charAt(0) === '.') return false;
  return re.test(name);
}

function globClassify(full) {
  var st;
  try { st = fs.lstatSync(full); } catch (e) { return null; }
  if (st.isSymbolicLink()) {
    try { st = fs.statSync(full); } catch (e) { return null; } // broken symlink
    if (st.isFile()) return 'file'; // symlinked file counts as a file
    return null; // symlinked dir/device: never traverse, never match
  }
  if (st.isFile()) return 'file';
  if (st.isDirectory()) return 'dir';
  return null;
}

// expandGlobs(files, cwd, opts) -> { files: [...] } or { error: "..." }
// opts.maxFiles / opts.maxEntries default to 5000 / 50000 and may be lowered
// by unit tests. Matches per pattern are sorted bytewise; overall order is
// argument order with each pattern replaced in place by its sorted matches;
// duplicates across patterns/literals dedupe keeping first occurrence.
function expandGlobs(files, cwd, opts) {
  opts = opts || {};
  var maxFiles = opts.maxFiles != null ? opts.maxFiles : GLOB_MAX_FILES;
  var maxEntries = opts.maxEntries != null ? opts.maxEntries : GLOB_MAX_ENTRIES;
  var result = [], seen = new Set();
  var state = {
    maxFiles: maxFiles, maxEntries: maxEntries,
    entriesScanned: 0, matchedTotal: 0, patternMatches: 0, baseDir: cwd, cwd: cwd,
    aborted: false, error: null, syntaxMsg: null, pattern: null, absolute: false, visited: null
  };

  function addMatch(abs) {
    if (state.aborted) return;
    state.patternMatches++;
    var out = abs;
    if (!state.absolute) {
      var rel = path.relative(state.cwd, abs);
      if (rel !== '..' && rel.slice(0, 3) !== '../') out = rel;
    }
    if (seen.has(out)) return;
    state.matchedTotal++;
    if (state.matchedTotal > state.maxFiles) { state.aborted = true; state.error = 'capFiles'; return; }
    seen.add(out); result.push(out);
  }

  function scanDir(dir) {
    var entries;
    try { entries = fs.readdirSync(dir); } catch (e) { return []; }
    state.entriesScanned += entries.length;
    if (state.entriesScanned > state.maxEntries) { state.aborted = true; state.error = 'capEntries'; return null; }
    return entries;
  }

  function matchAll(dir, relPrefix) {
    if (state.aborted) return;
    var entries = scanDir(dir);
    if (entries === null) return;
    for (var e = 0; e < entries.length; e++) {
      var name = entries[e];
      if (name.charAt(0) === '.') continue; // dot rule: ** matches no dotfiles/dot-dirs
      var full = path.join(dir, name);
      var kind = globClassify(full);
      if (kind === 'file') {
        addMatch(path.resolve(state.baseDir, path.join(relPrefix, name)));
      } else if (kind === 'dir') {
        matchAll(full, path.join(relPrefix, name));
        if (state.aborted) return;
      }
    }
  }

  function matchRest(dir, rest, index, relPrefix) {
    if (state.aborted) return;
    var vkey = dir + '\0' + index;
    if (state.visited.has(vkey)) return;
    state.visited.add(vkey);
    if (index === rest.length) { matchAll(dir, relPrefix); return; }
    var seg = rest[index];
    var last = (index === rest.length - 1);
    if (seg === '**') {
      matchRest(dir, rest, index + 1, relPrefix); // zero directories
      if (state.aborted) return;
      var entries = scanDir(dir);
      if (entries === null) return;
      for (var e = 0; e < entries.length; e++) {
        var name = entries[e];
        if (name.charAt(0) === '.') continue;
        var full = path.join(dir, name);
        if (globClassify(full) !== 'dir') continue;
        matchRest(full, rest, index, path.join(relPrefix, name));
        if (state.aborted) return;
      }
      return;
    }
    var compiled = globCompileSegment(seg);
    if (compiled.error) {
      state.aborted = true; state.error = 'syntax'; state.syntaxMsg = compiled.error; state.pattern = null;
      return;
    }
    var dotSeg = seg.charAt(0) === '.';
    var entries = scanDir(dir);
    if (entries === null) return;
    for (var e = 0; e < entries.length; e++) {
      var name = entries[e];
      if (!globSegmentMatches(compiled.re, name, dotSeg)) continue;
      var full = path.join(dir, name);
      var kind = globClassify(full);
      if (kind === 'file' && last) {
        addMatch(path.resolve(state.baseDir, path.join(relPrefix, name)));
      } else if (kind === 'dir' && !last) {
        matchRest(full, rest, index + 1, path.join(relPrefix, name));
        if (state.aborted) return;
      }
    }
  }

  function expandOne(pattern) {
    if (pattern.length > 1 && pattern.charAt(pattern.length - 1) === '/') {
      state.aborted = true; state.error = 'syntax';
      state.syntaxMsg = 'trailing slash: a glob pattern must name files, not a directory';
      state.pattern = pattern; return;
    }
    state.absolute = path.isAbsolute(pattern);
    state.visited = new Set();
    var raw = pattern.split('/');
    for (var s = 0; s < raw.length; s++) {
      if (raw[s] === '..') {
        state.aborted = true; state.error = 'dotdot'; state.pattern = pattern; return;
      }
    }
    var parts = [];
    for (var s = 0; s < raw.length; s++) { if (raw[s] !== '') parts.push(raw[s]); }
    var base = path.isAbsolute(pattern) ? path.parse(cwd).root : cwd;
    var i = 0;
    for (; i < parts.length; i++) {
      var seg = parts[i];
      if (seg === '**' || globHasMagic(seg)) break;
      base = path.join(base, seg);
    }
    state.baseDir = base;
    state.patternMatches = 0;
    matchRest(base, parts.slice(i), 0, '');
    if (state.aborted) return;
    if (state.patternMatches === 0) { state.aborted = true; state.error = 'zero'; state.pattern = pattern; return; }
  }

  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    if (globHasMagic(f)) {
      var literalExists = false;
      // no path.resolve here: it would collapse a/../ segments before the .. check
      try { literalExists = fs.existsSync(path.isAbsolute(f) ? f : cwd + '/' + f); } catch (_e) { literalExists = false; }
      if (literalExists) {
        if (seen.has(f)) continue;
        seen.add(f); result.push(f);
        continue;
      }
      var before = result.length;
      state.entriesScanned = 0;
      expandOne(f);
      if (state.aborted) {
        var msg;
        if (state.error === 'capFiles') msg = 'glob pattern ' + JSON.stringify(f) + ': more than ' + maxFiles + ' files matched across all patterns';
        else if (state.error === 'capEntries') msg = 'glob pattern ' + JSON.stringify(f) + ': scanned more than ' + maxEntries + ' directory entries';
        else if (state.error === 'zero') msg = 'glob pattern ' + JSON.stringify(f) + ' matched no files';
        else if (state.error === 'dotdot') msg = 'glob pattern ' + JSON.stringify(f) + ': a ".." path segment is not allowed';
        else msg = 'glob pattern ' + JSON.stringify(f) + ': ' + (state.syntaxMsg || 'invalid pattern');
        return { error: msg };
      }
      var slice = result.slice(before);
      slice.sort(function (a, b) {
        return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
      });
      result.length = before;
      for (var k = 0; k < slice.length; k++) result.push(slice[k]);
    } else {
      if (seen.has(f)) continue;
      seen.add(f); result.push(f);
    }
  }
  return { files: result };
}

const USAGE = 'usage: node gate.js [--config PATH|--no-config] [--min-score N] [--max-injection N] [--changed-from REF] [--attest PATH] [--baseline PATH] [--sarif PATH] [--junit PATH] [--codequality PATH] [--checkstyle PATH] [--json] [--explain] [--annotations|--no-annotations] [prompt-file|glob...]\n' +
  '       node gate.js --update-baseline <baseline.json> [--config PATH] [--min-score N] [--max-injection N] [--sarif PATH] [--junit PATH] [--codequality PATH] [--checkstyle PATH] [--json] [--explain] [prompt-file|glob...]\n' +
  '       node gate.js --verify <attestation.json> [--max-age-days N] [--sarif PATH] [--junit PATH] [--codequality PATH] [--checkstyle PATH] [--json] [--explain]\n' +
  'Policy config: ./wantprompt-gate.json is auto-discovered (disable with --no-config); it can set\n' +
  'files, min_score, max_injection, exclude patterns, and per-path overrides. Explicit CLI flags win\n' +
  'over overrides, overrides over config globals. Positional files win over config files.\n' +
  'A positional argument containing `*`, `?` or `[` is a glob pattern (`**` as a whole segment matches\n' +
  'zero or more directories) unless a file with that exact literal name exists. Zero matches exit 2\n' +
  'naming the pattern. Globs compose with --changed-from, --baseline, --update-baseline, --attest, --sarif.\n' +
  'annotations default on in GitHub Actions (GITHUB_ACTIONS=true); the job\n' +
  'summary is written whenever GITHUB_STEP_SUMMARY is set. --sarif writes a\n' +
  'SARIF 2.1.0 log for GitHub code scanning; --junit writes JUnit XML for\n' +
  'GitLab/Jenkins/Azure/CircleCI test reports; --codequality writes a GitLab Code Quality\n' +
  '(CodeClimate) JSON report for the merge-request widget; --checkstyle writes Checkstyle\n' +
  'XML for Jenkins Warnings NG / SonarQube (all file output, never stdout).\n' +
  '--max-age-days N (verify only) fails when the attestation generated_at is over N days old\n' +
  '(exactly N passes; missing/impossible/future timestamps fail closed), so a committed proof\n' +
  'cannot verify forever without anyone re-running the gate.\n' +
  '--explain prints findings for every file (passing files included); with --json it wraps the\n' +
  'output as {attestation, explain} (verify: explain inside the result) where explain carries the\n' +
  'structured findings + lines, marked attested:false — findings never enter the attestation/digest.';

function main(argv) {
  var args = parseArgs(argv);
  if (args.error) {
    console.error(USAGE);
    console.error('error: ' + args.error);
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
    const result = verifyAttestation(attestation,
      { explain: args.explain, maxAgeDays: args.maxAgeDays });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (args.explain && result.explain) {
        result.explain.files.forEach(function (f) {
          f.lines.forEach(function (l) { console.log('EXPLAIN ' + f.path + ' - ' + l); });
        });
      }
      result.warnings.forEach(function (w) { console.log('WARN ' + w); });
      result.problems.forEach(function (p) { console.log('FAIL ' + p); });
      console.log(result.ok
        ? 'PASS attestation verified: ' + attestation.files.length + ' file(s) match, verdict ' + attestation.verdict
        : 'FAIL attestation verification: ' + result.problems.length + ' problem(s)');
    }
    if (!writeSarifFile(args, verifySarif(result, attestation, process.cwd()))) return 2;
    if (!writeJunitFile(args, verifyJunit(result, attestation))) return 2;
    if (!writeCodeQualityFile(args, verifyCodeQuality(result, attestation, process.cwd()))) return 2;
    if (!writeCheckstyleFile(args, verifyCheckstyle(result, attestation, process.cwd()))) return 2;
    emitGithub(verifyAnnotations(result, attestation), verifySummary(result, attestation),
      { verdict: result.ok ? 'pass' : 'fail',
        files: Array.isArray(attestation.files) ? attestation.files.length : 0 },
      args, process.env);
    return result.exitCode;
  }

  // Policy config: explicit --config, else auto-discovered
  // ./wantprompt-gate.json (unless --no-config). A present-but-invalid
  // config fails closed (exit 2) even when positional files were given —
  // silently ignoring a broken policy would gate under the wrong rules.
  var config = null;
  var configPath = args.configPath;
  if (!configPath && !args.noConfig && fs.existsSync(CONFIG_NAME)) configPath = CONFIG_NAME;
  if (configPath) {
    var loadedConfig = loadConfigFile(configPath);
    if (loadedConfig.error) { console.error('error: ' + loadedConfig.error); return 2; }
    config = loadedConfig.config;
    args.configPath = configPath;
    // Never let an output path clobber the policy that produced the run.
    var configResolved = path.resolve(configPath);
    var clobber = [args.attestPath, args.updateBaselinePath, args.sarifPath, args.junitPath, args.codeQualityPath, args.checkstylePath].filter(function (p) {
      return p && path.resolve(p) === configResolved;
    })[0];
    if (clobber) {
      console.error('error: output path ' + clobber + ' would overwrite the policy config ' +
        configPath + '; refusing');
      return 2;
    }
    if (args.cliMinScore == null && config.min_score !== undefined) args.minScore = config.min_score;
    if (args.cliMaxInjection == null && config.max_injection !== undefined) {
      args.maxInjection = config.max_injection;
    }
    args.overrides = config.overrides || [];
    if (!args.files.length && Array.isArray(config.files)) args.files = config.files.slice();
    args.configAtt = { path: configPath, sha256: loadedConfig.sha256, excluded: [] };
  }
  if (!args.files.length) {
    console.error(USAGE);
    console.error('error: no prompt files given' +
      (config ? ' and config ' + configPath + ' lists no files' : ''));
    return 2;
  }

  var expanded = expandGlobs(args.files, process.cwd());
  if (expanded.error) { console.error('error: ' + expanded.error); return 2; }
  args.files = expanded.files;

  if (config && Array.isArray(config.exclude) && config.exclude.length) {
    var kept = [];
    args.files.forEach(function (f) {
      var excluded = config.exclude.some(function (pat) {
        return matchCandidate(pat, f, process.cwd());
      });
      if (excluded) args.configAtt.excluded.push(f);
      else kept.push(f);
    });
    if (!kept.length) {
      console.error('error: config ' + configPath + ' excludes every candidate file (' +
        args.configAtt.excluded.join(', ') + '); refusing to gate nothing');
      return 2;
    }
    args.files = kept;
  }

  if (args.baselinePath) {
    var loaded = loadBaselineFile(args.baselinePath);
    if (loaded.error) { console.error('error: ' + loaded.error); return 2; }
    args.baseline = loaded.baseline;
  }
  var out;
  if (args.changedFrom) {
    var cs = computeChangedSet(args.changedFrom);
    if (cs.error) {
      console.error('error: --changed-from ' + args.changedFrom + ': ' + cs.error);
      return 2;
    }
    var seen = new Set();
    var gated = [];
    var skipped = [];
    var candidates = 0;
    var outside = null;
    args.files.forEach(function (f) {
      if (outside || seen.has(f)) return;
      seen.add(f);
      candidates++;
      var rel = candidateRepoPath(f, cs.repoRoot);
      if (rel === null || rel === '') { outside = f; return; }
      // A directory candidate can never appear in the changed set (git lists
      // files), so it would always skip and hide every prompt under it.
      try {
        if (fs.statSync(path.resolve(process.cwd(), f)).isDirectory()) { outside = f; return; }
      } catch (_e) { /* missing candidate: gated/skipped decides, structural if gated */ }
      if (cs.set.has(rel)) gated.push(f); else skipped.push(f);
    });
    if (outside) {
      console.error('error: --changed-from ' + args.changedFrom +
        ': candidate is a directory or outside repository, cannot prove unchanged: ' + outside);
      return 2;
    }
    if (gated.length === 0) {
      var emptyAtt = {
        tool: 'wantprompt-ci-gate', version: VERSION,
        generated_at: new Date().toISOString(),
        thresholds: { min_score: args.minScore, max_injection: args.maxInjection },
        verdict: 'pass', files: [],
        changed_from: { ref: args.changedFrom, candidates: candidates, gated: 0, skipped: skipped },
      };
      // A baseline still binds a zero-gated run: loosened thresholds are a
      // regression even when no prompt changed.
      var emptyExit = 0;
      if (args.baseline) {
        emptyAtt.ratchet = compareBaseline([], args.baseline, args);
        if (emptyAtt.ratchet.verdict !== 'pass') emptyExit = 1;
      }
      if (args.configAtt) emptyAtt.config = args.configAtt;
      emptyAtt.digest = attestationDigest(emptyAtt);
      out = { attestation: emptyAtt, exitCode: emptyExit, results: [] };
    } else {
      args.changedFromAtt = { ref: args.changedFrom, candidates: candidates, gated: gated.length, skipped: skipped };
      out = runGate(gated, args);
    }
  } else {
    out = runGate(args.files, args);
  }
  if (args.updateBaselinePath) {
    var structural = out.results.filter(function (r) { return r.structural; });
    if (structural.length) {
      structural.forEach(function (r) { console.log('FAIL ' + r.path + ' — ' + r.reasons.join('; ')); });
      console.log('FAIL baseline not written: ' + structural.length + ' structural error(s) must be fixed first');
      if (!writeSarifFile(args, gateSarif(out, 'baseline', process.cwd()))) return 2;
      if (!writeJunitFile(args, gateJunit(out, 'baseline'))) return 2;
      if (!writeCodeQualityFile(args, gateCodeQuality(out, 'baseline', process.cwd()))) return 2;
      if (!writeCheckstyleFile(args, gateCheckstyle(out, 'baseline', process.cwd()))) return 2;
      emitGithub(gateAnnotations(out, 'gate'), gateSummary(out, 'gate'),
        { verdict: 'fail', files: out.results.length }, args, process.env);
      return 1;
    }
    try {
      fs.writeFileSync(args.updateBaselinePath, JSON.stringify(out.attestation, null, 2) + '\n');
    } catch (e) {
      console.error('error: cannot write baseline ' + args.updateBaselinePath + ': ' + e.message);
      return 2;
    }
    var failing = out.results.filter(function (r) { return r.verdict !== 'pass'; });
    if (args.json) console.log(JSON.stringify(args.explain
      ? { attestation: out.attestation, explain: explainReport(out.results) }
      : out.attestation, null, 2));
    else {
      out.results.forEach(function (r) {
        console.log((r.verdict === 'pass' ? 'PASS' : 'FAIL') + ' ' + r.path +
          ' lint=' + r.lint_score + ' injection=' + r.injection_score + ' secrets=' + r.secrets_found +
          (r.reasons.length ? ' — ' + r.reasons.join('; ') : ''));
        if (r.verdict !== 'pass' || args.explain) explainLines(r).forEach(function (l) { console.log('  - ' + l); });
      });
      console.log('BASELINE written to ' + args.updateBaselinePath + ': ' + out.results.length +
        ' file(s), ' + failing.length + ' grandfathered failure(s). Commit it; CI then fails only on regression.');
    }
    if (!writeSarifFile(args, gateSarif(out, 'baseline', process.cwd()))) return 2;
      if (!writeJunitFile(args, gateJunit(out, 'baseline'))) return 2;
    if (!writeCodeQualityFile(args, gateCodeQuality(out, 'baseline', process.cwd()))) return 2;
      if (!writeCheckstyleFile(args, gateCheckstyle(out, 'baseline', process.cwd()))) return 2;
    emitGithub(gateAnnotations(out, 'baseline'), gateSummary(out, 'baseline'),
      { verdict: out.attestation.verdict, files: out.results.length,
        grandfathered: failing.length }, args, process.env);
    return 0;
  }
  if (args.attestPath) {
    try {
      fs.writeFileSync(args.attestPath, JSON.stringify(out.attestation, null, 2) + '\n');
    } catch (e) {
      console.error('error: cannot write attestation ' + args.attestPath + ': ' + e.message);
      return 2;
    }
  }
  if (args.json) console.log(JSON.stringify(args.explain
    ? { attestation: out.attestation, explain: explainReport(out.results) }
    : out.attestation, null, 2));
  else {
    if (args.changedFrom) {
      var cf = out.attestation.changed_from;
      if (out.results.length === 0) {
        console.log((out.exitCode === 0 ? 'PASS' : 'FAIL') +
          ' no candidate prompt files changed vs ' + args.changedFrom +
          ' (' + cf.candidates + ' skipped)');
      } else {
        cf.skipped.forEach(function (p) {
          console.log('SKIP unchanged vs ' + args.changedFrom + ': ' + p);
        });
      }
    }
    out.results.forEach(function (r) {
      console.log((r.verdict === 'pass' ? 'PASS' : 'FAIL') + ' ' + r.path +
        ' lint=' + r.lint_score + ' injection=' + r.injection_score + ' secrets=' + r.secrets_found +
        (r.reasons.length ? ' — ' + r.reasons.join('; ') : ''));
      if (r.verdict !== 'pass' || args.explain) explainLines(r).forEach(function (l) { console.log('  - ' + l); });
    });
    if (out.attestation.ratchet) {
      var ratchet = out.attestation.ratchet;
      ratchet.grandfathered.forEach(function (f) { console.log('WARN grandfathered (in baseline, still failing): ' + f); });
      ratchet.improved.forEach(function (f) { console.log('IMPROVED now passing, was failing in baseline: ' + f); });
      ratchet.removed_files.forEach(function (f) { console.log('WARN in baseline but not gated this run: ' + f); });
      ratchet.regressions.forEach(function (r) { console.log('REGRESSION ' + r); });
      console.log(ratchet.verdict === 'pass'
        ? 'RATCHET PASS no regressions vs baseline (' + ratchet.grandfathered.length + ' grandfathered)'
        : 'RATCHET FAIL ' + ratchet.regressions.length + ' regression(s) vs baseline');
    }
  }
  var outputs = { verdict: out.attestation.verdict, files: out.results.length,
    passed: out.results.filter(function (r) { return r.verdict === 'pass'; }).length };
  if (out.attestation.ratchet) {
    outputs.ratchet_verdict = out.attestation.ratchet.verdict;
    outputs.regressions = out.attestation.ratchet.regressions.length;
    outputs.grandfathered = out.attestation.ratchet.grandfathered.length;
  }
  if (!writeSarifFile(args, gateSarif(out, 'gate', process.cwd()))) return 2;
  if (!writeJunitFile(args, gateJunit(out, 'gate'))) return 2;
  if (!writeCodeQualityFile(args, gateCodeQuality(out, 'gate', process.cwd()))) return 2;
  if (!writeCheckstyleFile(args, gateCheckstyle(out, 'gate', process.cwd()))) return 2;
  emitGithub(gateAnnotations(out, 'gate'), gateSummary(out, 'gate'), outputs, args, process.env);
  return out.exitCode;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = {
  runGate: runGate,
  verifyAttestation: verifyAttestation,
  parseGeneratedAt: parseGeneratedAt,
  checkFreshness: checkFreshness,
  maxAgeDaysError: maxAgeDaysError,
  validateBaseline: validateBaseline,
  loadBaselineFile: loadBaselineFile,
  compareBaseline: compareBaseline,
  attestationDigest: attestationDigest,
  parseArgs: parseArgs,
  expandGlobs: expandGlobs,
  main: main,
  VERSION: VERSION,
  escapeCommandData: escapeCommandData,
  escapeCommandProperty: escapeCommandProperty,
  annotationPath: annotationPath,
  gateAnnotations: gateAnnotations,
  verifyAnnotations: verifyAnnotations,
  gateSarif: gateSarif,
  verifySarif: verifySarif,
  gateJunit: gateJunit,
  verifyJunit: verifyJunit,
  gateCodeQuality: gateCodeQuality,
  verifyCodeQuality: verifyCodeQuality,
  codeQualityFromSarif: codeQualityFromSarif,
  gateCheckstyle: gateCheckstyle,
  verifyCheckstyle: verifyCheckstyle,
  checkstyleFromSarif: checkstyleFromSarif,
  junitXml: junitXml,
  xmlAttr: xmlAttr,
  xmlText: xmlText,
  sarifUri: sarifUri,
  gateSummary: gateSummary,
  verifySummary: verifySummary,
  mdCell: mdCell,
  validateConfig: validateConfig,
  loadConfigFile: loadConfigFile,
  matchPathPattern: matchPathPattern,
  effectiveThresholds: effectiveThresholds,
  buildFindings: buildFindings,
  explainLines: explainLines,
  explainReport: explainReport,
  topExplain: topExplain,
};
