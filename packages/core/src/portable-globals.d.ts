/**
 * Narrow, package-local declaration of the portable WHATWG globals used by
 * `@pi-mobile/core`.
 *
 * Core compilation intentionally enables only the ES2022 library and no
 * ambient type packages (`types: []`). This keeps DOM and Node typings out of
 * the package surface while still letting portable code use WHATWG `URL`.
 * Extend this file one member at a time when a new portable global is needed.
 */
declare class URL {
  constructor(input: string);
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
}
