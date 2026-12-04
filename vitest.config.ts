import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['server/test/**/*.test.ts', 'test/fake-ha/test/**/*.test.ts', 'test/fake-jellyfin/test/**/*.test.ts'],
    testTimeout: 10000,
    env: { JAMFIN_LOG_LEVEL: 'error' },
  },
});
