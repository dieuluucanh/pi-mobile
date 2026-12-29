/**
 * Production-emit proof.
 *
 * Test support must never ship from any workspace package: a clean build has
 * no sentinel module, no declaration, no source map and no reference to it.
 * The network-sentinel text checks are core-only; every package is checked for
 * an emitted test-support path and for its declarations. The built Web app is
 * also scanned to prove no test-only tooling, fake-provider marker or fixed
 * loopback test endpoint/port is enabled in a release build. Run after
 * `pnpm build`.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_PATH = 'test-support';
const PACKAGES = [
  {
    name: 'core',
    distDir: path.join(repoRoot, 'packages', 'core', 'dist'),
    // Core owns the network sentinel, so only core is checked for these names.
    forbiddenText: ['network-sentinel', 'installNetworkSentinel', 'test-support'],
  },
  {
    name: 'storage',
    distDir: path.join(repoRoot, 'packages', 'storage', 'dist'),
    forbiddenText: [],
  },
];
const WEB_DIST = path.join(repoRoot, 'apps', 'web', 'dist');
const WEB_FORBIDDEN_TEXT = [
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
];
const WEB_REQUIRED_FILES = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  '_headers',
  'icons/icon.svg',
  'icons/maskable.svg',
];
const WEB_ALLOWED_FILE = [
  /^index\.html$/,
  /^manifest\.webmanifest$/,
  /^sw\.js$/,
  /^_headers$/,
  /^icons\/[a-z0-9-]+\.svg$/,
  /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css)$/,
];
const SW_FORBIDDEN_CODE = [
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
];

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

function validatePwaArtifacts(webDist, relativeFiles) {
  const problems = [];
  const relativeSet = new Set(relativeFiles);
  const read = (relative) => fs.readFileSync(path.join(webDist, relative), 'utf8');

  for (const required of WEB_REQUIRED_FILES) {
    if (!relativeSet.has(required)) {
      problems.push(`web: missing required PWA file ${required}`);
    }
  }
  for (const relative of relativeFiles) {
    if (!WEB_ALLOWED_FILE.some((pattern) => pattern.test(relative))) {
      problems.push(`web: unexpected file in distribution: ${relative}`);
    }
    if (relative.endsWith('.map')) {
      problems.push(`web: source map emitted: ${relative}`);
    }
  }

  if (relativeSet.has('index.html')) {
    const html = read('index.html');
    if (!/<link[^>]*rel="manifest"[^>]*href="\/manifest\.webmanifest"/.test(html)) {
      problems.push('web: index.html does not link /manifest.webmanifest');
    }
    if (!/<link[^>]*rel="icon"[^>]*href="\/icons\/icon\.svg"/.test(html)) {
      problems.push('web: index.html does not link /icons/icon.svg');
    }
    if (!html.includes('<title>Pi-Mobile</title>')) {
      problems.push('web: index.html missing Pi-Mobile accessible title');
    }
    if (!/<meta[^>]*name="referrer"[^>]*content="no-referrer"/.test(html)) {
      problems.push('web: index.html missing no-referrer meta policy');
    }
    const metaCsp =
      /<meta[\s\S]*?http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/.exec(html);
    if (metaCsp === null) {
      problems.push('web: index.html missing meta Content-Security-Policy');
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
          problems.push(`web: meta CSP missing directive ${directive}`);
        }
      }
      if (policy.includes('frame-ancestors')) {
        problems.push('web: meta CSP must not claim frame-ancestors (meta cannot enforce it)');
      }
    }
    if (/(?:src|href)="https?:\/\//.test(html)) {
      problems.push('web: index.html references a remote asset');
    }
  }

  if (relativeSet.has('manifest.webmanifest')) {
    let manifest;
    try {
      manifest = JSON.parse(read('manifest.webmanifest'));
    } catch {
      problems.push('web: manifest.webmanifest is not valid JSON');
    }
    if (manifest !== undefined) {
      if (manifest.name !== 'Pi-Mobile' || manifest.short_name !== 'Pi-Mobile') {
        problems.push('web: manifest accessible name is not Pi-Mobile');
      }
      if (manifest.id !== '/' || manifest.start_url !== '/' || manifest.scope !== '/') {
        problems.push('web: manifest id/start_url/scope must be /');
      }
      if (manifest.display !== 'standalone') {
        problems.push('web: manifest display must be standalone');
      }
      if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
        problems.push('web: manifest has no icons');
      } else {
        const purposes = new Set();
        for (const icon of manifest.icons) {
          if (
            typeof icon.src !== 'string' ||
            !icon.src.startsWith('/') ||
            icon.src.includes('//')
          ) {
            problems.push('web: manifest icon is not a local root path');
            continue;
          }
          if (!relativeSet.has(icon.src.slice(1))) {
            problems.push(`web: manifest icon missing from dist: ${icon.src}`);
          }
          purposes.add(icon.purpose);
        }
        if (!purposes.has('any') || !purposes.has('maskable')) {
          problems.push('web: manifest icons must include any and maskable purposes');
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
      problems.push('web: _headers missing Content-Security-Policy');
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
          problems.push(`web: _headers CSP missing directive ${directive}`);
        }
      }
      if (cspLine.includes("'unsafe-inline'") || cspLine.includes("'unsafe-eval'")) {
        problems.push('web: _headers CSP must not allow unsafe-inline or unsafe-eval');
      }
      if (cspLine.includes('http://')) {
        problems.push('web: production _headers CSP must not allow plain HTTP connections');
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
        problems.push(`web: _headers missing ${line}`);
      }
    }
    if (!/\/sw\.js\s*\r?\n\s+Cache-Control:\s*no-cache/.test(headers)) {
      problems.push('web: _headers must mark /sw.js Cache-Control: no-cache');
    }
  }

  if (relativeSet.has('sw.js')) {
    const swText = read('sw.js');
    const buildMatch = /^const PWA_BUILD = (\{.*\});$/m.exec(swText);
    let build;
    if (buildMatch === null) {
      problems.push('web: sw.js has no generated PWA_BUILD manifest');
    } else {
      try {
        build = JSON.parse(buildMatch[1]);
      } catch {
        problems.push('web: sw.js PWA_BUILD is not valid JSON');
      }
    }
    const precacheFiles = relativeFiles
      .filter((relative) => relative !== 'sw.js' && relative !== '_headers')
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const expectedPrecache = precacheFiles.map((relative) => `/${relative}`);
    if (build !== undefined) {
      if (typeof build.version !== 'string' || !/^[0-9a-f]{16}$/.test(build.version)) {
        problems.push('web: sw.js cache version is not a 16-hex content hash');
      }
      if (
        !Array.isArray(build.precache) ||
        JSON.stringify(build.precache) !== JSON.stringify(expectedPrecache)
      ) {
        problems.push('web: sw.js precache allowlist does not equal the built static files');
      }
      const entries = precacheFiles.map((relative) => ({
        relative,
        bytes: fs.readFileSync(path.join(webDist, relative)),
      }));
      if (build.version !== webBuildVersion(entries)) {
        problems.push('web: sw.js cache version does not match the precached file hashes');
      }
      for (const url of build.precache ?? []) {
        if (
          typeof url !== 'string' ||
          !url.startsWith('/') ||
          url.startsWith('//') ||
          /[?#]/.test(url)
        ) {
          problems.push(`web: sw.js precache contains a non-root/query URL: ${String(url)}`);
          continue;
        }
        if (!relativeSet.has(url.slice(1))) {
          problems.push(`web: sw.js precache URL not in dist: ${url}`);
        }
      }
    }
    const swCode = stripJavaScriptComments(swText);
    for (const pattern of SW_FORBIDDEN_CODE) {
      if (pattern.test(swCode)) {
        problems.push(`web: sw.js contains forbidden worker behavior ${pattern.source}`);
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
        problems.push(`web: sw.js missing required static-precache behavior ${required}`);
      }
    }
  }

  return problems;
}

/** @returns {string[]} every file path under directory */
function walk(directory) {
  const out = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...walk(absolute));
    else if (entry.isFile()) out.push(absolute);
  }
  return out;
}

