import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests create real databases and hash passwords with argon2.
    testTimeout: 30_000,
    hookTimeout: 90_000,
    fileParallelism: false,
  },
});
