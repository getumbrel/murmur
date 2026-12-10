// npm run desktop:dist [-- electron-builder options]: packages desktop/app
// (npm run desktop:build) for this computer, or for what the options name
// (--mac --arm64, --win, --linux, --dir …). Installers land in desktop/release.
//
// Signing happens only with credentials in the environment (CSC_LINK / CSC_NAME
// for macOS; AZURE_TENANT_ID + AZURE_CLIENT_ID + AZURE_CLIENT_SECRET for Windows
// via Azure Trusted Signing, or WIN_CSC_LINK for a .pfx). A signed Mac build is
// notarized when the Apple API key or Apple Account variables are set too.
// Otherwise the build is unsigned (ad hoc on Apple silicon) and runs on this
// computer. Only a build made with MURMUR_UPDATES=1 looks for updates
// (docs/DESKTOP.md). Nothing is published unless the options say --publish.

import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const AZURE_SIGN_DEFAULTS = {
  endpoint: 'https://eus.codesigning.azure.net/',
  codeSigningAccountName: 'umbrelsigning',
  certificateProfileName: 'umbrelpublic',
  publisherName: 'Umbrel, Inc.',
}

const env = { ...process.env }
// CI passes secrets that may not exist as empty variables: treat those as unset.
for (const [key, value] of Object.entries(env)) if (/^(CSC_|WIN_CSC_|APPLE_|AZURE_)/.test(key) && !value) delete env[key]
const args = process.argv.slice(2)
if (!args.some((arg) => arg === '-p' || arg.startsWith('--publish'))) args.push('--publish', 'never')

const buildingWindows =
  args.includes('--win') ||
  args.includes('-w') ||
  (process.platform === 'win32' && !args.includes('--mac') && !args.includes('-m') && !args.includes('--linux') && !args.includes('-l'))

const azureAuth = [env.AZURE_TENANT_ID, env.AZURE_CLIENT_ID, env.AZURE_CLIENT_SECRET]
const azureSigning = buildingWindows && azureAuth.every(Boolean)
if (buildingWindows && azureAuth.some(Boolean) && !azureSigning) {
  console.error('Azure signing needs all three of AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET.')
  process.exit(1)
}
if (azureSigning) {
  // Attach win.azureSignOptions only when signing: if left in package.json,
  // electron-builder tries to invoke Azure Trusted Signing on unsigned builds too.
  args.push(
    `-c.win.azureSignOptions.endpoint=${env.AZURE_SIGN_ENDPOINT ?? AZURE_SIGN_DEFAULTS.endpoint}`,
    `-c.win.azureSignOptions.codeSigningAccountName=${env.AZURE_SIGN_ACCOUNT ?? AZURE_SIGN_DEFAULTS.codeSigningAccountName}`,
    `-c.win.azureSignOptions.certificateProfileName=${env.AZURE_SIGN_PROFILE ?? AZURE_SIGN_DEFAULTS.certificateProfileName}`,
    `-c.win.azureSignOptions.publisherName=${env.AZURE_SIGN_PUBLISHER ?? AZURE_SIGN_DEFAULTS.publisherName}`,
  )
}

if (!env.CSC_LINK && !env.CSC_NAME && !env.WIN_CSC_LINK && !azureSigning) {
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  // Nothing to notarize without a Developer ID signature.
  for (const key of Object.keys(env)) if (key.startsWith('APPLE_')) delete env[key]
  // Apple silicon only runs signed code: sign ad hoc, which needs the hardened runtime off.
  if (process.platform === 'darwin') args.push('-c.mac.identity=-', '-c.mac.hardenedRuntime=false')
}

const cli = createRequire(import.meta.url).resolve('electron-builder/cli.js')
const { status } = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env })
process.exit(status ?? 1)
