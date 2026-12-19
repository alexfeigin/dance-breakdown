import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Relative base so the built app works from any static host or sub-path.
  base: './',
  plugins: [vue()],
  test: {
    environment: 'node',
  },
})