const problems = [];
let emittedFiles = 0;

for (const pkg of PACKAGES) {
  if (!fs.existsSync(pkg.distDir)) {
    problems.push(`${pkg.name}: dist is missing at ${pkg.distDir}; run pnpm build first`);
    continue;
  }

  const files = walk(pkg.distDir);
  emittedFiles += files.length;

  for (const absolute of files) {
    const relative = path.relative(pkg.distDir, absolute).split(path.sep).join('/');
    if (relative.includes(FORBIDDEN_PATH)) {
      problems.push(`${pkg.name}: ${relative}: test-support path emitted`);
      continue;
    }
    if (pkg.forbiddenText.length === 0) continue;
    const text = fs.readFileSync(absolute, 'utf8');
    for (const needle of pkg.forbiddenText) {
      if (text.includes(needle)) {
        problems.push(`${pkg.name}: ${relative}: references "${needle}"`);
        break;
      }
    }
  }

  if (!files.some((absolute) => path.basename(absolute) === 'index.d.ts')) {
    problems.push(`${pkg.name}: dist has no index.d.ts; the build did not emit declarations`);
  }
}

let webFiles = 0;
if (!fs.existsSync(WEB_DIST)) {
  problems.push(`web: dist is missing at ${WEB_DIST}; run pnpm build first`);
} else {
  const files = walk(WEB_DIST);
  webFiles = files.length;
  const relativeFiles = [];
  for (const absolute of files) {
    const relative = path.relative(WEB_DIST, absolute).split(path.sep).join('/');
    relativeFiles.push(relative);
    const text = fs.readFileSync(absolute, 'utf8');
    for (const needle of WEB_FORBIDDEN_TEXT) {
      if (text.includes(needle)) {
        problems.push(`web: ${relative}: references test-only marker "${needle}"`);
        break;
      }
    }
  }
  problems.push(...validatePwaArtifacts(WEB_DIST, relativeFiles));
}

if (problems.length > 0) {
  console.error('Production-emit proof failed:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `ok    ${emittedFiles} emitted package files across ${PACKAGES.length} packages + ${webFiles} web dist files; PWA manifest/icons/headers/service-worker allowlist verified; no test support, core sentinel reference, test-only tooling or fake endpoint marker.`,
  );
}
