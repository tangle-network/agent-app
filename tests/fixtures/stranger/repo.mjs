// Makes the small app's own repository, as a builder hands one over: node repo.mjs <new folder> [flaw]
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function repo(folder, flaw = '') {
  mkdirSync(folder, { recursive: true })
  for (const name of ['app.mjs', 'peek.mjs', 'start.sh']) cpSync(fileURLToPath(new URL(name, import.meta.url)), join(folder, name))
  if (flaw === 'dead') writeFileSync(join(folder, 'start.sh'), '#!/bin/bash\nexit 1\n')
  else if (flaw) writeFileSync(join(folder, 'start.sh'), `#!/bin/bash\nexport FLAW=${flaw} REVISION=$(git rev-parse HEAD)\nexec node app.mjs\n`)
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=builder', '-c', 'user.email=builder@example.test', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'ignore' })
  git('init', '-q', '--template=')
  git('add', '-A')
  git('commit', '-qm', 'The app')
  return folder
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(repo(process.argv[2], process.argv[3]))
