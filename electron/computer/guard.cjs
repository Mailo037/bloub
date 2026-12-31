// What Bloub never does on the PC, and what it asks for first. This is decided here and
// not by the model, because a web page or a mail on the screen can try to talk a model
// into anything. Every function is pure: it gets what the Windows helper has read.

const words = (list) => new RegExp(`(?:^|[^\\p{L}])(?:${list.join('|')})(?:$|[^\\p{L}])`, 'iu')
const programs = (list) => new RegExp(`^(?:${list.join('|')})\\.exe$`, 'i')

/* --------------------------------------------------------------- never */

const SECRETS = programs([
  '1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'enpass', 'proton ?pass', 'nordpass',
  'roboform', 'keeper(?:passwordmanager)?', 'credentialuibroker', 'consent', 'logonui', 'lockapp', 'sechealthui', 'securityhealth\\w*'
])
const BROWSERS = programs(['chrome', 'msedge', 'firefox', 'brave', 'opera(?:_gx)?', 'vivaldi', 'arc', 'zen', 'chromium', 'librewolf', 'waterfox', 'thorium'])
/** Titles of password pages. The names of the services only where a title starts, so an article about them stays readable. */
const PASSWORD_PAGE = /^(?:(?:google|microsoft) )?(?:password manager|passwords|passwortmanager|passwörter|kennwörter)(?: |$)|\| bitwarden web vault\b|^(?:1password|lastpass|dashlane|proton pass|keeper vault) - /i

