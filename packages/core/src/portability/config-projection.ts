/**
 * Versioned portable `config/model-profile.json` projection.
 *
 * The projection is read-only archive material: it wraps the secret-free
 * config catalog export plus validated profile records. A newer projection
 * version, an invalid catalog/profile or a duplicate profile id is refused
 * closed. Import strips every credential slot and LAN consent before anything
 * can be staged.
 */
import { buildConfigExportDocument } from '../config/export.js';
import { parseConfigCatalogDocument, parseProfileDocument } from '../contracts/parse.js';
import type { ConfigCatalog, ProfileDocument } from '../contracts/schema.js';
import {
  portabilityErrorFromContract,
  portabilityFailure,
  type ArchiveConfigProjectionFile,
  type PortabilityResult,
} from './types.js';

export interface ArchiveConfigProjection {
  readonly catalog: ConfigCatalog;
  readonly profiles: readonly ProfileDocument[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Build the deterministic archive projection from validated records. */
export function buildArchiveConfigProjection(
  catalog: ConfigCatalog,
  profiles: readonly ProfileDocument[] = [],
): ArchiveConfigProjectionFile {
  return {
    schemaVersion: 1,
    catalog: buildConfigExportDocument(catalog),
    profiles: profiles.map((profile) => ({ ...profile })),
  };
}

/** Parse and close-validate the archive config projection. */
export function parseArchiveConfigProjection(
  input: unknown,
): PortabilityResult<ArchiveConfigProjection> {
  if (!isRecord(input)) {
    return portabilityFailure('invalid-document', { detail: 'config-projection-shape' });
  }
  const version = input['schemaVersion'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return portabilityFailure('invalid-document', { detail: 'config-projection-version' });
  }
  if (version > 1) {
    return portabilityFailure('unsupported-version', { path: 'config/model-profile.json' });
  }
  for (const key of Object.keys(input)) {
    if (key !== 'schemaVersion' && key !== 'catalog' && key !== 'profiles') {
      return portabilityFailure('invalid-document', { detail: 'config-projection-field' });
    }
  }
  const catalogResult = parseConfigCatalogDocument(input['catalog']);
  if (!catalogResult.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', catalogResult.error),
    };
  }
  const rawProfiles = input['profiles'];
  if (!Array.isArray(rawProfiles)) {
    return portabilityFailure('invalid-document', { detail: 'config-projection-profiles' });
  }
  const profiles: ProfileDocument[] = [];
  const seen = new Set<string>();
  for (const raw of rawProfiles) {
    const parsed = parseProfileDocument(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        error: portabilityErrorFromContract('invalid-document', parsed.error),
      };
    }
    if (seen.has(parsed.value.profile_id)) {
      return portabilityFailure('duplicate-ids', { detail: 'profile' });
    }
    seen.add(parsed.value.profile_id);
    profiles.push(parsed.value);
  }
  return {
    ok: true,
    value: { catalog: catalogResult.value, profiles },
  };
}
