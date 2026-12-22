/**
 * Storage-side default `config.json` export (F2 Step 16).
 *
 * The service reads only the encrypted provider catalog. Secret values live in
 * the separate provider-secret rows behind the vault, and this service never
 * receives, reads or serializes them: the catalog holds opaque `SecretRef`
 * values, which the core export keeps as references. A locked vault therefore
 * fails the catalog read (typed storage error) instead of falling back to any
 * plaintext.
 */
import {
  exportConfigCatalog,
  type ConfigCatalog,
  type ConfigExportResult,
} from '@pi-mobile/core';

import type { ProviderCatalogRepository } from '../ports.js';

/** The empty catalog exported before the first provider is configured. */
export const EMPTY_CONFIG_CATALOG: ConfigCatalog = Object.freeze({
  schemaVersion: 1,
  providers: [],
  models: [],
});

export interface ConfigExportServiceDependencies {
  readonly catalog: ProviderCatalogRepository;
}

export interface ConfigExportService {
  /**
   * Read the single global catalog and return its secret-free export. The
   * result is the same typed union as the core export: a scanner hit or an
   * invalid catalog is a refusal, never a partial document.
   */
  exportConfig(): Promise<ConfigExportResult>;
}

/** Compose the default export over the encrypted provider catalog. */
export function createConfigExportService(
  dependencies: ConfigExportServiceDependencies,
): ConfigExportService {
  const { catalog } = dependencies;

  return {
    async exportConfig(): Promise<ConfigExportResult> {
      const stored = await catalog.get();
      return exportConfigCatalog(stored?.catalog ?? EMPTY_CONFIG_CATALOG);
    },
  };
}
