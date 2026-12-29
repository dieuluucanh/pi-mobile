/**
 * Secret-free default `config.json` export (F2 Step 16).
 *
 * The exported document is exactly the versioned catalog shape
 * `{ schemaVersion: 2, providers, models }`. Profiles are deliberately absent:
 * F2 has no profile store, the strict catalog schema refuses profile fields,
 * and a separate profile export would need its own versioned contract and
 * parser. Providers keep their canonical `baseUrl`, `api`, `allowLanHttp` and
 * header/option **references**; no secret value, vault envelope or secret row
 * can enter the document because none of them is part of the catalog type.
 *
 * The serialized text is scanned with the F0 export scanner before it is
 * returned. Any finding (or a scanner refusal) is a typed failure, never a
 * warning. A clean document is then round-tripped through
 * `parseConfigCatalogDocument`, so the bytes handed to a caller always parse
 * back as the same catalog contract.
 */
import type { ContractError } from '../contracts/errors.js';
import { parseConfigCatalogDocument } from '../contracts/parse.js';
import type { ConfigCatalog } from '../contracts/schema.js';
import {
  isCleanScanResult,
  scanExportText,
  type ScanRefusalCode,
  type ScanRuleId,
} from '../security/export-scan.js';

/** Fixed export file name used by the app call sites. */
export const CONFIG_EXPORT_FILENAME = 'config.json' as const;

/** Product document version, independent of every storage or Pi version. */
export const CONFIG_EXPORT_SCHEMA_VERSION = 2 as const;

/** Machine-stable export failure codes. Additions are deliberate API changes. */
export type ConfigExportErrorCode =
  | 'ConfigExportSecretDetected'
  | 'ConfigExportScanRefused'
  | 'ConfigExportInvalidCatalog'
  | 'ConfigExportSerializationFailed';

/**
 * One typed export failure.
 *
 * It carries only fixed tokens: a scanner rule/refusal code or a contract
 * error code. It never carries the matched text, a secret, a URL or raw parser
 * output, so it is safe to log or show.
 */
export interface ConfigExportError {
  readonly code: ConfigExportErrorCode;
  readonly ruleId?: ScanRuleId;
  readonly scanCode?: ScanRefusalCode;
  readonly contractCode?: ContractError['code'];
}

export interface ConfigExport {
  readonly filename: typeof CONFIG_EXPORT_FILENAME;
  /** The round-tripped, fully validated document. */
  readonly document: ConfigCatalog;
  readonly text: string;
  readonly bytes: Uint8Array;
}

export type ConfigExportResult =
  | { readonly ok: true; readonly value: ConfigExport }
  | { readonly ok: false; readonly error: ConfigExportError };

/**
 * Project a catalog onto the exact export shape.
 *
 * Only the three contract fields are copied, so a caller object that happens
 * to carry extra application state (for example `profiles`) cannot leak it
 * into the document.
 */
export function buildConfigExportDocument(catalog: ConfigCatalog): ConfigCatalog {
  return {
    schemaVersion: CONFIG_EXPORT_SCHEMA_VERSION,
    providers: catalog.providers.map((provider) => ({ ...provider })),
    models: catalog.models.map((model) => ({ ...model })),
  };
}

/** Portable UTF-8 encoder; core assumes no host `TextEncoder` or Buffer. */
function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/**
 * Serialize, scan and round-trip one catalog.
 *
 * Order matters: the scanner runs over the exact serialized text first, so a
 * fake-secret string in any free-form field is refused before parsing; the
 * contract parser then proves the emitted bytes are a valid catalog.
 */
export function exportConfigCatalog(catalog: ConfigCatalog): ConfigExportResult {
  const document = buildConfigExportDocument(catalog);

  let text: string;
  try {
    text = `${JSON.stringify(document, null, 2)}\n`;
  } catch {
    return { ok: false, error: { code: 'ConfigExportSerializationFailed' } };
  }

  const scan = scanExportText({ completeness: 'complete', text });
  if (!isCleanScanResult(scan)) {
    if (scan.ok) {
      const finding = scan.findings[0];
      return {
        ok: false,
        error: {
          code: 'ConfigExportSecretDetected',
          ...(finding === undefined ? {} : { ruleId: finding.ruleId }),
        },
      };
    }
    return {
      ok: false,
      error: { code: 'ConfigExportScanRefused', scanCode: scan.refusal.code },
    };
  }

  let parsedInput: unknown;
  try {
    parsedInput = JSON.parse(text);
  } catch {
    return { ok: false, error: { code: 'ConfigExportSerializationFailed' } };
  }
  const parsed = parseConfigCatalogDocument(parsedInput);
  if (!parsed.ok) {
    return {
      ok: false,
      error: { code: 'ConfigExportInvalidCatalog', contractCode: parsed.error.code },
    };
  }

  return {
    ok: true,
    value: {
      filename: CONFIG_EXPORT_FILENAME,
      document: parsed.value,
      text,
      bytes: encodeUtf8(text),
    },
  };
}
