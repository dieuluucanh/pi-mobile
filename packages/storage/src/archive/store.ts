/**
 * Structural store surface composed by the archive services.
 *
 * Both SQLite and IndexedDB stores satisfy it: workspace/session/memory
 * repositories on the store itself, provider catalog and attachment
 * repositories as properties, and the atomic `commitImport` transaction.
 */
import type {
  AttachmentRepository,
  MemoryRepository,
  ProviderCatalogRepository,
  SessionRepository,
  WorkspaceImportRepository,
  WorkspaceRepository,
} from '../ports.js';

export interface ArchiveStore
  extends WorkspaceRepository, SessionRepository, MemoryRepository, WorkspaceImportRepository {
  readonly providerCatalog: ProviderCatalogRepository;
  readonly attachments: AttachmentRepository;
}
