/**
 * Prints a proof's files into the log of a gate that keeps no files, as
 * `@@FILE <name> <part> <base64>` lines.
 *
 *   node scripts/proof/print-files.mjs <folder> [pattern]
 */
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const [folder, pattern = '.'] = process.argv.slice(2)
for (const name of (await readdir(folder)).filter(name => new RegExp(pattern).test(name)).sort()) {
  const text = (await readFile(path.join(folder, name))).toString('base64')
  for (let part = 0; part * 4_000 < text.length; part++) console.log(`@@FILE ${name} ${part} ${text.slice(part * 4_000, (part + 1) * 4_000)}`)
}
