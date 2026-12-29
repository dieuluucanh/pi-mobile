/**
 * Thin native archive-save adapter (plan step 21 / Entry 35).
 *
 * Uses only the already-approved `expo-file-system` 19.0.24 APIs:
 * `Directory.pickDirectoryAsync` on an explicit user save action, `list()` to
 * refuse an existing archive name, `Directory.createFile(name, 'application/zip')`
 * and `File.write(Uint8Array)` to write exactly the exported bytes. Existence
 * and size are read through the same `File` instance for post-write
 * verification. All cancellation, conflict, cleanup and filename-only status
 * decisions stay in the shared storage orchestration; this adapter never logs
 * or returns filesystem URIs.
 */
import { Directory, Paths } from 'expo-file-system';
import type {
  NativeArchiveSavePort,
  NativeSaveDirectoryPort,
  NativeSavedFilePort,
} from '@pi-mobile/storage';

export function createExpoNativeArchiveSavePort(): NativeArchiveSavePort {
  return {
    async pickDirectory(): Promise<NativeSaveDirectoryPort> {
      const directory = await Directory.pickDirectoryAsync();
      return {
        listNames(): readonly string[] {
          return directory.list().map((entry) => Paths.basename(entry.uri));
        },
        createFile(name: string, mimeType: string): NativeSavedFilePort {
          // Directory.createFile creates the new child with the explicit MIME
          // type (SAF on Android, scoped folder on iOS); write only adds bytes.
          const file = directory.createFile(name, mimeType);
          return {
            exists: () => file.exists,
            size: () => file.size,
            write: (bytes: Uint8Array) => {
              file.write(bytes);
            },
            delete: () => {
              if (file.exists) {
                file.delete();
              }
            },
          };
        },
      };
    },
  };
}
