#!/usr/bin/env node
/**
 * Full-content release artifact scan for the approved Cloudflare Pages app
 * origin (project `pi-mobile`, base `/`).
 *
 * The scan is deliberately fail-closed and runs after the final read-only
 * build. It checks the complete `apps/web/dist` tree and rejects:
 *
 * - missing or unexpected files and unexpected directories;
 * - symbolic links and non-regular entries (never followed);
 * - source maps and strict-UTF-8/read failures or byte-budget overflows;
 * - missing/invalid PWA manifest, icons, response headers and service worker
 *   precache/update contract;
 * - any unresolved finding or refusal from the reviewed core export scanner,
 *   using the same narrow JavaScript context classification as
 *   `tooling/check-artifact.mjs` for minified bundles, plus publication
 *   forbidden markers and tokens.
 *
 * Every accepted file's complete bytes are hashed per file and folded into a
 * deterministic release digest. Output is safe JSON: it names paths, hashes,
 * rule ids and marker names only, never matched text or secret values.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { scanText } from './check-artifact.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIST = path.join(REPO_ROOT, 'apps', 'web', 'dist');
const PROJECT_NAME = 'pi-mobile';
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

const REQUIRED_FILES = Object.freeze([
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  '_headers',
  'icons/icon.svg',
  'icons/maskable.svg',
]);
const ALLOWED_DIRECTORIES = new Set(['assets', 'icons']);
const ALLOWED_FILE_PATTERNS = Object.freeze([
  /^index\.html$/,
  /^manifest\.webmanifest$/,
  /^sw\.js$/,
  /^_headers$/,
  /^icons\/[a-z0-9-]+\.svg$/,
  /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css)$/,
]);
/**
 * Publication-specific markers in addition to the reviewed production-emit
 * markers from `tooling/check-dist.mjs`. All are fixed names/prefixes, never
 * matched values.
 */
