/**
 * The one shared chat-readiness decision (family-chat task 1.1).
 *
 * Session creation, incognito creation, the model picker, the destination
 * indicator, the memory-context preview, Retry and Send must never disagree
 * about whether the chat can transmit, so they consult this single pure
 * resolver instead of each re-deriving a selection. It is the same decision
 * `resolveConfig` already makes — one effective provider/model pair from the
 * closed precedence chain — plus exactly two more checks:
 *
 * - the effective provider's own endpoint classification (deny = `blocked`,
 *   with LAN consent kept distinct), and
 * - a caller-injected credential-state probe (`secrets`). Core is pure: it
 *   never reads a vault or a clock. The shell that owns the vault supplies a
 *   synchronous answer for one provider; a deleted credential slot or an
 *   expired vault session yields `reconnect`.
 *
 * A saved reference that points at a deleted/unknown provider or model is
 * `reconnect`, never a silent fallback: this resolver never picks a different
 * provider on the user's behalf, and a proposed default (nothing was ever
 * selected) is reported with its provenance so no consumer can treat it as
 * more than a proposal. Results carry stable machine-readable reason codes
 * and no secret material: the only reference echoed back is the saved opaque
 * provider id a broken reference pointed at.
 *
 * No clock, no I/O, no host global.
 */

import {
  resolveConfig,
  type ConfigCatalog,
  type ModelDocument,
  type ProviderDocument,
  type ThinkingConfig,
  type WorkspaceDocument,
} from '../contracts/index.js';
import { classifyEndpoint } from '../endpoints/classify.js';
import type { MessageKey } from '../i18n/messages.js';
import type { ModelChoice } from '../providers/picker.js';
import type { TransportThinking } from '../transport/port.js';
import { resolveCapabilityThinking, resolveModelCapabilities } from '../providers/capabilities.js';

/** Effective chat target: the only provider record a send may use. */
export interface ChatTarget {
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  readonly thinking: TransportThinking;
  /** Canonical display origin: scheme, host and port only. */
  readonly origin: string;
}

export type ChatTargetRefusal = 'no-provider' | 'no-model' | 'config-invalid' | 'endpoint-denied';

export type ChatTargetResult =
  | { readonly ok: true; readonly target: ChatTarget }
  | { readonly ok: false; readonly reason: ChatTargetRefusal };

/** Where the effective model reference came from. */
export type ChatSelectionProvenance = 'session' | 'workspace' | 'proposed-default';

/**
 * Caller-supplied credential state for one provider.
 *
 * The probe is synchronous and caller-owned: core never resolves a
 * `SecretRef`. `credential-unavailable` means the saved credential slot is
 * gone or revoked; `session-ref-expired` means the vault session that held
 * it has expired. Both are reconnect states, never a reason to choose a
 * different provider.
 */
export type ChatCredentialState =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly reason:
        | 'credential-unavailable'
        | 'session-ref-expired'
        | 'credential-pending'
        | 'credential-failed';
    };

export type ChatSecretProbe = (provider: ProviderDocument) => ChatCredentialState;

export interface ResolveChatReadinessInput {
  readonly workspace: WorkspaceDocument;
  readonly catalog: ConfigCatalog;
  /** Active project whose defaults overlay the workspace layer. */
  readonly projectId?: string;
  /** Session-level choice; replaces the workspace selection as a unit. */
  readonly sessionChoice?: ModelChoice | null;
  /** Optional thinking override recovered separately from Pi entries. */
  readonly sessionThinking?: ThinkingConfig | null;
  /** Optional credential probe, consulted only once a target would be ready. */
  readonly secrets?: ChatSecretProbe | null;
}

/** `ResolveChatTargetInput` is the same envelope without the probe. */
export type ResolveChatTargetInput = ResolveChatReadinessInput;

export interface ChatReadinessReady {
  readonly state: 'ready';
  readonly reason: null;
  readonly action: null;
  readonly target: ChatTarget;
  /** Provenance of the effective pair; a proposed default stays labeled. */
  readonly selection: ChatSelectionProvenance;
}

export interface ChatReadinessNeedsProvider {
  readonly state: 'needs-provider';
  /** Nothing usable is configured at all. */
  readonly reason: 'no-provider' | 'no-model';
  readonly action: 'choose-provider';
  readonly target: null;
}

