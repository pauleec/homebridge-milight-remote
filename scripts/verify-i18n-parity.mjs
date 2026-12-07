#!/usr/bin/env node
/* Automated English <-> Simplified Chinese (en / zh-CN) i18n Parity & Coverage Gate */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', '__pycache__', '.pio'].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const allFiles = walk(ROOT);
const zhFiles = allFiles.filter((f) => /^zh[-_]?cn\.json$/i.test(path.basename(f)));

if (zhFiles.length === 0) {
  console.error('[i18n-gate] FAIL: No zh-CN.json locale files found under ' + ROOT);
  process.exit(1);
}

const allowedIdenticalRe = /^(?:[0-9\s.,:;+\-*/%=()\[\]#&|<>~^?!]+|0x[0-9A-Fa-f]+|(?:FUT\d+[A-Z]*|B[0-8](?:-B)?|T[1-4]|K\d+|S[12][-+]?|WL\d+|MiLight|MiBoxer|Mi-Light|MQTT|HTTP|HTTPS|UDP|TCP|IP|DHCP|mDNS|DNS|WiFi|Wi-Fi|SSID|REST|API|JSON|YAML|SVG|PDF|POD|RGB|RGBW|RGB\+CCT|RGB-CCT|CCT|CW|WW|ON|OFF|Z[0-8]|GPIO\d*|SPI|CE|CSN|MISO|MOSI|SCK|OTA|ESP32|ESP8266|NRF24[A-Z0-9+]*|LT8900|HomeKit|Homebridge|Home Assistant|HA)[\s0-9A-Za-z_+\-/().:]*)$/;
const bannedMixedParensRe = /\((?:Physical RF|Virtual UI|Hue|Hold|Gateway|Netmask)\)/;

let errors = 0;
const norm = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&rarr;/g, '\u2192').replace(/&larr;/g, '\u2190').replace(/\uFE0F/g, '').replace(/\s+/g, ' ').trim();
const globalExact = new Set();
const globalPatterns = [];

for (const zhPath of zhFiles) {
  const dir = path.dirname(zhPath);
  const enPath = path.join(dir, 'en.json');
  const relZh = path.relative(ROOT, zhPath);

  const zh = JSON.parse(fs.readFileSync(zhPath, 'utf8'));
  const zhExact = zh.exact || zh;

  if (fs.existsSync(enPath)) {
    const en = JSON.parse(fs.readFileSync(enPath, 'utf8'));
    const enExact = en.exact || en;
    for (const k of Object.keys(enExact)) {
      if (!Object.prototype.hasOwnProperty.call(zhExact, k)) {
        console.error('[i18n-gate] MISSING in ' + relZh + ': ' + JSON.stringify(k));
        errors++;
      }
    }
  }

  for (const [k, v] of Object.entries(zhExact)) {
    globalExact.add(k);
    globalExact.add(norm(k));
    if (typeof v !== 'string' || !v.trim()) {
      console.error('[i18n-gate] EMPTY translation in ' + relZh + ' for: ' + JSON.stringify(k));
      errors++;
      continue;
    }
    if (v === k && /[A-Za-z]{3,}/.test(k) && !allowedIdenticalRe.test(k)) {
      console.error('[i18n-gate] UNTRANSLATED value in ' + relZh + ': ' + JSON.stringify(k));
      errors++;
    }
    if (bannedMixedParensRe.test(v)) {
      console.error('[i18n-gate] MIXED ENGLISH PARENTHETICAL in ' + relZh + ': ' + JSON.stringify(k) + ' -> ' + JSON.stringify(v));
      errors++;
    }
  }

  for (const [rx] of (zh.patterns || [])) {
    try {
      globalPatterns.push(new RegExp(rx));
    } catch (e) {
      console.error('[i18n-gate] INVALID REGEX in ' + relZh + ': ' + rx + ' (' + e.message + ')');
      errors++;
    }
  }
}

// Scan TSX/TS source files if web2/src exists in this package root
const srcDir = path.join(ROOT, 'src');
if (fs.existsSync(srcDir)) {
  const tsxFiles = walk(srcDir).filter((f) => /\.(tsx|jsx)$/i.test(f) && !f.includes('i18n'));
  const ignoreTokenRe = /^(?:[a-z0-9_.:/#-]+|0x[0-9a-fA-F]+|[A-Z0-9_]{2,}|text-|bg-|border-|flex|grid|px-|py-|mx-|my-|w-|h-|gap-|rounded|shadow)/;

  for (const file of tsxFiles) {
    const rel = path.relative(ROOT, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((ln, idx) => {
      if (/^\s*(?:import|export\s+type|interface\s+|type\s+|async\s+function|function\s+\w+\s*<|const\s+\w+\s*=\s*async|\/\/|\/\*|\*)/.test(ln) || ln.includes('Promise<')) return;
      for (const m of ln.matchAll(/>([^<>{}`]+)</g)) {
        const s = norm(m[1]);
        if (s.length >= 3 && /[A-Za-z]{3,}/.test(s) && !ignoreTokenRe.test(s) && !allowedIdenticalRe.test(s)) {
          if (!globalExact.has(s) && !globalPatterns.some((r) => r.test(s))) {
            console.error('[i18n-gate] UNCOVERED JSX TEXT [' + rel + ':' + (idx + 1) + ']: ' + JSON.stringify(s));
            errors++;
          }
        }
      }
    });
  }
}

if (errors > 0) {
  console.error('\n[i18n-gate] FAILED with ' + errors + ' localization parity violation(s). Fix en.json + zh-CN.json before building.');
  process.exit(1);
}
console.log('[i18n-gate] PASS: 100% English <-> Mandarin (en / zh-CN) parity verified across ' + zhFiles.length + ' locale file(s) (' + globalExact.size + ' indexed keys).');