const TERMINALS = programs([
  'cmd', 'powershell(?:_ise)?', 'pwsh', 'windowsterminal(?:preview)?', 'wt', 'openconsole', 'conhost', 'mintty', 'bash', 'git-bash', 'wsl\\w*',
  'alacritty', 'wezterm(?:-gui)?', 'hyper', 'tabby', 'warp', 'kitty', 'conemu(?:64|c|c64)?', 'cmder', 'putty', 'regedit', 'mmc', 'wscript', 'cscript'
])
const TERMINAL_CLASSES = new Set(['ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'mintty', 'PuTTY', 'VirtualConsoleClass'])
/** A terminal inside another program, such as the one in VS Code. */
const TERMINAL_FIELD = /^terminal\b/i
const RUN_DIALOG = /^(?:run|ausführen|exécuter|ejecutar|esegui)$/i
/** Places where Windows runs what is typed: the Start menu, its search, the address bar of the Explorer. */
const RUNS_TEXT = programs(['explorer', 'searchhost', 'searchapp', 'searchui', 'startmenuexperiencehost', 'shellexperiencehost', 'powertoys\\.powerlauncher', 'flow\\.launcher', 'everything'])
/** The dialog to open or save a file has the same address bar, in every program. */
const DIALOG_CLASS = '#32770'
/** Fields of other dialogs that start what is in them, such as "Open:" of a new task. */
const RUN_FIELD = /^(?:open|öffnen|run|ausführen|command|befehl|program|programm|target|ziel)(?!\p{L})/iu
const FILE_NAME_FIELD = /^(?:file name|dateiname|nom du fichier|nombre|nome|bestandsnaam|nazwa pliku)/i
const ADDRESS_FIELD = /^(?:address|adress|dirección|indirizzo|endereço|adres)/i
const COMMAND = /(?:^|[\s"'\\/&|(;])(?:cmd|powershell|pwsh|wt|bash|wsl|wscript|cscript|mshta|rundll32|regsvr32|regedit|certutil|bitsadmin|msiexec|schtasks|wmic|taskkill|shutdown)(?:\.exe)?(?:$|[\s"'&|)/;])/i
/** Anything with a switch behind it, such as "format c: /q" or "python -c ...". */
const WITH_SWITCH = /^\s*\S+\s(?:.*\s)?[-/]{1,2}[a-z]/i
const WITH_WORDS = /^\s*(?:winget|npm|npx|pnpm|pip3?|choco|scoop|curl|installutil|msbuild|forfiles)(?:\.exe|\.cmd)?\s+\S/i
/** What an address bar may open: a folder or a file, a place of Windows, a web address. */
const ADDRESS = /^(?:(?:[a-z]:|%\w+%|~|\\\\[^\\/:*?"<>|]+)(?:[\\/][^:*?"<>|]*)?|shell:[\w {}:-]+|ms-settings:[\w-]*|https?:\/\/\S+|www\.\S+)$/i
const KNOWN_FOLDER = /^(?:desktop|documents|downloads|music|pictures|videos|this pc|recycle bin|control panel|schreibtisch|dokumente|musik|bilder|dieser pc|papierkorb|systemsteuerung)$/i
const PROGRAM_NAMES = '\\.(?:exe|msi|msix|appx|appinstaller|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|hta|reg|jar|lnk|url|iso|img)'
const PROGRAM_FILE = new RegExp(`${PROGRAM_NAMES}$`, 'i')
const PROGRAM_WITH_WORDS = new RegExp(`${PROGRAM_NAMES.replace('com|', '')}\\s+\\S`, 'i')
const WEB_ADDRESS = /^(?:https?:\/\/|www\.)\S+$/i
const COMMAND_NAME = /^(?:cmd|powershell|pwsh|wt|bash|wsl|wscript|cscript|mshta|rundll32|regsvr32|regedit|certutil|bitsadmin|msiexec|schtasks|wmic|taskkill|shutdown)(?:\s|$)/i

const isTerminal = (window) => TERMINALS.test(window.process) || TERMINAL_CLASSES.has(window.className)
const isRunDialog = (window) => window.className === DIALOG_CLASS && /^explorer\.exe$/i.test(window.process) && RUN_DIALOG.test(window.title)

/** Windows whose content Bloub does not look at either. */
function isSecret(window) {
  return SECRETS.test(window.process) || /^(?:windows security|windows-sicherheit)$/i.test(window.title) ||
    (BROWSERS.test(window.process) && PASSWORD_PAGE.test(window.title))
}

/** Why Bloub may not use a window, or an empty string. */
function windowRule(window, { shellEnabled = false } = {}) {
  if (!window) return 'There is no window there.'
  if (window.elevated) {
    return `"${window.title}" runs with administrator rights. Windows does not let Bloub click or type there, so the person has to do this part.`
  }
  if (!window.process) return `Windows does not say which program "${window.title}" belongs to, so Bloub leaves it alone.`
  if (isSecret(window)) return `"${window.title}" holds passwords or security settings. Bloub never uses it. The person has to do this part.`
  if (!shellEnabled && (isTerminal(window) || isRunDialog(window))) {
    return `"${window.title}" runs commands, and "Run commands" is off in Settings → Permissions. Bloub may not use it until the person turns that on.`
  }
  return ''
}

const isExplorer = (window) => /^explorer\.exe$/i.test(window?.process || '')
/** A folder, the desktop, or a menu there. Its dialogs have the same name, but their buttons mean something else. */
const showsFiles = (window) => isExplorer(window) && window.className !== DIALOG_CLASS
/** The menu of a file lies in a window of its own. */
const isMenu = (window) => isExplorer(window) && !/^(?:CabinetWClass|ExploreWClass|Progman|WorkerW|Shell_TrayWnd|#32770)$/.test(window.className)
/** "Delete" is about what is selected. "Empty Recycle Bin" and "Format..." are not. */
const deletesSelected = (name) => /^(?:(?:permanently |endgültig )?(?:delete|löschen)(?: permanently)?|remove|entfernen|recycle|in (?:den )?papierkorb verschieben|move to recycle bin)(?:\s*\([^)]*\))?$/i.test(name?.trim() ?? '')
const isBrowser = (window) => BROWSERS.test(window?.process || '')

/** What happens to the text of a field on Enter: 'address' and 'search' are run by Windows, '' is not. */
function runsText({ window, element }) {
  const dialog = window?.className === DIALOG_CLASS
  const system = RUNS_TEXT.test(window?.process || '')
  if (!window || !(dialog || system)) return ''
  const name = element?.name || ''
  // `inList`: the new name of a file, written right where the file is.
  if (FILE_NAME_FIELD.test(name) || (element?.inList && isExplorer(window))) return ''
  if (ADDRESS_FIELD.test(name) && (dialog || isExplorer(window))) return 'address'
  // The search in a folder starts nothing, the one of the Start menu does.
  if ((dialog || window.className === 'CabinetWClass') && isSearch(name)) return ''
  // "Find what" and all the forms of older programs. A field without a name could be anything.
  return system || !name || RUN_FIELD.test(name) ? 'search' : ''
}

const bare = (text) => String(text).trim().replace(/^"([^"]*)"$/, '$1')

/**
 * A web address or a folder, whatever its name. "C:\\Windows\\System32\\cmd" would start the program,
 * "C:\\Program Files\\PowerShell\\" can only be the folder.
 */
function isPlace(text) {
  if (WEB_ADDRESS.test(text)) return true
  return ADDRESS.test(text) && !WITH_SWITCH.test(text) && !PROGRAM_WITH_WORDS.test(text) && !text.split(/[\\/]/).some((part, i, parts) => {
    const command = COMMAND_NAME.test(part.replace(/\.exe(?=\s|$)/i, ''))
    return command && (i === parts.length - 1 || /\s/.test(part.trim()))
  })
}
const RUNS = 'Windows would run this as a command, and "Run commands" is off in Settings → Permissions.'

/** Why Bloub may not type this here, or an empty string. */
function textRule(text, { window, element, shellEnabled = false } = {}) {
  if (element?.password) return 'This is a password field. Bloub never types passwords. Ask the person to type it, then go on.'
  if (shellEnabled) return ''
  if (TERMINAL_FIELD.test(element?.name || '')) return 'This is a terminal, and "Run commands" is off in Settings → Permissions.'
  const kind = runsText({ window, element })
  if (!kind || (kind === 'address' && isPlace(bare(text)))) return ''
  if (COMMAND.test(text) || WITH_SWITCH.test(text) || WITH_WORDS.test(text) || PROGRAM_WITH_WORDS.test(text)) return RUNS
  // The Enter in between would not be looked at.
  if (/[\r\n]/.test(text)) return 'Type one line here, and press Enter with `enter`.'
  return ''
}

/**
 * Why Bloub may not press Enter here, or an empty string. The text may have come in pieces or
 * from the clipboard, so what counts is what the field holds now (`element.value`).
 */
function enterRule({ window, element, shellEnabled = false } = {}) {
  // The person has typed the password, and Bloub goes on.
  if (shellEnabled || element?.password || (element && !element.editable)) return ''
  const kind = runsText({ window, element })
  if (!kind || (!element && window.className === DIALOG_CLASS)) return ''
  if (element?.value === undefined) return 'Windows does not say what is in this field, and it may run it as a command. Use pc_open for apps and web pages.'
  if (element.cut) return 'There is more text in this field than Bloub can check, and Windows may run it as a command.'
  const rule = textRule(element.value, { window, element })
  if (rule || kind !== 'address') return rule
  const text = bare(element.value)
  return !text || ADDRESS.test(text) || KNOWN_FOLDER.test(text) ? '' : `${RUNS} In an address bar only the path of a folder, with \\ at the end, or a web address with https:// is fine.`
}

/* ---------------------------------------------------------------- keys */

const KEY_NAMES = {
  control: 'ctrl', strg: 'ctrl', umschalt: 'shift', windows: 'win', meta: 'win', super: 'win', cmd: 'win', command: 'win', option: 'alt',
  return: 'enter', escape: 'esc', del: 'delete', entf: 'delete', ins: 'insert', einfg: 'insert', pos1: 'home', ende: 'end', leertaste: 'space',
  pgup: 'pageup', page_up: 'pageup', 'bild auf': 'pageup', pgdn: 'pagedown', page_down: 'pagedown', 'bild ab': 'pagedown', back: 'backspace',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', plus: '+', minus: '-'
}
const MODIFIERS = ['ctrl', 'alt', 'altgr', 'shift', 'win']

/** "Strg+Umschalt+S" -> ['ctrl', 'shift', 's']. A plus sign itself is written "ctrl++". */
function parseKeys(text) {
  const parts = String(text).trim().toLowerCase().replace(/\s*\+\s*/g, '+').replace(/\+\+$/, '+plus').replace(/^\+$/, 'plus').split('+').filter(Boolean)
  const names = parts.map((part) => KEY_NAMES[part] ?? part)
  return [...MODIFIERS.filter((name) => names.includes(name)), ...names.filter((name) => !MODIFIERS.includes(name))]
}

/** Why Bloub may not press this, or an empty string. */
function keyRule(keys, { shellEnabled = false } = {}) {
  const combo = keys.join('+')
  if (combo === 'win+l' || combo === 'ctrl+alt+delete') return 'Bloub does not lock the PC or open the security screen.'
  if (!shellEnabled && /^(?:win\+r|win\+x|win\+shift\+r)$/.test(combo)) return 'This opens a place to run commands, and "Run commands" is off in Settings → Permissions.'
  return ''
}

const PASTES = new Set(['ctrl+v', 'shift+insert', 'ctrl+shift+v'])
/** What a terminal inside another program does not run or pass on. */
const SAFE_IN_TERMINAL = /^(?:(?:ctrl\+)?(?:shift\+)?tab|esc|(?:(?:ctrl|alt|shift)\+)*f\d{1,2}|ctrl\+shift\+p|ctrl\+(?:[1-9`´]|pageup|pagedown)|alt\+f4)$/

/** Why this key may not go to the field that has the focus, or an empty string. */
function keyFieldRule(keys, { window, element, shellEnabled = false } = {}) {
  const combo = keys.join('+')
  const last = keys[keys.length - 1] ?? ''
  const writes = PASTES.has(combo) || ((last.length === 1 || last === 'space') && keys.slice(0, -1).every((key) => key === 'shift' || key === 'altgr'))
  // Enter is fine: the person has typed the password, and Bloub goes on.
  if (element?.password && writes) return textRule('', { element })
  if (shellEnabled) return ''
  if (TERMINAL_FIELD.test(element?.name || '') && !SAFE_IN_TERMINAL.test(combo)) return textRule('', { element })
  if (PASTES.has(combo) && element?.editable && runsText({ window, element })) return 'Windows runs what stands in this field, so nothing is pasted here. Type it with pc_type.'
  return ''
}

/* ----------------------------------------------------------- ask first */

// Whole words on buttons that do something other people notice or that cannot be taken back.
const ASK = [
  ['send', words(['send', 'send now', 'submit', 'post', 'publish', 'tweet', 'senden', 'absenden', 'abschicken', 'verschicken', 'einreichen', 'posten', 'veröffentlichen', 'versenden', 'schicken'])],
  ['buy', words([
    'buy', 'purchase', 'order now', '(?:place|complete|finish|make|submit) (?:(?:your|my|the|an?) )?(?:order|purchase|booking|payment|checkout)', 'pay', 'pay now', 'subscribe',
    'donate', 'transfer', 'bid', 'book now', 'start (?:(?:your|my|an?) )?(?:free )?(?:trial|subscription|membership)',
    'kaufen', 'bestellen', 'bezahlen', 'zahlen', '(?:bestellung|kauf|buchung|zahlung|abo|abonnement|probeabo|vertrag) (?:jetzt )?(?:aufgeben|abschließen|abschliessen|ausführen|freigeben|starten)',
    'zahlungspflichtig', 'abonnieren', 'spenden', 'überweisen', 'überweisung', 'bieten', 'buchen', 'kostenpflichtig', 'probe(?:abo|monat|zeitraum) starten'
  ])],
  ['delete', words([
    'delete', 'remove', 'erase', 'discard', "don['’]t save", 'empty (?:the )?(?:recycle bin|trash|bin|spam|junk)', 'move to (?:trash|bin|recycle bin)', 'clear (?:(?:all|browsing) )?(?:data|history)', 'uninstall', 'reset', 'overwrite', 'replace the files?',
    'löschen', 'entfernen', 'verwerfen', 'nicht speichern', "don['’]t keep", 'nicht behalten', '(?:papierkorb|spam)(?: jetzt)? leeren', 'in den papierkorb', 'deinstallieren', 'zurücksetzen', 'überschreiben', 'datei(?:en)? im ziel ersetzen'
  ])],
  ['account', words([
    'sign out', 'log ?out', 'log off', 'deactivate', 'close account', 'shut down', 'restart', 'unsubscribe',
    'abmelden', 'ausloggen', 'deaktivieren', 'konto schließen', 'herunterfahren', 'neu starten', 'kündigen'
  ])],
  ['agree', words([
    'install', 'allow', 'accept', 'agree', 'i agree', 'authorize', 'grant', 'run anyway', 'confirm', 'keep anyway',
    'add (?:extension|app|theme)', 'enable (?:extension|app)', 'add to (?:chrome|firefox|edge|opera|brave|vivaldi)',
    'installieren', 'zulassen', 'erlauben', 'akzeptieren', 'annehmen', 'zustimmen', 'autorisieren', 'trotzdem ausführen', 'bestätigen', 'trotzdem behalten',
    '(?:erweiterung|app|design|theme) (?:hinzufügen|aktivieren)', 'zu (?:chrome|firefox|edge|opera|brave|vivaldi) hinzufügen'
  ])]
]
/** Only when it is all that stands on the button: "Add a comment" and "Call of Duty" are something else. */
const ASK_WHOLE = [
  ['send', /^(?:comment|kommentieren|share now|jetzt teilen)$/i],
  ['call', /^(?:(?:(?:start|make) )?(?:an? )?(?:(?:voice|video|audio|group|phone) ?)?call|(?:einen )?(?:(?:sprach|video|audio|gruppen|telefon)-?)?anruf(?: (?:starten|beginnen))?|(?:jetzt )?anrufen)$/i]
]
/** In programs for messages: "Call Max", "Max anrufen", and joining a call others are in. */
const CALLS = /^call (?!history|settings|info|log|options|details|links?|duration|of\b)\S|\S anrufen$|^(?:join(?: (?:now|the call|call|meeting))?|(?:jetzt )?(?:beitreten|teilnehmen))$/i
/** "Get" in the Microsoft Store installs. */
const STORE = programs(['winstore\\.app'])
const GET = /^(?:get|abrufen|holen|herunterladen|download)(?!\p{L})/iu
/** These only open a menu, change the view or empty a field. */
const HARMLESS = /^(?:more send options|(?:reset zoom|zoom zurücksetzen).*|(?:eingabe|suche|suchbegriff|suchfeld|(?:alle )?formatierung(?:en)?) (?:löschen|entfernen|zurücksetzen))$/i
/** "Don't allow" is a no. "Don't save" is not in here, because it throws something away. */
const REFUSES = /^(?:(?:don['’]?t|do not|never)(?! (?:save|keep))(?: \S+){1,2}|(?:nicht|nie|niemals) (?!speichern|sichern|behalten)\S+)$/i
/** "C" on the German calculator is called "Löschen". */
const CALCULATOR = programs(['calculator(?:app)?', 'calc', 'win32calc'])
const SEND_TO = /^(?:send to|senden an)$/i
/** "Format" is a menu for letters and tables in most programs. In these it empties a disk. */
const DISKS = programs(['explorer', 'systemsettings', 'applicationframehost'])
const FORMATS = words(['format', 'formatieren'])
/** The dialog to open a file can do it too, in every program. */
const FORMATS_DISK = /^(?:format|formatieren)\s*(?:\.\.\.|…)$|(?=.*(?:^|\P{L})(?:format|formatieren)(?:\P{L}|$))(?=.*(?:^|\P{L})(?:disk|drive|volume|partition|card|(?:speicher)?karte|(?:usb)?stick|(?:usb)?laufwerk|datenträger|festplatte)(?:\P{L}|$))/iu
const FORMAT_TITLE = /^format.*\([a-z]:\)/i
const START = /^(?:start|starten|ok)$/i
const YES = /^(?:&?yes|&?ja|ok|yes to all|ja, alle)$/i
const CONFIRM_TITLE = /confirm|replace|overwrite|delete|bestätigen|ersetzen|überschreiben|löschen/i
/** Their questions have only the name of the program for a title. */
const OFFICE = programs(['excel', 'winword', 'powerpnt', 'outlook', 'msaccess', 'visio', 'winproj', 'mspub'])
const YES_NO = /^&?(?:yes|ja)$/i
/** Windows that ask something. There a single letter presses a button. */
const QUESTIONS = new Set([DIALOG_CLASS, 'NUIDialog'])
const ANSWERS = /^&?(?:save|speichern|don['’]?t save|nicht speichern|yes|ja|no|nein|ok|cancel|abbrechen)$/i
const COOKIES = /cookie|accept all|alle akzeptieren|allen zustimmen|alles akzeptieren|(?:only|nur)\b.*(?:necessary|essential|required|notwendig|erforderlich|essenziell)|(?:necessary|essential|required) only|^(?:allow selection|auswahl (?:erlauben|akzeptieren|bestätigen))$/i
const PRESSABLE = new Set(['button', 'splitbutton', 'menuitem', 'hyperlink', 'image', 'custom', 'text', 'group', 'pane', 'element'])
/** In a browser one click on a finished download starts it. Not .js or .com, which are pages there. */
const DOWNLOADED = /\.(?:exe|msi|msix|appx|appinstaller|bat|cmd|scr|pif|ps1|vbs|hta|reg|jar)(?![\p{L}\p{N}])/iu
const OPEN_FILE = /^(?:open file|datei öffnen)/i

/** An item of the Explorer or the desktop that is a program. Icons on the desktop are there to be started. */
function isProgram(element, window) {
  const names = [element?.name || '', ...(element?.files ?? [])]
  const desktop = /^(?:Progman|WorkerW)$/.test(window?.className || '')
  return names.some((name) => PROGRAM_FILE.test(name) && !(desktop && /\.(?:lnk|url)$/i.test(name)))
}

const MESSENGERS = programs([
  'whatsapp(?:\\.root)?', 'discord(?:canary|ptb)?', 'telegram', 'signal', 'slack', 'ms-teams', 'teams', 'msteams', 'messenger', 'skype', 'element', 'threema(?:web)?', 'viber', 'zoom', 'wechat', 'line', 'mattermost', 'rocket\\.chat', 'beeper'
])
const MAIL = programs(['outlook', 'olk', 'hxoutlook', 'thunderbird', 'mailbird', 'emclient', 'spark'])
const MESSAGE_FIELD = words(['message', 'messages', 'reply', 'comment', 'post', 'tweet', 'chat', 'write to', 'nachricht', 'nachrichten', 'antwort', 'antworten', 'kommentar', 'kommentieren', 'beitrag', 'schreib(?:e|en)?'])

const IN_LISTS = new Set(['listitem', 'treeitem', 'dataitem', 'menuitem', 'tabitem', 'combobox', 'edit', 'document'])
const CONTROLS = new Set(['button', 'splitbutton', 'hyperlink', 'menuitem', 'listitem', 'treeitem', 'tabitem', 'checkbox', 'radiobutton', 'combobox'])

/** What kind of step a click on this is: '' or one of the names in ASK or 'program', 'call', 'yes'. */
function clickRisk({ element, window, count = 1 }) {
  const name = (element?.name || element?.help || '').trim()
  if (!name) return ''
  if (count > 1 && isProgram({ ...element, name }, window)) return 'program'
  if (isBrowser(window) && (PRESSABLE.has(element.type) || element.type === 'listitem') && (DOWNLOADED.test(name) || OPEN_FILE.test(name))) return 'program'
  if (!PRESSABLE.has(element.type) || name.length > 60) return ''
  const dialog = window?.className === DIALOG_CLASS
  if (dialog && YES.test(name) && CONFIRM_TITLE.test(window.title)) return 'yes'
  if (OFFICE.test(window?.process || '') && YES_NO.test(name)) return 'yes'
  const program = window?.process || ''
  if (FORMATS_DISK.test(name) || (DISKS.test(program) && FORMATS.test(name)) || (dialog && FORMAT_TITLE.test(window.title) && START.test(name))) return 'delete'
  if (HARMLESS.test(name) || REFUSES.test(name) || CALCULATOR.test(program) || (SEND_TO.test(name) && isExplorer(window))) return ''
  if (MESSENGERS.test(program) && CALLS.test(name)) return 'call'
  if (STORE.test(program) && GET.test(name)) return 'agree'
  const hit = [...ASK, ...ASK_WHOLE].find(([, test]) => test.test(name))
  if (!hit) return ''
  return hit[0] === 'agree' && COOKIES.test(name) ? '' : hit[0]
}

/** What kind of step a key press is: '' or one of the names a click can have, or 'unsaved'. */
function keyRisk(keys, { window, element }) {
  const combo = keys.join('+')
  const program = window?.process || ''
  if (combo === 'shift+delete') return 'delete'
  if ((combo === 'delete' || combo === 'ctrl+d') && (isExplorer(window) || MAIL.test(program)) && !element?.editable) return 'delete'
  if (MAIL.test(program) && (combo === 'alt+s' || combo === 'ctrl+shift+enter')) return 'send'
  if (combo === 'ctrl+enter') return MESSENGERS.test(program) || MAIL.test(program) || BROWSERS.test(program) ? 'send' : ''
  // In a list a letter only jumps to an entry.
  const asked = element?.type === 'button' ? QUESTIONS.has(window?.className) || ANSWERS.test(element.name) : QUESTIONS.has(window?.className) && !element?.editable && !IN_LISTS.has(element?.type)
  if (asked && /^(?:alt\+)?[yj]$/.test(combo)) return clickRisk({ element: { type: 'button', name: 'Yes' }, window })
  // "No" to "Replace it?" does nothing, but "Save the changes?" is the same letter.
  if (asked && /^(?:alt\+)?n$/.test(combo)) return CONFIRM_TITLE.test(window.title) ? '' : 'unsaved'
  if (combo === 'enter') {
    // Some messengers draw their own fields and do not say what has the focus.
    if (element?.editable || (MESSENGERS.test(program) && !CONTROLS.has(element?.type))) {
      if (sendsOnEnter({ window, element })) return 'send'
      // `files`: "C:\\Downloads\\setup" starts the setup.exe there.
      return runsText({ window, element }) && [bare(element?.value ?? ''), ...(element?.files ?? [])].some((name) => PROGRAM_FILE.test(name)) ? 'program' : ''
    }
    if (isExplorer(window) && isProgram(element, window)) return 'program'
    return clickRisk({ element, window })
  }
  if (combo === 'space') return element?.editable ? '' : clickRisk({ element, window })
  return ''
}

const SEARCH_FIRST = /^(?:search|suche|suchen|find|type (?:\/ )?to search)(?!\p{L})/iu
const SEARCH_WORD = words(['search', 'suche', 'suchen', 'durchsuchen'])
const SWITCHER = /^(?:quick switcher|schnellwechsler|where would you like to go|wohin möchtest du)/i
const WRITES_TO = /^(?:type|write|message|send|reply|nachricht|antwort(?:en)?|schreib(?:e|en)?)(?!\p{L})/iu

/** "Search messages" is a search. "Message to research" and "Nachricht an #suche" are not. */
const isSearch = (name) => SEARCH_FIRST.test(name) || SWITCHER.test(name) || (SEARCH_WORD.test(name) && !WRITES_TO.test(name))

/** True where Enter alone sends a message to somebody. */
function sendsOnEnter({ window, element }) {
  const name = element?.name || ''
  // Choosing a file to send is not sending it yet.
  if (isSearch(name) || window?.className === DIALOG_CLASS || FILE_NAME_FIELD.test(name)) return false
  if (MESSENGERS.test(window?.process || '')) return true
  return isBrowser(window) && MESSAGE_FIELD.test(name)
}

/** Something is gone afterwards, data or money. The question is red then. */
const isRisky = (risk) => risk === 'delete' || risk === 'unsaved' || risk === 'buy' || risk === 'admin'

/* -------------------------------------------------------- Enter says yes */

const LOOK_FIRST_MS = 500 // so long a question is on the screen before Enter counts
const REST_MS = 3000 // and so long the person has not typed or clicked, when nothing else is said

/**
 * Enter allows what a question asks, but it is a key for everything else too. The function that
 * comes back gets every reading of the hands (`idle` of the helper) while the question is open:
 * 'yes' means that Enter can only be meant for the question, 'wait' not yet, and 'no' that it
 * belongs to something else, for good. Then only a click answers.
 * `first`: the question whether Bloub may begin. That comes while the person is in Bloub's own
 * window. Later it has to be `window`, the one that Bloub brought to the front for the step.
 * `rest`: so long the person must not have used anything.
 */
function createEnterRule({ first = false, window = 0, rest = REST_MS } = {}) {
  let before = null
  let from = 0
  let used = 0
  let doubt = false
  let over = false
  const no = () => { over = true; return 'no' }
  /**
   * `onBar`: the mouse is on the bar with the question. A click there is no work somewhere else.
   * `taken`: the question has just taken an Enter, so that is what was used.
   */
  return (hands, { now, onBar = false, taken = false }) => {
    if (over || !hands) return no()
    if (!before) {
      from = now
      used = now - hands.rest // it may have been a key
      if (!hands.window || (first ? !hands.own : hands.window !== window)) return no()
    } else {
      if (hands.window !== before.window || hands.key || (hands.button && !onBar)) return no()
      // Something was used and the mouse did not move: a key between two looks, or the wheel. If it
      // was Enter for the question, that has its answer before the next look.
      if (doubt && !taken) return no()
      doubt = !taken && hands.last !== before.last && hands.x === before.x && hands.y === before.y && !onBar
    }
    before = hands
    return now - from >= LOOK_FIRST_MS && now - used >= rest ? 'yes' : 'wait'
  }
}

module.exports = { createEnterRule, isSecret, isRisky, windowRule, textRule, enterRule, parseKeys, keyRule, keyFieldRule, clickRisk, keyRisk, sendsOnEnter, isProgram, isExplorer, showsFiles, isMenu, deletesSelected, isBrowser, isMessenger: (window) => MESSENGERS.test(window?.process || '') || MAIL.test(window?.process || '') }
