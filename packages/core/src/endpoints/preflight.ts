import type { ResolvedConfig } from '../contracts/config.js';
import { contractError, type ContractResult } from '../contracts/errors.js';
import { classifyEndpoint, type EndpointClassification } from './classify.js';

/**
 * Provider endpoint preflight (F0 Step 6).
 *
 * Classifies exactly the effective provider record produced by `resolveConfig`:
 * its own `baseUrl` paired with its own `allowLanHttp` value. That is the only
 * supported input surface. Immutable-layer precedence never overrides a whole
 * provider record, `baseUrl` or LAN consent, so a raw workspace/global/
 * use-case/session layer cannot inject a different URL or grant consent; the
 * caller must not reconstruct the pair from anywhere else, and consent from
 * one provider record must never be applied to another (including fallbacks).
 *
 * The result describes policy only. An `allow` decision is not authorization
 * to connect: F2 owns fresh consent on endpoint edits, redirect and
 * connected-peer enforcement and fail-closed behavior when verification
 * cannot run.
 */
export interface ProviderEndpointPreflight {
  readonly providerId: string;
  readonly endpoint: EndpointClassification;
}

/**
 * Run the offline preflight for the selected provider.
 *
 * Returns a typed contract refusal at `/provider` when no effective provider
 * is selected; there is no endpoint to classify in that state.
 */
export function preflightProviderEndpoint(
  config: ResolvedConfig,
): ContractResult<ProviderEndpointPreflight> {
  const provider = config.provider;
  if (provider === null) {
    return {
      ok: false,
      error: contractError('UnknownProviderId', ['provider'], 'missing-reference'),
    };
  }
  // Read the pair from one record only. `allowLanHttp` is already a validated
  // boolean on a parsed provider document, but the classifier treats anything
  // other than the literal `true` as omitted, so a hostile raw object cannot
  // upgrade itself.
  const endpoint = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp,
  });
  return { ok: true, value: { providerId: provider.id, endpoint } };
}
