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
  readonly href: string;
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
}

/**
 * The transport receives an abort signal from its caller; it never constructs
 * an `AbortController`. Only the members the port reads and subscribes to are
 * declared, and only for the `'abort'` event.
 */
declare class AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(
    type: 'abort',
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}
