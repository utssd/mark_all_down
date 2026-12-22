#!/usr/bin/env node
/**
 * Packaging verification script.
 *
 * Checks that the vendor bundle and electron-builder config are correctly set up
 * so that WebDAV, the agent runtime and the bundled agent UIs ship together.
 *
 * Run:  node scripts/verify-packaging.js
 *       npm run test:packaging
 *       node scripts/verify-packaging.js --asar dist/mac/MarkAllDown.app/Contents/Resources/app.asar
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let failures = 0;

function pass(msg) {
  console.log('  \u2713', msg);
}
function fail(msg) {
  console.error('  \u2717', msg);
  failures++;
}
function section(title) {
  console.log('\n' + title);
}

// ── 1. vendor bundle exists and exports createClient ─────────────────────────
section('1. vendors/webdav.js bundle');

const vendorPath = path.join(ROOT, 'vendors', 'webdav.js');
if (!fs.existsSync(vendorPath)) {
  fail(
    'vendors/webdav.js not found — run: npm run vendor:webdav\n' +
      '  This file must be committed so it is available at build time.'
  );
} else {
  pass('vendors/webdav.js exists');
  try {
    const { createClient } = require(vendorPath);
    if (typeof createClient === 'function') {
      pass('vendors/webdav.js exports createClient correctly');
    } else {
      fail('vendors/webdav.js does not export createClient as a function');
    }
  } catch (e) {
    fail('vendors/webdav.js failed to load: ' + e.message);
  }
}

// ── 2. main.js uses the vendor bundle ────────────────────────────────────────
section('2. main.js require path');

const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
if (mainJs.includes("require('./vendors/webdav')")) {
  pass("main.js uses require('./vendors/webdav')");
} else if (mainJs.includes("require('webdav')")) {
  fail(
    "main.js still uses require('webdav') — change to require('./vendors/webdav') " +
      'so the vendor bundle is used instead of node_modules'
  );
} else {
  fail('main.js does not require webdav at all');
}

// ── 3. package.json build config ─────────────────────────────────────────────
section('3. electron-builder config (package.json)');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const build = pkg.build || {};
const files = build.files || [];

if (files.includes('vendors/webdav.js')) {
  pass('vendors/webdav.js is in build.files');
} else {
  fail(
    'vendors/webdav.js is missing from build.files — it will not be included in the packaged app'
  );
}

const misleadingEntry = files.find((f) => f === 'node_modules/**/*' || f === 'node_modules/**');
if (misleadingEntry) {
  fail(
    `build.files contains "${misleadingEntry}" — this is silently ignored by electron-builder. Remove it.`
  );
} else {
  pass('build.files has no misleading node_modules/**/* glob');
}

if (build.includeSubNodeModules === true) {
  fail(
    'includeSubNodeModules: true is still set — it has no effect with the vendor bundle approach. Remove it.'
  );
} else {
  pass('includeSubNodeModules not set (correct for vendor bundle approach)');
}

section('4. Agent runtime and renderer assets');
const agentFiles = [
  'agents/_cloud/client.js', 'agents/_runtime/loader.js', 'agents/_runtime/ui-host.js',
  'agents/magi/AGENT.md', 'agents/magi/ui.html', 'agents/magi/ui.css', 'agents/magi/ui.js',
];
const rendererFiles = [
  'node_modules/dompurify/dist/purify.min.js',
  'node_modules/d3/dist/d3.min.js',
];
const required = ['main.js', 'preload.js', 'index.html', 'app.js', 'vendors/webdav.js',
  'vendors/ssh2.js', ...agentFiles, ...rendererFiles];
for (const file of required) {
  if (!file.startsWith('node_modules/') && !fs.existsSync(path.join(ROOT, file))) {
    fail(`Missing source file: ${file}`);
  }
  const included = files.includes(file) ||
    (file.startsWith('agents/') && files.includes('agents/**/*.{js,md,html,css,json,svg,png}'));
  if (!included) fail(`Missing from build.files: ${file}`);
}
if (!failures) pass('Agent and renderer assets are covered by build.files');

// ── 5. optional: inspect a built asar ────────────────────────────────────────
const asarArg = process.argv.indexOf('--asar');
if (asarArg !== -1) {
  const asarPath = process.argv[asarArg + 1];
  section(`5. asar inspection: ${asarPath}`);
  try {
    if (!asarPath) throw new Error('--asar requires a path');
    const asar = require('@electron/asar');
    const entries = new Set(asar.listPackage(asarPath).map((f) => f.replace(/\\/g, '/').replace(/^\//, '')));
    for (const file of required) {
      if (!entries.has(file)) fail(`Missing from asar: ${file}`);
    }
    const packagedMain = asar.extractFile(asarPath, 'main.js').toString('utf8');
    if (!packagedMain.includes("require('./vendors/webdav')") || packagedMain.includes("require('webdav')")) {
      fail('Packaged main.js must use the WebDAV vendor bundle');
    }
    if (!failures) pass('Required files and WebDAV import verified in asar');
  } catch (err) {
    fail('Cannot inspect asar: ' + err.message);
  }
} else {
  section('5. asar inspection');
  console.log('  (skipped — pass --asar path/to/app.asar to enable)');
}

// ── Result ───────────────────────────────────────────────────────────────────
console.log('');
if (failures === 0) {
  console.log('All checks passed.');
  process.exit(0);
} else {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