const FORBIDDEN_MARKERS = Object.freeze([
  'fake-provider',
  'createFakeProvider',
  'FAKE_PROVIDER',
  'tooling/fake-provider',
  '127.0.0.1:8787',
  '127.0.0.1:4173',
  'scenario-protocol-check',
  'pi-mobile-e2e-not-a-secret',
  'fake-saved-provider-secret',
  'fake-session-provider-secret',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'GITHUB_TOKEN',
  'DEPLOYMENT_SECRET',
  'HOSTING_CREDENTIAL',
  'fixtures/security',
]);
const SW_FORBIDDEN_CODE = Object.freeze([
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bEventSource\b/,
  /\bsendBeacon\b/,
  /\bimportScripts\s*\(/,
  /\bregistration\.sync\b/,
  /\bperiodicSync\b/,
  /\bPushManager\b/,
  /\bshowNotification\b/,
  /\bcaches?\.put\s*\(/,
  /\btelemetry\b/i,
]);

function relativeName(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function stripJavaScriptComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function webBuildVersion(entries) {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(entry.relative);
    hash.update('\0');
    hash.update(entry.bytes);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

function validatePwaFiles(filesByPath) {
  const problems = [];
  const relativeSet = new Set(filesByPath.keys());
  const read = (relative) => filesByPath.get(relative) ?? '';

  for (const required of REQUIRED_FILES) {
    if (!relativeSet.has(required)) {
      problems.push({
        rule: 'release.missing-required-file',
        path: required,
        reason: 'required-pwa-file-missing',
      });
    }
  }

  if (relativeSet.has('index.html')) {
    const html = read('index.html');
    if (!/<link[^>]*rel="manifest"[^>]*href="\/manifest\.webmanifest"/.test(html)) {
      problems.push({ rule: 'release.pwa', path: 'index.html', reason: 'missing-manifest-link' });
    }
    if (!/<link[^>]*rel="icon"[^>]*href="\/icons\/icon\.svg"/.test(html)) {
      problems.push({ rule: 'release.pwa', path: 'index.html', reason: 'missing-icon-link' });
    }
    if (!html.includes('<title>Pi-Mobile</title>')) {
      problems.push({
        rule: 'release.pwa',
        path: 'index.html',
        reason: 'missing-accessible-title',
      });
    }
    if (!/<meta[^>]*name="referrer"[^>]*content="no-referrer"/.test(html)) {
      problems.push({
        rule: 'release.pwa',
        path: 'index.html',
        reason: 'missing-no-referrer-meta',
      });
    }
    const metaCsp =
      /<meta[\s\S]*?http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/.exec(html);
    if (metaCsp === null) {
      problems.push({ rule: 'release.pwa', path: 'index.html', reason: 'missing-meta-csp' });
    } else {
      const policy = metaCsp[1];
      for (const directive of [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "worker-src 'self'",
        "connect-src 'self' https:",
      ]) {
        if (!policy.includes(directive)) {
          problems.push({
            rule: 'release.pwa',
            path: 'index.html',
            reason: 'meta-csp-missing-directive',
            marker: directive,
          });
        }
      }
      if (policy.includes('frame-ancestors')) {
        problems.push({
          rule: 'release.pwa',
          path: 'index.html',
          reason: 'meta-csp-frame-ancestors-not-enforceable',
        });
      }
    }
    if (/(?:src|href)="https?:\/\//.test(html)) {
      problems.push({ rule: 'release.pwa', path: 'index.html', reason: 'remote-asset-reference' });
    }
  }

  if (relativeSet.has('manifest.webmanifest')) {
    let manifest;
    try {
      manifest = JSON.parse(read('manifest.webmanifest'));
    } catch {
      problems.push({
        rule: 'release.pwa',
        path: 'manifest.webmanifest',
        reason: 'invalid-json',
      });
    }
    if (manifest !== undefined) {
      if (manifest.name !== 'Pi-Mobile' || manifest.short_name !== 'Pi-Mobile') {
        problems.push({
          rule: 'release.pwa',
          path: 'manifest.webmanifest',
          reason: 'accessible-name-mismatch',
        });
      }
      if (manifest.id !== '/' || manifest.start_url !== '/' || manifest.scope !== '/') {
        problems.push({
          rule: 'release.pwa',
          path: 'manifest.webmanifest',
          reason: 'id-start-scope-must-be-root',
        });
      }
      if (manifest.display !== 'standalone') {
        problems.push({
          rule: 'release.pwa',
          path: 'manifest.webmanifest',
          reason: 'display-must-be-standalone',
        });
      }
      if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
        problems.push({
          rule: 'release.pwa',
          path: 'manifest.webmanifest',
          reason: 'manifest-icons-missing',
        });
      } else {
        const purposes = new Set();
        for (const icon of manifest.icons) {
          if (
            typeof icon.src !== 'string' ||
            !icon.src.startsWith('/') ||
            icon.src.includes('//')
          ) {
            problems.push({
              rule: 'release.pwa',
              path: 'manifest.webmanifest',
              reason: 'manifest-icon-not-local-root-path',
            });
            continue;
          }
          if (!relativeSet.has(icon.src.slice(1))) {
            problems.push({
              rule: 'release.pwa',
              path: 'manifest.webmanifest',
              reason: 'manifest-icon-missing-from-dist',
              marker: icon.src,
            });
          }
          purposes.add(icon.purpose);
        }
        if (!purposes.has('any') || !purposes.has('maskable')) {
          problems.push({
            rule: 'release.pwa',
            path: 'manifest.webmanifest',
            reason: 'manifest-icons-need-any-and-maskable',
          });
        }
      }
    }
  }

  if (relativeSet.has('_headers')) {
    const headers = read('_headers');
    const cspLine = headers
      .split(/\r?\n/)
      .find((line) => line.trimStart().startsWith('Content-Security-Policy:'));
    if (cspLine === undefined) {
      problems.push({
        rule: 'release.pwa',
        path: '_headers',
        reason: 'missing-content-security-policy',
      });
    } else {
      for (const directive of [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        "font-src 'self'",
        "connect-src 'self' https:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "worker-src 'self'",
        "manifest-src 'self'",
        'upgrade-insecure-requests',
      ]) {
        if (!cspLine.includes(directive)) {
          problems.push({
            rule: 'release.pwa',
            path: '_headers',
            reason: 'header-csp-missing-directive',
            marker: directive,
          });
        }
      }
      if (cspLine.includes("'unsafe-inline'") || cspLine.includes("'unsafe-eval'")) {
        problems.push({
          rule: 'release.pwa',
          path: '_headers',
          reason: 'header-csp-must-not-allow-unsafe-inline-or-eval',
        });
      }
      if (cspLine.includes('http://')) {
        problems.push({
          rule: 'release.pwa',
          path: '_headers',
          reason: 'header-csp-must-not-allow-plain-http',
        });
      }
    }
    for (const line of [
      'Referrer-Policy: no-referrer',
      'X-Content-Type-Options: nosniff',
      'X-Frame-Options: DENY',
      'Permissions-Policy:',
      'Strict-Transport-Security:',
      'Cross-Origin-Opener-Policy: same-origin',
      'Cross-Origin-Resource-Policy: same-origin',
    ]) {
      if (!headers.includes(line)) {
        problems.push({
          rule: 'release.pwa',
          path: '_headers',
          reason: 'missing-required-response-header',
          marker: line.split(':')[0],
        });
      }
    }
    if (!/\/sw\.js\s*\r?\n\s+Cache-Control:\s*no-cache/.test(headers)) {
      problems.push({
        rule: 'release.pwa',
        path: '_headers',
        reason: 'sw-js-must-be-no-cache',
      });
    }
  }

  if (relativeSet.has('sw.js')) {
    const swText = read('sw.js');
    const buildMatch = /^const PWA_BUILD = (\{.*\});$/m.exec(swText);
    let build;
    if (buildMatch === null) {
      problems.push({
        rule: 'release.pwa',
        path: 'sw.js',
        reason: 'missing-generated-build-manifest',
      });
    } else {
      try {
        build = JSON.parse(buildMatch[1]);
      } catch {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'build-manifest-invalid-json',
        });
      }
    }
    const precacheFiles = [...filesByPath.keys()]
      .filter((relative) => relative !== 'sw.js' && relative !== '_headers')
      .sort(compareStrings);
    const expectedPrecache = precacheFiles.map((relative) => `/${relative}`);
    if (build !== undefined) {
      if (typeof build.version !== 'string' || !/^[0-9a-f]{16}$/.test(build.version)) {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'cache-version-not-16-hex',
        });
      }
      if (
        !Array.isArray(build.precache) ||
        JSON.stringify(build.precache) !== JSON.stringify(expectedPrecache)
      ) {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'precache-allowlist-mismatch',
        });
      }
      const entries = precacheFiles.map((relative) => ({
        relative,
        bytes: Buffer.from(read(relative), 'utf8'),
      }));
      if (build.version !== webBuildVersion(entries)) {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'cache-version-hash-mismatch',
        });
      }
      for (const url of build.precache ?? []) {
        if (
          typeof url !== 'string' ||
          !url.startsWith('/') ||
          url.startsWith('//') ||
          /[?#]/.test(url)
        ) {
          problems.push({
            rule: 'release.pwa',
            path: 'sw.js',
            reason: 'precache-entry-not-root-path',
          });
          continue;
        }
        if (!relativeSet.has(url.slice(1))) {
          problems.push({
            rule: 'release.pwa',
            path: 'sw.js',
            reason: 'precache-url-not-in-dist',
            marker: url,
          });
        }
      }
    }
    const swCode = stripJavaScriptComments(swText);
    for (const pattern of SW_FORBIDDEN_CODE) {
      if (pattern.test(swCode)) {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'forbidden-worker-behavior',
          marker: pattern.source,
        });
      }
    }
    for (const required of [
      'cache.addAll',
      'cache.match',
      'self.skipWaiting()',
      'SKIP_WAITING',
      'pi-mobile-static-',
      'self.clients.claim()',
    ]) {
      if (!swCode.includes(required)) {
        problems.push({
          rule: 'release.pwa',
          path: 'sw.js',
          reason: 'missing-worker-behavior',
          marker: required,
        });
      }
    }
  }

  return problems;
}