export interface ChatReadinessReconnect {
  readonly state: 'reconnect';
  /**
   * - `provider-deleted` / `model-deleted`: a saved reference points at a
   *   provider/model the catalog no longer has.
   * - `credential-unavailable` / `session-ref-expired`: the probe says the
   *   saved credential (or the vault session holding it) is gone.
   * - `selection-invalid`: the saved combination cannot resolve as a unit.
   */
  readonly reason:
    | 'provider-deleted'
    | 'model-deleted'
    | 'credential-unavailable'
    | 'session-ref-expired'
    | 'credential-pending'
    | 'credential-failed'
    | 'selection-invalid';
  readonly action: 'reconnect';
  /** Saved opaque provider id the broken reference pointed at, or `null`. */
  readonly providerId: string | null;
  readonly target: null;
}

export interface ChatReadinessBlocked {
  readonly state: 'blocked';
  /** Endpoint policy denial; LAN consent kept distinct. */
  readonly reason: 'endpoint-denied' | 'lan-consent-required';
  readonly action: 'review-destination' | 'grant-lan-consent';
  readonly target: null;
}

export type ChatReadiness =
  ChatReadinessReady | ChatReadinessNeedsProvider | ChatReadinessReconnect | ChatReadinessBlocked;

function hasProvider(catalog: ConfigCatalog, providerId: string): boolean {
  return catalog.providers.some((provider) => provider.id === providerId);
}

function hasModel(catalog: ConfigCatalog, providerId: string, modelId: string): boolean {
  return catalog.models.some((model) => model.provider === providerId && model.id === modelId);
}

/**
 * Decide whether one chat may transmit, with one effective selection.
 *
 * Order: saved-reference integrity first (a broken reference is `reconnect`
 * and never a fallback), then the F0 precedence chain through `resolveConfig`
 * exactly as the target resolver always used, then the effective provider's
 * own endpoint classification, then the caller's credential probe.
 */
export function resolveChatReadiness(input: ResolveChatReadinessInput): ChatReadiness {
  const { workspace, catalog } = input;
  const sessionChoice = input.sessionChoice ?? null;

  if (catalog.providers.length === 0) {
    return {
      state: 'needs-provider',
      reason: 'no-provider',
      action: 'choose-provider',
      target: null,
    };
  }
  if (catalog.models.length === 0) {
    return { state: 'needs-provider', reason: 'no-model', action: 'choose-provider', target: null };
  }

  // A saved reference is validated where it is, never remapped or dropped.
  const workspaceProvider: string | null = workspace.provider ?? null;
  const savedProviderId: string | null =
    sessionChoice !== null ? sessionChoice.provider : workspaceProvider;
  if (savedProviderId !== null && !hasProvider(catalog, savedProviderId)) {
    return {
      state: 'reconnect',
      reason: 'provider-deleted',
      action: 'reconnect',
      providerId: savedProviderId,
      target: null,
    };
  }
  const savedModelRef =
    sessionChoice !== null
      ? { provider: sessionChoice.provider, model: sessionChoice.model }
      : (workspace.model ?? null);
  if (savedModelRef !== null) {
    if (!hasProvider(catalog, savedModelRef.provider)) {
      return {
        state: 'reconnect',
        reason: 'provider-deleted',
        action: 'reconnect',
        providerId: savedModelRef.provider,
        target: null,
      };
    }
    if (!hasModel(catalog, savedModelRef.provider, savedModelRef.model)) {
      return {
        state: 'reconnect',
        reason: 'model-deleted',
        action: 'reconnect',
        providerId: savedModelRef.provider,
        target: null,
      };
    }
  }

  // Same session-layer defaults the target resolver always applied: a chat
  // with no selection gets the first declared pair as a PROPOSAL, labeled as
  // such by the provenance below. Nothing is persisted.
  const firstProvider = catalog.providers[0] as ProviderDocument;
  const selectedProviderId = workspace.provider ?? firstProvider.id;
  const firstModel =
    catalog.models.find((model) => model.provider === selectedProviderId) ??
    (catalog.models[0] as ModelDocument);
  const session: {
    schemaVersion: 2;
    provider?: string;
    model?: { provider: string; model: string };
    thinking?: ThinkingConfig;
  } = { schemaVersion: 2 };
  if (workspace.provider === null || workspace.provider === undefined) {
    session.provider = selectedProviderId;
  }
  if (workspace.model === null || workspace.model === undefined) {
    session.model = { provider: firstModel.provider, model: firstModel.id };
  }
  if (sessionChoice !== null) {
    session.provider = sessionChoice.provider;
    session.model = { provider: sessionChoice.provider, model: sessionChoice.model };
    if (sessionChoice.thinking !== undefined) {
      session.thinking = sessionChoice.thinking;
    }
  }
  if (input.sessionThinking !== undefined && input.sessionThinking !== null) {
    session.thinking = input.sessionThinking;
  }

  const resolved = resolveConfig({
    workspace,
    catalog,
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    session,
  });
  if (!resolved.ok || resolved.value.provider === null || resolved.value.model === null) {
    // A reference that exists but cannot resolve as a unit (incompatible
    // provider/model combination) is a reconnect for the saved provider.
    return {
      state: 'reconnect',
      reason: 'selection-invalid',
      action: 'reconnect',
      providerId: savedProviderId ?? savedModelRef?.provider ?? null,
      target: null,
    };
  }

  const provider = resolved.value.provider;
  const model = resolved.value.model;
  const classified = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  if (classified.decision !== 'allow' || classified.origin === null) {
    if (classified.lanConsent === 'required') {
      return {
        state: 'blocked',
        reason: 'lan-consent-required',
        action: 'grant-lan-consent',
        target: null,
      };
    }
    return {
      state: 'blocked',
      reason: 'endpoint-denied',
      action: 'review-destination',
      target: null,
    };
  }

  if (input.secrets !== undefined && input.secrets !== null) {
    const credential = input.secrets(provider);
    if (!credential.available) {
      return {
        state: 'reconnect',
        reason: credential.reason,
        action: 'reconnect',
        providerId: provider.id,
        target: null,
      };
    }
  }

  const capabilities = resolveModelCapabilities(provider, model);
  const thinking = resolved.value.thinking;
  const thinkingRequest: ThinkingConfig =
    thinking.enabled && thinking.level !== null
      ? { enabled: true, level: thinking.level }
      : { enabled: false };
  const resolvedThinking = resolveCapabilityThinking(capabilities, thinkingRequest);
  const targetThinking: TransportThinking = {
    enabled: resolvedThinking.enabled,
    ...(resolvedThinking.mode === 'off'
      ? {
          mode: 'off' as const,
          ...(resolvedThinking.level === undefined ? {} : { level: resolvedThinking.level }),
        }
      : resolvedThinking.mode === 'enabled' && resolvedThinking.level !== undefined
        ? { level: resolvedThinking.level }
        : {}),
    ...(resolvedThinking.invalid ? { invalid: true } : {}),
  };
  const provenance: ChatSelectionProvenance =
    sessionChoice !== null
      ? 'session'
      : workspace.model !== null && workspace.model !== undefined
        ? 'workspace'
        : 'proposed-default';

  return {
    state: 'ready',
    reason: null,
    action: null,
    target: Object.freeze({
      provider,
      model,
      thinking: Object.freeze(targetThinking),
      origin: classified.origin,
    }),
    selection: provenance,
  };
}

