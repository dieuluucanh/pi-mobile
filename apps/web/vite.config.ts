import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const WEB_ROOT = path.dirname(fileURLToPath(import.meta.url));
const SW_TEMPLATE_PATH = path.join(WEB_ROOT, 'pwa', 'sw-template.js');
const SW_FILENAME = 'sw.js';
const SW_BUILD_MARKER = "const PWA_BUILD = JSON.parse('__PI_MOBILE_PWA_BUILD__');";
const EXCLUDED_FROM_PRECACHE = new Set([SW_FILENAME, '_headers']);

function walkRelativeFiles(directory: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkRelativeFiles(absolute, relative));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

function computeBuildVersion(entries: readonly { relative: string; bytes: Buffer }[]): string {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(entry.relative);
    hash.update('\0');
    hash.update(entry.bytes);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Build-time service worker generation.
 *
 * The precache allowlist is derived from the exact files Vite emitted into
 * `dist` (excluding the worker itself and the host-only `_headers` file), and
 * the cache version is a content hash over that same sorted allowlist, so a
 * worker can only ever cache the versioned static shell it was built with.
 * Nothing runtime-discovered is added to the allowlist.
 */
function pwaServiceWorkerPlugin(): Plugin {
  let resolvedOutDir = path.join(WEB_ROOT, 'dist');
  return {
    name: 'pi-mobile-pwa-service-worker',
    apply: 'build',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!fs.existsSync(resolvedOutDir)) {
        throw new Error(`PWA build output is missing at ${resolvedOutDir}`);
      }
      const relativeFiles = walkRelativeFiles(resolvedOutDir).sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      );
      if (!relativeFiles.includes('index.html')) {
        throw new Error('PWA build output has no index.html entry');
      }
      if (relativeFiles.some((relative) => relative.endsWith('.map'))) {
        throw new Error('PWA build output must not contain source maps');
      }
      const precacheEntries = relativeFiles
        .filter((relative) => !EXCLUDED_FROM_PRECACHE.has(relative))
        .map((relative) => ({
          relative,
          bytes: fs.readFileSync(path.join(resolvedOutDir, relative)),
        }));
      const build = {
        version: computeBuildVersion(precacheEntries),
        precache: precacheEntries.map((entry) => `/${entry.relative}`),
      };
      const template = fs.readFileSync(SW_TEMPLATE_PATH, 'utf8');
      if (!template.includes(SW_BUILD_MARKER)) {
        throw new Error('Service worker template is missing the PWA_BUILD marker');
      }
      const generated = template.replace(
        SW_BUILD_MARKER,
        `const PWA_BUILD = ${JSON.stringify(build)};`,
      );
      fs.writeFileSync(path.join(resolvedOutDir, SW_FILENAME), generated, 'utf8');
    },
  };
}

/**
 * Web build configuration.
 *
 * The approved target is the isolated Cloudflare Pages app origin (owner
 * decision E, ADR 0011, acceptance Entry 20), whose deployment base is `/`.
 * The base is explicit so hashed assets, the manifest, icons and the service
 * worker scope all resolve at the root; it is not relative.
 */
export default defineConfig({
  base: '/',
  plugins: [react(), pwaServiceWorkerPlugin()],
});