function computeReleaseDigest(manifest) {
  const lines = manifest.map((entry) => `${entry.sha256}  ${String(entry.bytes)}  ${entry.path}\n`);
  return createHash('sha256').update(lines.join('')).digest('hex');
}

/**
 * Scan one complete distribution directory and return a safe report. No file
 * content is included in the report.
 */
export function scanReleaseDirectory(root, options = {}) {
  const absoluteRoot = path.resolve(root);
  const problems = [];
  const scannedFiles = [];
  let totalBytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  let rootStat;
  try {
    rootStat = fs.lstatSync(absoluteRoot);
  } catch {
    return {
      ok: false,
      project: PROJECT_NAME,
      target: options.label ?? 'apps/web/dist',
      fileCount: 0,
      totalBytes: 0,
      releaseDigest: null,
      manifest: [],
      problems: [{ rule: 'release.missing-dist', path: '', reason: 'distribution-missing' }],
    };
  }
  if (rootStat.isSymbolicLink()) {
    problems.push({ rule: 'release.symlink', path: '.', reason: 'root-symbolic-link-refused' });
  } else if (!rootStat.isDirectory()) {
    problems.push({ rule: 'release.missing-dist', path: '', reason: 'distribution-not-directory' });
  }

  if (rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
    function walk(directory, prefix) {
      let entries;
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        problems.push({
          rule: 'release.read',
          path: prefix === '' ? '.' : prefix,
          reason: 'directory-unreadable',
        });
        return;
      }
      entries.sort((left, right) => compareStrings(left.name, right.name));
      for (const entry of entries) {
        const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
        const absolute = path.join(directory, entry.name);
        let stat;
        try {
          stat = fs.lstatSync(absolute);
        } catch {
          problems.push({ rule: 'release.read', path: relative, reason: 'stat-failed' });
          continue;
        }
        if (stat.isSymbolicLink()) {
          problems.push({
            rule: 'release.symlink',
            path: relative,
            reason: 'symbolic-link-refused',
          });
          continue;
        }
        if (stat.isDirectory()) {
          if (!ALLOWED_DIRECTORIES.has(relative)) {
            problems.push({
              rule: 'release.unexpected-directory',
              path: relative,
              reason: 'directory-not-allowed',
            });
          }
          walk(absolute, relative);
          continue;
        }
        if (!stat.isFile()) {
          problems.push({
            rule: 'release.non-regular-file',
            path: relative,
            reason: 'non-regular-file-refused',
          });
          continue;
        }
        if (relative.endsWith('.map')) {
          problems.push({
            rule: 'release.source-map',
            path: relative,
            reason: 'source-map-refused',
          });
        }
        if (!ALLOWED_FILE_PATTERNS.some((pattern) => pattern.test(relative))) {
          problems.push({
            rule: 'release.unexpected-file',
            path: relative,
            reason: 'file-not-allowed',
          });
        }
        if (stat.size > MAX_FILE_BYTES || totalBytes + stat.size > MAX_TOTAL_BYTES) {
          problems.push({ rule: 'release.budget', path: relative, reason: 'byte-budget-exceeded' });
          continue;
        }
        totalBytes += stat.size;
        let bytes;
        try {
          bytes = fs.readFileSync(absolute);
        } catch {
          problems.push({ rule: 'release.read', path: relative, reason: 'file-unreadable' });
          continue;
        }
        let text;
        try {
          text = decoder.decode(bytes);
        } catch {
          problems.push({
            rule: 'release.encoding',
            path: relative,
            reason: 'strict-utf8-refused',
          });
          continue;
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        scannedFiles.push({ path: relative, bytes: stat.size, sha256, text });
      }
    }
    walk(absoluteRoot, '');
  }

  scannedFiles.sort((left, right) => compareStrings(left.path, right.path));
  const filesByPath = new Map(scannedFiles.map((entry) => [entry.path, entry.text]));
  const manifest = scannedFiles.map(({ path: relative, bytes, sha256 }) => ({
    path: relative,
    bytes,
    sha256,
  }));
  let rawFindingCount = 0;
  let benignFindingCount = 0;

  for (const entry of scannedFiles) {
    let report;
    try {
      report = scanText(entry.text, entry.path);
    } catch {
      problems.push({
        rule: 'release.content-scan',
        path: entry.path,
        reason: 'scanner-failed',
      });
      continue;
    }
    rawFindingCount += report.rawFindings.length;
    benignFindingCount += report.benign.length;
    for (const finding of report.unresolved) {
      problems.push({
        rule: 'release.content-scan',
        path: entry.path,
        reason: finding.reason,
        scannerRule: finding.ruleId,
        ...(finding.offset === undefined ? {} : { offset: finding.offset }),
        ...(finding.length === undefined ? {} : { length: finding.length }),
      });
    }
    for (const marker of FORBIDDEN_MARKERS) {
      if (entry.text.includes(marker)) {
        problems.push({
          rule: 'release.forbidden-marker',
          path: entry.path,
          marker,
        });
      }
    }
  }

  problems.push(...validatePwaFiles(filesByPath));
  const releaseDigest = computeReleaseDigest(manifest);
  return {
    ok: problems.length === 0,
    project: PROJECT_NAME,
    target: options.label ?? 'apps/web/dist',
    fileCount: manifest.length,
    totalBytes,
    releaseDigest,
    scanner: {
      rawFindingCount,
      reviewedBenignCount: benignFindingCount,
      unresolvedCount: problems.filter((problem) => problem.rule === 'release.content-scan').length,
    },
    manifest,
    problems,
  };
}

