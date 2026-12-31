/** Settings, About: version, updates and technical details. */
import { frozenPreview, type PetBridge, type PetConfigShape, type UpdateCheckResult } from './shared'

const RUN_MODES: Record<string, string> = { packaged: 'Installed app', git: 'Source code with Git', source: 'Source code without Git' }

export function setupAbout(bridge: PetBridge): { showLook(config: PetConfigShape): void } {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const checkButton = element<HTMLButtonElement>('check-updates-btn')
  const installButton = element<HTMLButtonElement>('install-update-btn')
  const card = element('update-details-card')
  const progress = element('update-progress-wrap')
  const progressFill = element('update-progress-fill')
  const progressText = element('update-progress-text')
  let found: UpdateCheckResult | null = null
  let look = ''

  function status(state: 'idle' | 'busy' | 'ok' | 'alert' | 'err', text: string) {
    element('update-indicator').className = `update-indicator ${state}`
    element('update-status-text').textContent = text
  }

  function showCard(title: string, notes: string, date = '') {
    element('update-card-title').textContent = title
    element('update-card-date').textContent = date
    element('update-card-notes').textContent = notes
    card.classList.remove('hidden')
  }

  function show(res: UpdateCheckResult) {
    installButton.disabled = false
    installButton.title = ''
    installButton.textContent = 'Install update'
    if (res.mode === 'source') {
      status('idle', 'This copy cannot update itself.')
      showCard('Update by hand', res.releaseNotes || 'Get the project again with Git: https://github.com/Mailo037/bloub.git')
      installButton.disabled = true
      return
    }
    if (res.mode === 'git') {
      installButton.textContent = 'Get the code and restart'
      if (!res.updateAvailable) {
        status('ok', res.gitDirty ? 'You have the newest code, plus your own changes.' : 'You have the newest code.')
        return
      }
      status('alert', 'There is newer code.')
      installButton.disabled = !!res.gitDirty
      installButton.title = res.gitDirty ? 'Commit or stash your own changes first' : ''
      showCard(`Branch ${res.gitBranch ?? 'HEAD'}`, res.releaseNotes || `${res.gitBehind} commits behind.`)
      return
    }
    if (!res.updateAvailable) {
      status('ok', 'You have the newest version.')
      return
    }
    status('alert', `Version ${res.latestVersion} is here.`)
    showCard(res.releaseName || `Bloub ${res.latestVersion}`, res.releaseNotes || 'Fixes and improvements.',
      res.publishedAt ? new Date(res.publishedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '')
  }

  checkButton.addEventListener('click', async () => {
    checkButton.disabled = true
    status('busy', 'Looking for a new version…')
    card.classList.add('hidden')
    progress.classList.add('hidden')
    try {
      found = await bridge.checkForUpdates?.() ?? null
      if (!found || found.ok === false) throw new Error(found?.error)
      show(found)
    } catch {
      status('err', 'That did not work. Are you online?')
    } finally {
      setTimeout(() => { checkButton.disabled = false }, 600)
    }
  })

  installButton.addEventListener('click', async () => {
    installButton.disabled = true
    status('busy', 'Getting the update…')
    progressFill.style.width = '0%'
    progressText.textContent = 'Starting…'
    progress.classList.remove('hidden')
    try {
      const res = await bridge.installUpdate?.({ downloadUrl: found?.downloadUrl })
      if (!res?.ok) throw new Error(res?.error)
      status('ok', 'The update is ready.')
      progressFill.style.width = '100%'
      progressText.textContent = 'Done'
    } catch (error) {
      const reason = (error instanceof Error && error.message) || 'The update did not work.'
      status('err', reason)
      progress.classList.add('hidden')
    } finally {
      installButton.disabled = false
    }
  })

  bridge.onUpdateProgress?.(({ percent, status: text }) => {
    progress.classList.remove('hidden')
    progressFill.style.width = `${percent}%`
    progressText.textContent = text
  })

  element('view-release-btn').addEventListener('click', () => {
    if (found?.htmlUrl) void bridge.openExternal?.(found.htmlUrl)
  })

  void bridge.getAppSpecs?.()?.then((specs) => {
    const values: Record<string, string> = {
      'about-app-version': specs.appVersion ? `Version ${specs.appVersion}` : '',
      'spec-run-mode': `${RUN_MODES[specs.runMode] ?? specs.runMode}${specs.gitRoot ? `, ${specs.gitRoot}` : ''}`,
      'spec-os': `${specs.osName} (${specs.osRelease})`,
      'spec-arch': specs.arch,
      'spec-mem': `${specs.processMemory} of ${specs.totalMemory}`,
      'spec-electron': specs.electronVersion,
      'spec-chrome': specs.chromeVersion,
      'spec-node': specs.nodeVersion,
      'spec-v8': specs.v8Version,
      'update-mode-line': specs.runMode === 'git' ? 'You run Bloub from its source code. An update gets the newest code.' : ''
    }
    for (const [id, value] of Object.entries(values)) element(id).textContent = value
  })

  return {
    showLook({ shape, color, expression }) {
      const key = `${shape} ${color} ${expression}`
      if (key === look) return
      look = key
      element('about-avatar-preview').replaceChildren(frozenPreview(44, { shapeId: shape, colorId: color, expressionId: expression }))
    }
  }
}
