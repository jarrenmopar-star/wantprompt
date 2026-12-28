#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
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

walk(root);
htmlFiles.sort();
jsonFiles.sort();

let brokenLinks = 0;
let failures = 0;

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

const promptDir = path.join(root, 'prompt');
const promptPages = htmlFiles.filter((file) => path.dirname(file) === promptDir);
for (const file of promptPages) {
  const mirror = file.slice(0, -'.html'.length) + '.md';
  if (!fs.existsSync(mirror) || !fs.statSync(mirror).isFile()) {
    console.error(`${display(file)}: missing mirror ${display(mirror)}`);
    failures++;
  }
}

console.log(`Snapshot: ${htmlFiles.length} HTML files, ${promptPages.length} prompt pages, ${brokenLinks} broken links`);
if (failures > 0) console.log(`JSON/mirror failures: ${failures}`);
if (brokenLinks > 0 || failures > 0) process.exitCode = 1;
