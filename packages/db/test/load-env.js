// Vitest setup: load the root .env (if present) so DATABASE_ADMIN_URL reaches the integration tests.
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch {
  // No .env file: fine in CI, where variables come from the workflow.
}
