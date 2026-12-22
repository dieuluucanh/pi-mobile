import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outputs = ['packages/core/dist', 'packages/storage/dist', 'apps/web/dist'];

for (const output of outputs) {
  rmSync(join(root, output), { recursive: true, force: true });
}
