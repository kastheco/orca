#!/usr/bin/env node
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

function readFlag(name) {
  const index = process.argv.indexOf(name)
  return index !== -1 ? process.argv[index + 1] : undefined
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

const artifact = path.resolve(readFlag('--artifact') ?? 'dist/orca-linux.AppImage')
const version = readFlag('--version')
const stageRoot = path.resolve(
  readFlag('--stage-root') ?? path.join(homedir(), '.local', 'opt', 'orca-kastheco')
)

if (!version || !/^\d+\.\d+\.\d+-kas\.\d+$/.test(version)) {
  throw new Error('--version must look like 1.4.186-kas.1')
}
if (!existsSync(artifact) || !statSync(artifact).isFile()) {
  throw new Error(`AppImage not found: ${artifact}`)
}

const releaseDir = path.join(stageRoot, 'releases', version)
if (existsSync(releaseDir)) {
  throw new Error(`Staged release already exists: ${releaseDir}`)
}
mkdirSync(releaseDir, { recursive: true })

const stagedArtifact = path.join(releaseDir, 'orca-linux.AppImage')
copyFileSync(artifact, stagedArtifact)
chmodSync(stagedArtifact, 0o755)
execFileSync(stagedArtifact, ['--appimage-extract'], { cwd: releaseDir, stdio: 'ignore' })
renameSync(path.join(releaseDir, 'squashfs-root'), path.join(releaseDir, 'app'))

const appRun = path.join(releaseDir, 'app', 'AppRun')
const cli = path.join(releaseDir, 'app', 'resources', 'bin', 'orca-ide')
for (const requiredPath of [appRun, cli]) {
  if (!existsSync(requiredPath)) {
    throw new Error(`Staged AppImage is missing ${requiredPath}`)
  }
}

const launcher = path.join(releaseDir, 'launch-isolated')
writeFileSync(
  launcher,
  `#!/usr/bin/env bash
set -euo pipefail
release_dir="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
export ORCA_PACKAGED_APP_NAME='Orca Kastheco Staged'
export ORCA_PACKAGED_APP_USER_MODEL_ID='co.kasthe.orca.staged'
export ORCA_PACKAGED_USER_DATA_PATH="$HOME/.config/orca-kastheco-staged"
export ORCA_USER_DATA_PATH="$ORCA_PACKAGED_USER_DATA_PATH"
export ORCA_CLI_COMMAND="$release_dir/app/resources/bin/orca-ide"
export ORCA_CLI_INSTALL_PATH="$HOME/.local/bin/orca-kastheco-staged"
exec "$release_dir/app/AppRun" --ozone-platform=wayland "$@"
`,
  'utf8'
)
chmodSync(launcher, 0o755)

const manifest = {
  version,
  distribution: 'kastheco/orca',
  appId: 'co.kasthe.orca',
  artifact: path.basename(stagedArtifact),
  artifactSha256: sha256(stagedArtifact),
  stagedAt: new Date().toISOString(),
  activationState: 'staged-only',
  launcher,
  cli
}
writeFileSync(
  path.join(releaseDir, 'stage-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`
)
console.log(JSON.stringify(manifest, null, 2))
