/**
 * Node entry point.
 *
 * Exports only the Node platform adapters. The neutral root entry never
 * imports this module, so the Web and mobile bundles can never pull
 * `node:sqlite`.
 */
export {
  createNodeSqliteDriver,
  NODE_SQLITE_MEMORY_PATH,
  NodeSqliteDriver,
} from './adapters/node-sqlite.js';
export {
  createNodeConnectionDriver,
  createNodeProviderCheckRuntime,
  type NodeDriverIncomingMessage,
  type NodeDriverRequest,
  type NodeDriverRequestOptions,
  type NodeDriverRuntime,
  type NodeProviderCheckRuntimeOptions,
  type NodeRequestFactory,
} from './transport/node-driver.js';
export {
  createNodePeerVerifier,
  type NodePeerRuntime,
  type NodePeerSocket,
} from './transport/node-peer.js';
export type { PeerVerifier } from './transport/peer.js';
export { createProtocolBinding, runTransportPipeline } from './transport/pipeline.js';
export {
  createProviderCheckTransport,
  createProviderListingTransport,
  createProviderMetadataTransport,
  type ProviderCheckAbortController,
  type ProviderCheckAbortSignal,
  type ProviderCheckFetch,
  type ProviderCheckRuntime,
  type ProviderCheckTimer,
  type ProviderCheckTimerHandle,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type ProviderModelListingTransport,
} from './transport/provider-check.js';
export type {
  ConnectionDriver,
  ProtocolBinding,
  TimerPort,
  TransportLimits,
  TransportPipelineOptions,
  TransportPipelineRequest,
  TransportTimeouts,
} from './transport/types.js';
