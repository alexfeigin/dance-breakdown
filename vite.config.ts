import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Relative base so the built app works from any static host or sub-path.
  base: './',
  plugins: [vue()],
  test: {
    environment: 'node',
    // Browser specs (e2e/) and local experiments stay out of the unit suite.
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    // Read by `npm run coverage`, which adds what the browser tests run.
    coverage: {
      include: ['src/**/*.{ts,vue}', 'scripts/**/*.mjs'],
      exclude: ['**/__tests__/**', '**/*.test.*', '**/*.d.ts'],
      reporter: ['json'],
    },
  },
})
