// Non-secret provider/model preferences. Model IDs are scoped to an endpoint + protocol.
const { trustedProvider } = require('../credentials.cjs')
const PRESETS = [
  { baseUrl: 'https://api.openai.com/v1', protocol: 'openai-completions', model: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', protocol: 'openai-completions', model: 'gemini-2.5-flash' }
]
/** Models that OpenAI switches off, and what it names as the replacement. */
const REPLACED = { 'gpt-4o-mini': 'gpt-6-luna' }
const protocols = new Set(['openai-completions', 'openai-responses', 'anthropic-messages'])
function endpoint(value) {
  try {
    const u = new URL(value)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return ''
    return u.href.replace(/\/$/, '')
  } catch { return '' }
}
function modelId(value) { return typeof value === 'string' && value.trim().length <= 200 && !/[\x00-\x1f]/.test(value) ? value.trim() : '' }
function profileKey(p) { return JSON.stringify([endpoint(p.baseUrl), p.protocol]) }
function choiceKey(p, id) { return JSON.stringify([endpoint(p.baseUrl), p.protocol, id]) }
function profiles(chat = {}) {
  const rows = []
  for (const p of Array.isArray(chat.modelProfiles) ? chat.modelProfiles.slice(0, 50) : []) {
    if (!p || !endpoint(p.baseUrl) || !protocols.has(p.protocol)) continue
    const models = [...new Set((Array.isArray(p.models) ? p.models : []).map(modelId).filter(Boolean))].slice(0, 100)
    if (!models.length) continue
    const row = { baseUrl: endpoint(p.baseUrl), protocol: p.protocol, models, model: models.includes(p.model) ? p.model : models[0] }
    const existing = rows.find(r => profileKey(r) === profileKey(row))
    if (existing) existing.models = [...new Set([...existing.models, ...models])].slice(0, 100)
    else rows.push(row)
  }
  return rows
}
function remember(chat, rows = profiles(chat)) {
  if (!chat || !endpoint(chat.baseUrl) || !protocols.has(chat.protocol) || !modelId(chat.model)) return rows
  const current = { baseUrl: endpoint(chat.baseUrl), protocol: chat.protocol, model: modelId(chat.model) }
  const row = rows.find(p => profileKey(p) === profileKey(current))
  if (row) { row.models = [...new Set([...row.models, current.model])].slice(-100); row.model = current.model }
  else if (rows.length < 50) rows.push({ ...current, models: [current.model] })
  return rows
}
function rememberTransition(before, after) {
  const rows = remember(before)
  return remember(after, rows)
}
function choices(chat, hasProviderKey) {
  const rows = remember(chat)
  for (const preset of PRESETS) {
    if (hasProviderKey(trustedProvider(preset.baseUrl)) && !rows.some(p => trustedProvider(p.baseUrl) === trustedProvider(preset.baseUrl))) remember(preset, rows)
  }
  return rows.flatMap(p => {
    const provider = trustedProvider(p.baseUrl)
    if (provider && !hasProviderKey(provider)) return []
    const providerName = provider === 'openai' ? 'OpenAI' : provider === 'gemini' ? 'Gemini' : `Custom · ${new URL(p.baseUrl).host}`
    return p.models.map(id => ({ key: choiceKey(p, id), id, name: PRESETS.find(p => p.model === id && trustedProvider(p.baseUrl) === provider)?.name || id, provider: provider || 'custom', providerName, baseUrl: p.baseUrl, protocol: p.protocol, levels: [] }))
  })
}
function editModels(chat, action, id) {
  id = modelId(id)
  if (!id) throw new Error('Enter a model ID (1–200 characters).')
  const rows = remember(chat)
  const current = rows.find(p => profileKey(p) === profileKey(chat))
  if (!current) throw new Error('Configure a provider endpoint and current model first.')
  if (action === 'add') {
    if (!current.models.includes(id)) {
      if (current.models.length >= 100) throw new Error('You can save up to 100 models per endpoint.')
      current.models.push(id)
    }
  } else if (action === 'remove') {
    if (id === chat.model) throw new Error('Choose another active model before removing this one.')
    current.models = current.models.filter(m => m !== id)
  } else throw new Error('Unknown model action.')
  return { ...chat, modelProfiles: rows }
}
/** Old settings go on working when a model is gone. */
function replaceOldModels(chat) {
  const rows = [chat, ...profiles(chat)].map(p => {
    const now = id => (trustedProvider(p.baseUrl) === 'openai' && REPLACED[id]) || id
    return { ...p, model: now(p.model), ...(p.models && { models: [...new Set(p.models.map(now))] }) }
  })
  return { ...rows[0], ...(chat.modelProfiles && { modelProfiles: rows.slice(1) }) }
}
/** Settings that decide whether and how the local opencode answers. */
function opencodeFields(chat = {}) {
  return {
    backend: chat.backend === 'opencode' ? 'opencode' : 'api',
    opencodePath: chat.opencodePath || '',
    opencodeModel: chat.opencodeModel || '',
    opencodeEffort: chat.opencodeEffort || ''
  }
}
/** Chat menu rows for the models the local opencode offers. */
function opencodeChoices(chat, status) {
  const row = (id, name, providerName, levels = []) => ({
    key: JSON.stringify(['opencode', id]), id, name, provider: 'opencode', providerName: providerName ? `opencode · ${providerName}` : 'opencode',
    baseUrl: '', protocol: 'opencode', levels, automatic: id === status.automatic
  })
  const efforts = status.levels.filter(level => level !== 'default')
  const levels = efforts.length ? ['default', ...efforts] : []
  const selected = modelId(chat.opencodeModel) || status.automatic
  const rows = status.models.map(m => row(m.id, m.name, m.providerName, m.id === selected ? levels : []))
  // Not running or not offered right now: keep the chosen model visible.
  if (selected && !rows.some(m => m.id === selected)) rows.unshift(row(selected, selected.split('/').slice(1).join('/') || selected, selected.split('/')[0]))
  // Not started yet and nothing chosen: opencode picks the model later.
  if (!rows.length) rows.push(row('', 'opencode', ''))
  return rows
}
/** Config change for a picked row from the chat menu. */
function selection(row, level) {
  const picked = row.levels.includes(level) ? level : ''
  if (row.provider === 'opencode') return { backend: 'opencode', opencodeModel: row.id, opencodeEffort: picked }
  return { backend: 'api', baseUrl: row.baseUrl, protocol: row.protocol, model: row.id, reasoningLevel: picked }
}
module.exports = { opencodeFields, opencodeChoices, selection, replaceOldModels, profiles, remember, rememberTransition, choices, choiceKey, editModels, PRESETS }
