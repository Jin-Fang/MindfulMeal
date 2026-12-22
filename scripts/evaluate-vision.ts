import { readFile } from 'node:fs/promises'
import { evaluate } from '../src/vision/evaluation.ts'
import type { Dataset } from '../src/vision/evaluation'

const filename = process.argv[2]
if (!filename) {
  console.log(JSON.stringify({ status: 'NOT RUN', reason: 'No frozen dataset supplied' }, null, 2))
} else {
  const dataset: Dataset = JSON.parse(await readFile(filename, 'utf8'))
  console.log(JSON.stringify(evaluate(dataset), null, 2))
}
