import { defineConfig, devices } from '@playwright/test'

// A dedicated port and build: never reuse a development server that may have
// loaded real Drive settings. The client ID is a placeholder; e2e/fakeGoogle.ts
// stands in for Google sign-in and the Drive API.
const port = 4791

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'narrow', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `vite build --outDir .e2e-dist --emptyOutDir${process.env.COVERAGE_RAW ? ' --sourcemap' : ''} && vite preview --outDir .e2e-dist --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    env: { VITE_DRIVE_CLIENT: 'e2e-placeholder-client', VITE_DRIVE_KEY: 'fake', VITE_DRIVE_PROJECT: 'fake' },
  },
})
