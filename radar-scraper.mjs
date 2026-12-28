#!/usr/bin/env node
// Collect only model retirement dates stated together in provider documentation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCES = [
  ['OpenAI', 'https://platform.openai.com/docs/deprecations'],
  ['Anthropic', 'https://docs.anthropic.com/en/docs/about-claude/model-deprecations'],
  ['Google', 'https://ai.google.dev/gemini-api/docs/deprecations'],
  ['Meta', 'https://www.llama.com/docs/deprecations/'],
  ['Mistral', 'https://docs.mistral.ai/deployment/laplateforme/deprecation/'],
  ['xAI', 'https://docs.x.ai/docs/deprecations'],
  ['Cohere', 'https://docs.cohere.com/docs/deprecations'],
];

const DATE = /\b(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2})\b/i;
const MODEL = /\b(?:gpt-[\w.-]+|chatgpt-[\w.-]+|claude-[\w.-]+|gemini-[\w.-]+|llama-[\w.-]+|mistral-[\w.-]+|codestral-[\w.-]+|pixtral-[\w.-]+|grok-[\w.-]+|command(?:-r)?[\w.-]*)\b/gi;

function decode(s) {
  return s.replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function blocks(html) {
  return decode(html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(?:tr|p|li|h[1-6]|section|article|div|dd|dt)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' '))
    .split(/\n+/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function extract(html, source, fetched) {
  const out = [];
  for (const line of blocks(html)) {
    const date = line.match(DATE)?.[0];
    if (!date) continue;
    const model = line.match(MODEL)?.[0];
    if (!model) continue;
    // Keep only lines that explicitly describe an end of life or retirement event.
    if (!/\b(?:deprecat(?:ed|ion)|retir(?:ed|ement)|end[ -]of[ -]life|shutdown|sunset)\b/i.test(line)) continue;
    out.push({ model, eol: date, source, fetched });
  }
  return out;
}

async function main() {
  const target = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'radar.json');
  const entries = [];
  await Promise.all(SOURCES.map(async ([provider, url]) => {
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'WantPrompt-Succession-Radar/1.0' }, signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const fetched = new Date().toISOString();
      const found = extract(await response.text(), url, fetched);
      entries.push(...found);
      console.log(`${provider}: ${found.length} explicit model EOL date(s)`);
    } catch (error) {
      console.warn(`${provider}: fetch failed (${error.message}); continuing`);
    }
  }));
  const unique = [...new Map(entries.map(x => [`${x.model}\0${x.eol}\0${x.source}`, x])).values()];
  fs.writeFileSync(target, JSON.stringify({ note: 'Model retirement radar. Dates only from provider deprecation pages; empty means unverified, never guessed.', models: unique }, null, 2) + '\n');
  console.log(`wrote ${unique.length} model entry(s) to ${target}`);
}

main().catch(error => { console.error('Radar scraper error:', error.message); process.exitCode = 1; });
