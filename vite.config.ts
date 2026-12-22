import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const keyPath = process.env.VISION_HTTPS_KEY
const certPath = process.env.VISION_HTTPS_CERT
if (Boolean(keyPath) !== Boolean(certPath)) {
  throw new Error('Set both VISION_HTTPS_KEY and VISION_HTTPS_CERT')
}
const https = keyPath && certPath
  ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
  : undefined

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { https },
  preview: { https },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
