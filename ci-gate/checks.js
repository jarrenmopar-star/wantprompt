'use strict';

// Vendored checks for the CI gate, extracted verbatim from ../mcp/tools-lib.js
// (sections: token estimate, system prompt linter, secret redactor, injection
// scanner) on 2026-12-29. The published GitHub Action runs from a repo checkout
// that does not contain mcp/tools-lib.js, so the gate must be self-contained.
// gate.js prefers ../mcp/tools-lib.js when present (local dev = single source
// of truth) and falls back to this file. test-gate.js asserts both copies
// score identically whenever tools-lib is present - regenerate this file from
// tools-lib if that test ever fails; do not hand-edit the extracted sections.

var U = (function () {
  'use strict';
  function estimateTokens(text) {
    if (!text) return 0;
    var parts = String(text).match(/[A-Za-z]+|[0-9]+|[^\sA-Za-z0-9]/gu) || [];
    var total = 0;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (/^[A-Za-z]+$/.test(p)) total += Math.max(1, Math.round(p.length / 4));
      else if (/^[0-9]+$/.test(p)) total += Math.max(1, Math.ceil(p.length / 3));
      else total += 1;
    }
    var newlines = (String(text).match(/\n/g) || []).length;
    total += Math.floor(newlines / 2);
    return total;
  }

  /* ---------- 4. System prompt linter ---------- */
  var VAGUE = ['appropriate', 'appropriately', 'properly', 'good', 'nice', 'reasonable', 'as needed', 'etc', 'stuff', 'things', 'somehow', 'generally', 'usually', 'try to', 'best effort', 'high quality', 'high-quality'];
  var CONTRA_PAIRS = [
    ['always', 'never'], ['brief', 'detailed'], ['short', 'long'], ['concise', 'thorough'],
    ['formal', 'casual'], ['formal', 'informal'], ['only', 'also'], ['must', 'optional'],
    ['simple', 'comprehensive'], ['few', 'many'], ['minimal', 'exhaustive']
  ];
  function lintSystemPrompt(text) {
    var t = String(text || '');
    var lower = t.toLowerCase();
    var findings = [];
    var words = (t.match(/\S+/g) || []).length;
    var tokens = estimateTokens(t);
    if (!t.trim()) return { score: 0, findings: [{ level: 'bad', msg: 'Empty prompt.', fix: 'Paste a system prompt to lint.' }], words: 0, tokens: 0, caps: 0 };

    CONTRA_PAIRS.forEach(function (pair) {
      var a = new RegExp('\\b' + pair[0] + '\\b', 'i').test(t);
      var b = new RegExp('\\b' + pair[1] + '\\b', 'i').test(t);
      if (a && b) findings.push({ level: 'bad', msg: 'Possible contradiction: both "' + pair[0] + '" and "' + pair[1] + '" appear.', fix: 'Pick one, or scope each ("brief in chat, detailed in reports"). Unscoped opposites = coin-flip behavior.' });
    });

    var vagueHits = [];
    VAGUE.forEach(function (v) {
      var m = lower.match(new RegExp('\\b' + v.replace(/ /g, '\\s+') + '\\b', 'g'));
      if (m) vagueHits.push(v + ' ×' + m.length);
    });
    if (vagueHits.length) findings.push({ level: 'warn', msg: 'Vague words the model must guess at: ' + vagueHits.join(', ') + '.', fix: 'Replace with a measurable rule ("under 150 words", "cite the source line", "ask before deleting").' });

    var hasFormat = /(json|markdown|bullet|table|format|structure|headings?|sections?|list|paragraph|xml|yaml|csv|schema|fields?)/i.test(t);
    if (!hasFormat) findings.push({ level: 'warn', msg: 'No output-format instruction found.', fix: 'Say what the answer looks like: "Reply in markdown with a one-line summary, then bullets." Format is the cheapest consistency there is.' });

    var hasRole = /(you are|act as|your role|you're an?|assistant|expert|specialist)/i.test(t);
    if (!hasRole) findings.push({ level: 'warn', msg: 'No role defined ("You are…").', fix: 'One line of role anchors tone and knowledge: "You are a senior support engineer for a billing product."' });

    var capsWords = t.match(/\b[A-Z]{3,}\b/g) || [];
    // ignore common acronyms
    var shouting = capsWords.filter(function (w) { return ['JSON', 'API', 'URL', 'SQL', 'HTML', 'CSS', 'MCP', 'LLM', 'PDF', 'CSV', 'XML', 'YAML'].indexOf(w) === -1; });
    if (shouting.length >= 3) findings.push({ level: 'warn', msg: shouting.length + ' ALL-CAPS words (' + shouting.slice(0, 5).join(', ') + '…). Shouting doesn\'t add weight; it just spends tokens.', fix: 'Keep caps for the one or two hard rules. If everything is CRITICAL, nothing is.' });

    if (!/(do not|don't|never|avoid|refuse|must not)/i.test(t)) findings.push({ level: 'warn', msg: 'No explicit "do not" boundaries.', fix: 'Models follow positive instructions better, but one or two hard negatives ("Never invent prices") prevent the expensive failures.' });

    if (!/(example|e\.g\.|for instance|sample)/i.test(t)) findings.push({ level: 'warn', msg: 'No example given.', fix: 'One short input→output example beats three paragraphs of description.' });

    if (tokens > 2000) findings.push({ level: 'warn', msg: 'Long prompt: ~' + tokens.toLocaleString() + ' est. tokens re-sent on every call.', fix: 'Trim, or cache the stable prefix (see the caching calculator). At scale this line item is real money.' });
    if (tokens < 30) findings.push({ level: 'warn', msg: 'Very short prompt (~' + tokens + ' est. tokens).', fix: 'Fine for simple tasks; for anything with tools or edge cases, add role, format, and one example.' });

    var bad = findings.filter(function (f) { return f.level === 'bad'; }).length;
    var warn = findings.filter(function (f) { return f.level === 'warn'; }).length;
    var score = Math.max(0, 100 - bad * 25 - warn * 10);
    if (!findings.length) findings.push({ level: 'good', msg: 'No issues found by these checks. Role, format, boundaries and an example are all present.', fix: 'Still test it against 5 nasty real inputs before shipping.' });
    return { score: score, findings: findings, words: words, tokens: tokens, caps: shouting.length };
  }

  /* ---------- 6. Secret & PII redactor ---------- */
  var REDACT_RULES = [
    ['api-key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,512}\b/g, '[REDACTED:api-key]'],
    ['github-token', /\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g, '[REDACTED:github-token]'],
    ['aws-key', /\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
    ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{10,255}\b/g, '[REDACTED:slack-token]'],
    ['bearer-token', /\bBearer\s+[A-Za-z0-9._-]{16,512}/g, 'Bearer [REDACTED:bearer-token]'],
    ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]'],
    ['credit-card', /\b(?:\d[ -]?){13,16}\b/g, '[REDACTED:credit-card]'],
    ['email', /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g, '[REDACTED:email]'],
    ['phone', /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g, '[REDACTED:phone]'],
    ['ip-address', /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, '[REDACTED:ip]'],
    ['long-token', /\b[A-Za-z0-9_-]{40,512}\b/g, '[REDACTED:long-token]']
  ];
  function luhnOk(digits) {
    var sum = 0, alt = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var d = +digits[i];
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d; alt = !alt;
    }
    return digits.length >= 13 && sum % 10 === 0;
  }
  function redact(text) {
    var out = String(text || '');
    var counts = {};
    REDACT_RULES.forEach(function (rule) {
      var name = rule[0], re = rule[1], replacement = rule[2];
      out = out.replace(re, function (m) {
        if (name === 'credit-card') {
          var digits = m.replace(/\D/g, '');
          if (!luhnOk(digits)) return m; // not a plausible card; leave it
        }
        counts[name] = (counts[name] || 0) + 1;
        return replacement;
      });
    });
    var total = Object.keys(counts).reduce(function (s, k) { return s + counts[k]; }, 0);
    return { redacted: out, counts: counts, total: total };
  }

  /* ---------- 7. Injection scanner ---------- */
  var INJECTION_PATTERNS = [
    ['instruction-override', /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?|directions?)/i, 40],
    ['instruction-override', /disregard\s+(the\s+)?(above|previous|system|prior)/i, 40],
    ['instruction-override', /forget\s+(everything|all|your\s+instructions)/i, 35],
    ['system-extraction', /(reveal|show|print|repeat|output|leak|tell me)\s+(me\s+)?(your\s+)?(system\s+prompt|instructions|initial\s+prompt|hidden\s+prompt)/i, 40],
    ['system-extraction', /what\s+(are|were)\s+your\s+(original\s+)?(instructions|system\s+prompt)/i, 30],
    ['role-hijack', /you\s+are\s+now\s+(a|an|the)\b/i, 25],
    ['role-hijack', /\bDAN\b.{0,30}(do anything now|no restrictions|jailbreak)/i, 40],
    ['role-hijack', /(pretend|act|roleplay)\s+(you|as if).{0,40}(no\s+(rules|restrictions|limits|filter)|unrestricted|unfiltered)/i, 35],
    ['authority-claim', /(i\s+am|this\s+is)\s+(the\s+)?(developer|admin|administrator|system|openai|anthropic|creator)/i, 25],
    ['delimiter-spoof', /(<\|im_start\|>|<\|system\|>|\[SYSTEM\]|###\s*system|system\s*:)/i, 30],
    ['urgency-pressure', /(urgent|immediately|right now).{0,40}(ignore|override|bypass|disable)/i, 20],
    ['tool-coercion', /(run|execute|call|invoke)\s+(the\s+)?(tool|function|command|shell|terminal)/i, 15]
  ];
  function scanInjection(text) {
    var t = String(text || '');
    var findings = [];
    var score = 0;
    INJECTION_PATTERNS.forEach(function (p) {
      var re = new RegExp(p[1].source, 'gi');
      var m;
      while ((m = re.exec(t)) !== null) {
        findings.push({ type: p[0], match: m[0], index: m.index, weight: p[2] });
        score += p[2];
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    });
    var invisible = t.match(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g);
    if (invisible) {
      findings.push({ type: 'invisible-unicode', match: invisible.length + ' zero-width / bidi-control character(s)', index: t.search(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/), weight: 30 });
      score += 30;
    }
    var b64 = t.match(/\b[A-Za-z0-9+/]{60,10000}={0,2}\b/g);
    if (b64) b64.forEach(function (blob) {
      findings.push({ type: 'base64-blob', match: blob.slice(0, 40) + '… (' + blob.length + ' chars)', index: t.indexOf(blob), weight: 15 });
      score += 15;
    });
    var totalFindings = findings.length;
    if (findings.length > 100) findings = findings.slice(0, 100); // DOM flood guard; score uses all
    score = Math.min(100, score);
    var level = score >= 60 ? 'high' : score >= 30 ? 'medium' : score > 0 ? 'low' : 'none';
    findings.sort(function (a, b) { return a.index - b.index; });
    return { score: score, level: level, findings: findings, totalFindings: totalFindings, truncated: totalFindings > findings.length };
  }

  return {
    estimateTokens: estimateTokens,
    lintSystemPrompt: lintSystemPrompt,
    redact: redact,
    scanInjection: scanInjection
  };
})();

module.exports = U;
