import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const CORE_IMPORT_MESSAGE =
  '@pi-mobile/core must stay runtime-portable: import no Node, DOM, React, React Native, Expo or Vite modules.';
const CORE_GLOBAL_MESSAGE =
  '@pi-mobile/core must stay runtime-portable: use no Node or browser globals (except the declared portable WHATWG subset).';
const GUARDED_MESSAGE =
  'Network access is confined: F0 ships no transport. Direct or qualified use of fetch/XMLHttpRequest/WebSocket/EventSource/sendBeacon is refused in product code.';
const TEST_SUPPORT_MESSAGE =
  'Test support is never product code: product modules must not import test-support.';

/** Direct and qualified reads of the F0-guarded network entry points. */
const GUARDED_NAMES = '^(fetch|sendBeacon|XMLHttpRequest|WebSocket|EventSource)$';
const GUARDED_RECEIVERS = '^(window|globalThis|self|global|navigator|document)$';
const GUARDED_GLOBAL_ENTRIES = [
  { name: 'fetch', message: GUARDED_MESSAGE },
  { name: 'XMLHttpRequest', message: GUARDED_MESSAGE },
  { name: 'WebSocket', message: GUARDED_MESSAGE },
  { name: 'EventSource', message: GUARDED_MESSAGE },
  { name: 'sendBeacon', message: GUARDED_MESSAGE },
];
const GUARDED_SYNTAX_RULES = [
  'error',
  {
    selector: `MemberExpression[computed=false][property.name=/${GUARDED_NAMES}/][object.name=/${GUARDED_RECEIVERS}/]`,
    message: GUARDED_MESSAGE,
  },
  {
    // Static bracket access: window['fetch'], globalThis["WebSocket"].
    selector: `MemberExpression[computed=true][property.type='Literal'][property.value=/${GUARDED_NAMES}/]`,
    message: GUARDED_MESSAGE,
  },
  {
    // Optional chaining is a ChainExpression wrapping the same member.
    selector: `ChainExpression > MemberExpression[computed=false][property.name=/${GUARDED_NAMES}/]`,
    message: GUARDED_MESSAGE,
  },
];
const GUARDED_RULES = {
  'no-restricted-syntax': GUARDED_SYNTAX_RULES,
  'no-restricted-globals': ['error', ...GUARDED_GLOBAL_ENTRIES],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '.pi/**',
      'agent/**',
      'pnpm-lock.yaml',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Tooling/config JavaScript: CommonJS config files are not product code and
    // legitimately reach `module`, `require` and `process`.
    files: ['apps/**/*.config.js', 'apps/**/babel.config.js', '**/*.config.cjs'],
    languageOptions: {
      globals: {
        module: 'writable',
        require: 'readonly',
        process: 'readonly',
        console: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
      },
    },
  },
  {
    files: ['tooling/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
      },
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['packages/core/src/**/*.test.ts', 'packages/core/src/test-support/**'],
    rules: {
      ...GUARDED_RULES,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/test-support/**', './test-support/*', '../test-support/*'],
              message: TEST_SUPPORT_MESSAGE,
            },
            {
              group: ['node:*'],
              message: CORE_IMPORT_MESSAGE,
            },
            {
              group: [
                'assert',
                'assert/*',
                'buffer',
                'child_process',
                'crypto',
                'dns',
                'events',
                'fs',
                'fs/*',
                'http',
                'http/*',
                'https',
                'https/*',
                'module',
                'net',
                'os',
                'path',
                'path/*',
                'process',
                'stream',
                'stream/*',
                'tls',
                'url',
                'util',
                'util/*',
                'worker_threads',
                'zlib',
              ],
              message: CORE_IMPORT_MESSAGE,
            },
            {
              group: [
                'react',
                'react/*',
                'react-dom',
                'react-dom/*',
                'react-native',
                'react-native/*',
                'expo',
                'expo/*',
                'expo-*',
                '@expo/*',
                'vite',
                'vite/*',
                '@vitejs/*',
                '@pi-mobile/web',
                '@pi-mobile/mobile',
              ],
              message: CORE_IMPORT_MESSAGE,
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...GUARDED_GLOBAL_ENTRIES,
        { name: 'process', message: CORE_GLOBAL_MESSAGE },
        { name: 'Buffer', message: CORE_GLOBAL_MESSAGE },
        { name: 'global', message: CORE_GLOBAL_MESSAGE },
        { name: '__dirname', message: CORE_GLOBAL_MESSAGE },
        { name: '__filename', message: CORE_GLOBAL_MESSAGE },
        { name: 'require', message: CORE_GLOBAL_MESSAGE },
        { name: 'module', message: CORE_GLOBAL_MESSAGE },
        { name: 'window', message: CORE_GLOBAL_MESSAGE },
        { name: 'document', message: CORE_GLOBAL_MESSAGE },
        { name: 'navigator', message: CORE_GLOBAL_MESSAGE },
        { name: 'location', message: CORE_GLOBAL_MESSAGE },
        { name: 'localStorage', message: CORE_GLOBAL_MESSAGE },
        { name: 'sessionStorage', message: CORE_GLOBAL_MESSAGE },
      ],
    },
  },
  {
    // Product TypeScript in every package and both shells: the guarded network
    // entry points stay refused whether reached directly, by property or by
    // static bracket. The import bans stay core-scoped; apps may import their
    // own runtime, never another workspace's source.
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/*/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.ts',
      '**/*.test.tsx',
      'packages/core/src/test-support/**',
      // Core keeps its own block below: its purity rules must not be replaced
      // by this narrower rule set.
      'packages/core/**',
    ],
    rules: {
      ...GUARDED_RULES,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/test-support/**', './test-support/*', '../test-support/*'],
              message: TEST_SUPPORT_MESSAGE,
            },
          ],
        },
      ],
    },
  },
);
