// The installer of the Tauri version, made by the same tool as the one people know.
// For now it has its own name, so that it goes next to the Electron version and not over it.
const { build } = require('../package.json')

module.exports = {
  appId: `${build.appId}.tauri`,
  productName: 'Bloub Tauri',
  directories: { output: 'release-tauri', buildResources: 'electron/assets' },
  win: { icon: 'electron/assets/bloub.ico', target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: { ...build.nsis, shortcutName: 'Bloub Tauri', artifactName: 'Bloub Tauri Setup ${version}.${ext}', differentialPackage: false, packElevateHelper: false },
  publish: null
}
