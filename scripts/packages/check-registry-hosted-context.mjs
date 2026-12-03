// The API image is built from a git archive of an explicit path list (REGISTRY_HOSTED_CONTEXT), not the
// checkout: a file the Dockerfile copies from the build stage's workspace but the list omits only fails at
// deploy. This fails the analysis gate instead. Build outputs under target/ are produced inside the image.
// usage: node scripts/packages/check-registry-hosted-context.mjs <Dockerfile> <context path...>
import { readFileSync } from 'node:fs'

const [dockerfile, ...context] = process.argv.slice(2)
if (!dockerfile || context.length === 0) {
  console.error('usage: node scripts/packages/check-registry-hosted-context.mjs <Dockerfile> <context path...>')
  process.exit(2)
}
const copied = [...readFileSync(dockerfile, 'utf8').matchAll(/\/workspace\/(\S+)/g)].map(([, path]) => path)
  .filter(path => !path.startsWith('target/'))
const archived = path => context.some(root => path === root || path.startsWith(`${root}/`))
const missing = [...new Set(copied)].filter(path => !archived(path))
for (const path of missing) console.error(`${dockerfile} copies ${path}, which REGISTRY_HOSTED_CONTEXT never archives.`)
if (copied.length === 0) console.error(`${dockerfile} copies nothing from the workspace; the check reads the wrong file.`)
process.exit(missing.length > 0 || copied.length === 0 ? 1 : 0)