function writeFiles(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}

function writeValidArtifact(root) {
  const baseFiles = {
    'icons/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"></svg>\n',
    'icons/maskable.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"></svg>\n',
    'index.html':
      '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Pi-Mobile</title>\n<meta name="referrer" content="no-referrer">\n<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; object-src \'none\'; base-uri \'none\'; form-action \'self\'; worker-src \'self\'; connect-src \'self\' https:">\n<link rel="manifest" href="/manifest.webmanifest">\n<link rel="icon" href="/icons/icon.svg">\n</head>\n<body><div id="root"></div></body>\n</html>\n',
    'manifest.webmanifest': JSON.stringify({
      name: 'Pi-Mobile',
      short_name: 'Pi-Mobile',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      icons: [
        { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        { src: '/icons/maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
      ],
    }),
    _headers:
      "/:\n  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; worker-src 'self'; manifest-src 'self'; upgrade-insecure-requests\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n  Strict-Transport-Security: max-age=31536000; includeSubDomains\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Resource-Policy: same-origin\n/sw.js\n  Cache-Control: no-cache\n",
    'assets/index-abcdef12.js': 'export const boot = true;\n',
  };
  const precacheFiles = Object.keys(baseFiles)
    .filter((relative) => relative !== 'sw.js' && relative !== '_headers')
    .sort(compareStrings);
  const entries = precacheFiles.map((relative) => ({
    relative,
    bytes: Buffer.from(baseFiles[relative] ?? '', 'utf8'),
  }));
  const build = {
    version: webBuildVersion(entries),
    precache: precacheFiles.map((relative) => `/${relative}`),
  };
  const sw = [
    `const PWA_BUILD = ${JSON.stringify(build)};`,
    "const CACHE = 'pi-mobile-static-' + PWA_BUILD.version;",
    "self.addEventListener('install', (event) => { self.skipWaiting(); event.waitUntil(cache.addAll(PWA_BUILD.precache)); });",
    "self.addEventListener('message', (event) => { if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting(); });",
    "self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });",
    "self.addEventListener('fetch', (event) => { event.respondWith(cache.match(event.request)); });",
    '',
  ].join('\n');
  writeFiles(root, { ...baseFiles, 'sw.js': sw });
}

function createTempArtifact() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-mobile-release-artifact-'));
  writeValidArtifact(directory);
  return directory;
}

function assertRejected(name, mutate, expectedRules, secretNotLeaked) {
  const directory = createTempArtifact();
  try {
    mutate(directory);
    const report = scanReleaseDirectory(directory, { label: 'self-test' });
    if (report.ok !== false) {
      throw new Error(`${name}: expected rejection`);
    }
    for (const rule of expectedRules) {
      if (!report.problems.some((problem) => problem.rule === rule)) {
        throw new Error(`${name}: expected rule ${rule}`);
      }
    }
    const serialized = JSON.stringify(report);
    if (secretNotLeaked !== undefined && serialized.includes(secretNotLeaked)) {
      throw new Error(`${name}: report leaked a synthetic secret value`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function createSymlinkForTest(root, linkPath) {
  try {
    fs.symlinkSync(path.join(root, 'index.html'), linkPath, 'file');
  } catch {
    fs.symlinkSync(root, linkPath, 'junction');
  }
}

function runSelfTest() {
  const cleanDirectory = createTempArtifact();
  try {
    const clean = scanReleaseDirectory(cleanDirectory, { label: 'self-test' });
    if (
      clean.ok !== true ||
      clean.fileCount !== 7 ||
      !/^[0-9a-f]{64}$/.test(clean.releaseDigest ?? '') ||
      clean.manifest.length !== 7
    ) {
      throw new Error('self-test: minimal valid artifact was not accepted');
    }
  } finally {
    fs.rmSync(cleanDirectory, { recursive: true, force: true });
  }

  assertRejected(
    'unexpected file',
    (root) => fs.writeFileSync(path.join(root, 'README.txt'), 'unexpected\n'),
    ['release.unexpected-file'],
  );
  assertRejected(
    'unexpected directory',
    (root) => {
      fs.mkdirSync(path.join(root, 'extras'));
      fs.writeFileSync(path.join(root, 'extras', 'notes.txt'), 'unexpected\n');
    },
    ['release.unexpected-directory'],
  );
  assertRejected('missing required file', (root) => fs.rmSync(path.join(root, '_headers')), [
    'release.missing-required-file',
  ]);
  assertRejected(
    'source map',
    (root) =>
      fs.writeFileSync(path.join(root, 'assets', 'index-abcdef12.js.map'), '{"version":3}\n'),
    ['release.source-map'],
  );
  assertRejected('symlink', (root) => createSymlinkForTest(root, path.join(root, 'linked')), [
    'release.symlink',
  ]);
  const syntheticSecret = 'sk-1234567890abcdef1234';
  assertRejected(
    'secret content',
    (root) => {
      const headersPath = path.join(root, '_headers');
      const current = fs.readFileSync(headersPath, 'utf8');
      fs.writeFileSync(headersPath, `${current}# synthetic ${syntheticSecret}\n`, 'utf8');
    },
    ['release.content-scan'],
    syntheticSecret,
  );
  assertRejected(
    'publication forbidden marker',
    (root) => {
      const headersPath = path.join(root, '_headers');
      const current = fs.readFileSync(headersPath, 'utf8');
      fs.writeFileSync(headersPath, `${current}# synthetic fake-provider marker\n`, 'utf8');
    },
    ['release.forbidden-marker'],
  );
  console.log(
    'self-test ok: minimal artifact accepted; unexpected file/directory, missing file, source map, symlink, synthetic secret and publication marker rejected; no secret value printed.',
  );
}

function parseArguments(argv) {
  let dist = DEFAULT_DIST;
  let label = 'apps/web/dist';
  let selfTest = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--self-test') {
      selfTest = true;
    } else if (argument === '--dist') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--dist requires a directory');
      dist = value;
      label = relativeName(REPO_ROOT, path.resolve(value)) || '.';
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return { dist, label, selfTest };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.selfTest) {
    runSelfTest();
    return;
  }
  const report = scanReleaseDirectory(options.dist, { label: options.label });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
