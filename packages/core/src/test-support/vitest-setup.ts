/**
 * Vitest pre-import setup.
 *
 * Runs before any core test module is evaluated, so a guarded network API is
 * already throwing when a module's own top-level code executes.
 */

import { installNetworkSentinel } from './network-sentinel.js';

installNetworkSentinel();
