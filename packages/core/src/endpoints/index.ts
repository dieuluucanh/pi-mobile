/**
 * Offline endpoint classification and provider preflight (F0 Step 6).
 *
 * See `classify.ts` for the ordered kind table, the literal range policy and
 * the rule that the only displayable URL is the canonical origin. See
 * `preflight.ts` for how the effective provider record's URL and LAN consent
 * are paired.
 */
export {
  classifyEndpoint,
  type ClassifyEndpointOptions,
  type EndpointClassification,
  type EndpointDecision,
  type EndpointKind,
  type EndpointLanConsent,
  type EndpointReason,
  type EndpointWarning,
} from './classify.js';

export { preflightProviderEndpoint, type ProviderEndpointPreflight } from './preflight.js';
