'use strict';

// Globals shared by all contexts
const commonGlobals = {
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  Promise: 'readonly',
  JSON: 'readonly',
  Math: 'readonly',
  Date: 'readonly',
  Error: 'readonly',
  Array: 'readonly',
  Object: 'readonly',
  String: 'readonly',
  Number: 'readonly',
  Boolean: 'readonly',
  RegExp: 'readonly',
  Map: 'readonly',
  Set: 'readonly',
  Symbol: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  fetch: 'readonly',
};

const nodeGlobals = {
  ...commonGlobals,
  require: 'readonly',
  module: 'writable',
  exports: 'writable',
  __dirname: 'readonly',
  __filename: 'readonly',
  process: 'readonly',
  Buffer: 'readonly',
  global: 'readonly',
};

const browserGlobals = {
  ...commonGlobals,
  window: 'readonly',
  document: 'readonly',
  navigator: 'readonly',
  location: 'readonly',
  history: 'readonly',
  crypto: 'readonly',
  CSS: 'readonly',
  DOMParser: 'readonly',
  XMLSerializer: 'readonly',
  Blob: 'readonly',
  Image: 'readonly',
  d3: 'readonly',
  Terminal: 'readonly',
  FitAddon: 'readonly',
  WebLinksAddon: 'readonly',
  WebglAddon: 'readonly',
  SearchAddon: 'readonly',
  alert: 'readonly',
  confirm: 'readonly',
  prompt: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  performance: 'readonly',
  ResizeObserver: 'readonly',
  MutationObserver: 'readonly',
  IntersectionObserver: 'readonly',
  CustomEvent: 'readonly',
  Event: 'readonly',
  KeyboardEvent: 'readonly',
  MouseEvent: 'readonly',
  Worker: 'readonly',
  // Third-party libs loaded via <script> in index.html
  DOMPurify: 'readonly',
  marked: 'readonly',
  mermaid: 'readonly',
  katex: 'readonly',
  CodeMirror: 'readonly',
};

const sharedRules = {
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  'no-undef': 'warn',
  'no-console': 'off',
  'no-var': 'warn',
  eqeqeq: ['warn', 'smart'],
};

module.exports = [
  {
    ignores: ['node_modules/**', 'dist/**', '**/*.min.js'],
  },
  {
    // Main process + preload + agents (Node.js CommonJS)
    files: ['main.js', 'preload*.js', 'agents/**/*.js', 'claude-diff/**/*.js', 'windows/**/*.js'],
    ignores: ['agents/*/ui.js', 'agents/*/renderer.js', 'agents/_runtime/ui-host.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: sharedRules,
  },
  {
    files: ['agents/*/ui.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: browserGlobals },
    rules: sharedRules,
  },
  {
    files: ['agents/_runtime/ui-host.js', 'agents/*/renderer.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: { ...browserGlobals, module: 'readonly' } },
    rules: sharedRules,
  },
  {
    // Renderer process (browser context): main window + shared render module +
    // pop-up renderers, all loaded as plain <script> globals.
    files: ['app.js', 'render/**/*.js', 'file-viewer-renderer.js', 'prompt-renderer.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: browserGlobals,
    },
    rules: sharedRules,
  },
];
