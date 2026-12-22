/* global AbortSignal, fetch */
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

const publicDirectory = fileURLToPath(new URL('../public/vision/', import.meta.url))
const dependency = fileURLToPath(new URL('../node_modules/@mediapipe/tasks-vision/', import.meta.url))
const manifestText = await readFile(new URL('../src/vision/asset-manifest.json', import.meta.url), 'utf8')
const manifest = JSON.parse(manifestText)

function matches(bytes, asset) {
  return bytes?.length === asset.size && createHash('sha256').update(bytes).digest('hex') === asset.sha256
}

async function prepare(target, asset, load) {
  const existing = await readFile(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (matches(existing, asset)) return

  const bytes = await load()
  if (!matches(bytes, asset)) throw new Error(`Size or SHA-256 mismatch for ${target}`)
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, bytes)
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

const { version } = JSON.parse(await readFile(join(dependency, 'package.json'), 'utf8'))
if (version !== manifest.runtime.version) {
  throw new Error(`MediaPipe version mismatch: installed ${version}, manifest ${manifest.runtime.version}`)
}

await Promise.all([
  ...manifest.runtime.files.map((asset) => prepare(
    join(publicDirectory, manifest.runtime.directory, asset.name), asset,
    () => readFile(join(dependency, 'wasm', asset.name)),
  )),
  ...Object.values(manifest.models).map((asset) => prepare(
    join(publicDirectory, asset.path), asset, async () => {
      const response = await fetch(asset.source, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`Model download failed (${response.status}): ${asset.source}`)
      return Buffer.from(await response.arrayBuffer())
    },
  )),
])
await writeFile(join(publicDirectory, 'manifest.json'), manifestText)
