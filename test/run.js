#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const updateSnapshots = process.argv.includes('--update');
const htmlFiles = [];
const jsonFiles = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.html')) htmlFiles.push(fullPath);
      if (entry.name.endsWith('.json')) jsonFiles.push(fullPath);
    }
  }
}

function display(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function targetExists(sourceFile, rawTarget) {
  let target;
  try {
    target = decodeURIComponent(rawTarget);
  } catch {
    return false;
  }

  if (target.includes('\\')) target = target.replace(/\\/g, '/');
  const base = target.startsWith('/') ? root : path.dirname(sourceFile);
  const candidate = path.resolve(base, target.replace(/^\/+/, ''));
  try {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) return true;
    return stat.isDirectory() && fs.statSync(path.join(candidate, 'index.html')).isFile();
  } catch {
    return false;
  }
}

function decodeHtmlEntities(text) {
  const named = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: '\u00a0', quot: '"' };
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (entity, value) => {
    if (value[0] !== '#') return named[value.toLowerCase()] ?? entity;
    const hex = value[1]?.toLowerCase() === 'x';
    const codePoint = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(codePoint) && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

function promptText(file) {
  const source = fs.readFileSync(file, 'utf8');
  const match = source.match(/<pre\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bprompt-box\b[^"']*["'])[^>]*>([\s\S]*?)<\/pre\s*>/i);
  if (!match) return null;
  return `${decodeHtmlEntities(match[1]).trim()}\n`;
}

function showSnapshotDiff(file, expected, actual) {
  const expectedLines = expected.split('\n');
  const actualLines = actual.split('\n');
  let start = 0;
  while (start < expectedLines.length && start < actualLines.length && expectedLines[start] === actualLines[start]) start++;
  let expectedEnd = expectedLines.length - 1;
  let actualEnd = actualLines.length - 1;
  while (expectedEnd >= start && actualEnd >= start && expectedLines[expectedEnd] === actualLines[actualEnd]) {
    expectedEnd--;
    actualEnd--;
  }

  console.error(`Snapshot changed: ${display(file)}`);
  console.error(`@@ line ${start + 1} @@`);
  for (const line of expectedLines.slice(start, expectedEnd + 1)) console.error(`- ${line}`);
  for (const line of actualLines.slice(start, actualEnd + 1)) console.error(`+ ${line}`);
}

walk(root);
htmlFiles.sort();
jsonFiles.sort();

let brokenLinks = 0;
let failures = 0;
let snapshotFailures = 0;

for (const file of htmlFiles) {
  const source = fs.readFileSync(file, 'utf8');
  const withoutComments = source
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/<(pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, (block, open, close) => `${open}${block.slice(open.length, block.length - close.length).replace(/[^\n]/g, ' ')}${close}`);
  const attributes = /\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=]+))/gi;
  let match;

  while ((match = attributes.exec(withoutComments)) !== null) {
    const raw = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(raw)) continue;

    const pathname = raw.split(/[?#]/, 1)[0];
    if (!pathname) continue;

    const line = withoutComments.slice(0, match.index).split('\n').length;
    if (!targetExists(file, pathname)) {
      console.error(`${display(file)}:${line}: broken ${match[1]} target "${raw}"`);
      brokenLinks++;
    }
  }
}

for (const file of jsonFiles) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${display(file)}: invalid JSON: ${message}`);
    failures++;
  }
}

const prompts = JSON.parse(fs.readFileSync(path.join(root, 'prompts.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'agent-manifest.json'), 'utf8'));
const agent = JSON.parse(fs.readFileSync(path.join(root, '.well-known', 'agent.json'), 'utf8'));
const agentCard = JSON.parse(fs.readFileSync(path.join(root, '.well-known', 'agent-card.json'), 'utf8'));
const mcpCard = JSON.parse(fs.readFileSync(path.join(root, '.well-known', 'mcp.json'), 'utf8'));
const freeTools = agent.mcp.free_tools;
const proTools = agent.mcp.pro_tools;
if (manifest.prompts !== prompts.length || agent.counts.prompts !== prompts.length || agent.mcp.prompts !== prompts.length) {
  console.error('Agent metadata prompt counts do not match prompts.json');
  failures++;
}
if (freeTools.length + proTools.length !== manifest.tools || freeTools.length !== manifest.free_tools || proTools.length !== manifest.pro_tools || agent.counts.tools !== manifest.tools || agent.counts.free_tools !== manifest.free_tools || agent.counts.pro_tools !== manifest.pro_tools) {
  console.error('Agent metadata MCP tool counts do not match its tool lists');
  failures++;
}
if (mcpCard.tools_total !== manifest.tools || mcpCard.free_tools.length !== manifest.free_tools || mcpCard.pro_tools.length !== manifest.pro_tools || freeTools.join(',') !== mcpCard.free_tools.join(',') || proTools.join(',') !== mcpCard.pro_tools.join(',')) {
  console.error('MCP discovery card tool counts/lists do not match the agent manifest');
  failures++;
}
if (!agentCard.description.includes('approval before invoking any write or destructive action')) {
  console.error('Agent card is missing the approval gate for write actions');
  failures++;
}

const promptDir = path.join(root, 'prompt');
const promptPages = htmlFiles.filter((file) => path.dirname(file) === promptDir);
for (const file of promptPages) {
  const mirror = file.slice(0, -'.html'.length) + '.md';
  if (!fs.existsSync(mirror) || !fs.statSync(mirror).isFile()) {
    console.error(`${display(file)}: missing mirror ${display(mirror)}`);
    failures++;
  }

  const snapshot = promptText(file);
  const snapshotFile = path.join(root, 'test', 'snapshots', `${path.basename(file, '.html')}.txt`);
  if (snapshot === null) {
    console.error(`${display(file)}: missing .prompt-box text`);
    snapshotFailures++;
  } else if (updateSnapshots) {
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true });
    fs.writeFileSync(snapshotFile, snapshot);
  } else if (!fs.existsSync(snapshotFile)) {
    console.error(`${display(snapshotFile)}: missing snapshot`);
    snapshotFailures++;
  } else {
    const expected = fs.readFileSync(snapshotFile, 'utf8');
    if (expected !== snapshot) {
      showSnapshotDiff(snapshotFile, expected, snapshot);
      snapshotFailures++;
    }
  }
}

console.log(`Snapshot: ${htmlFiles.length} HTML files, ${promptPages.length} prompt pages, ${brokenLinks} broken links`);
if (failures > 0) console.log(`JSON/mirror failures: ${failures}`);
if (snapshotFailures > 0) console.log(`Prompt snapshot failures: ${snapshotFailures}`);
if (brokenLinks > 0 || failures > 0 || snapshotFailures > 0) process.exitCode = 1;