/**
 * The legacy target-result view of the shared readiness decision.
 *
 * Kept as the compatibility mapping every existing consumer already used:
 * `needs-provider` keeps its own reasons, `blocked` maps to
 * `endpoint-denied`, and `reconnect` to `config-invalid`. New consumers
 * should call `resolveChatReadiness` for the specific reconnect/blocked
 * action instead.
 */
export function resolveChatTarget(input: ResolveChatTargetInput): ChatTargetResult {
  const readiness = resolveChatReadiness(input);
  switch (readiness.state) {
    case 'ready':
      return { ok: true, target: readiness.target };
    case 'needs-provider':
      return { ok: false, reason: readiness.reason };
    case 'blocked':
      return { ok: false, reason: 'endpoint-denied' };
    case 'reconnect':
      return { ok: false, reason: 'config-invalid' };
    default: {
      const exhaustive: never = readiness;
      throw new Error(`unknown readiness state: ${String(exhaustive)}`);
    }
  }
}

/**
 * Catalog key for a non-ready readiness result. `null` means nothing to show.
 *
 * Each refusal names the specific user action: choose a provider, reconnect
 * the saved provider/key, turn on the endpoint's own LAN consent, or review
 * the destination. No provider text or secret material is ever echoed.
 */
export function chatReadinessNoticeKey(readiness: ChatReadiness): MessageKey | null {
  switch (readiness.state) {
    case 'ready':
      return null;
    case 'needs-provider':
      return readiness.reason === 'no-provider' ? 'chat.noProviderNotice' : 'chat.noModelNotice';
    case 'reconnect':
      switch (readiness.reason) {
        case 'credential-pending':
          return 'chat.credentialPendingNotice';
        case 'credential-failed':
          return 'chat.credentialFailedNotice';
        case 'credential-unavailable':
        case 'session-ref-expired':
          return 'chat.disconnectedNotice';
        default:
          return 'chat.reconnectNotice';
      }
    case 'blocked':
      return readiness.reason === 'lan-consent-required'
        ? 'chat.lanConsentNotice'
        : 'chat.destinationBlockedNotice';
    default: {
      const exhaustive: never = readiness;
      throw new Error(`unknown readiness state: ${String(exhaustive)}`);
    }
  }
}
