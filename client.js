/**
 * AVS Toolkit — browser half.
 *
 * Serves the bundle on two surfaces. The Plugins page's `plugins.bundle.config`
 * slot shows the settings form (MCP host/port, token source, exec wrapper)
 * while the Host serves the toolkit's config namespace. A dedicated entry in
 * the settings shell (`settings.section`, id `dsh-avs-toolkit`) shows the
 * same form inside a "Settings" disclosure plus a live-state info area: the
 * session registry as expandable cards and the inventory profiles with their
 * free capacity as compact tiles, read through the host-side `avsToolkit` Remote bridge (see ./bridge.js)
 * and shown only while the MCP token is configured. The form edits the
 * plugin's volatile fields through the settings form service; the token's
 * paste mode stages a draft that Save writes with `remote.credentials.set`
 * under the default reference; the token literal never travels through the
 * settings document.
 *
 * Plain JS client module: no build step, React via the seeded `react` module,
 * UI components via the seeded `@deepseek-ai/dsh-client-ui-primitives`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-avs-toolkit',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Button,
      IconChevronDownOutlineRegular,
      Menu,
      SettingsForm,
      SettingsFormModel,
      SettingsSecretField,
      SettingsValueField,
      settingsNumberField,
      settingsTextField,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const { createSnapshotStore } = require('@deepseek-ai/dsh-client-store')

    /** Host config namespace (the plugin entry id) this page edits. */
    const TOOLKIT_NS = 'dsh-avs-toolkit'
    /** Published package name used as the plugins.bundle.config slot key. */
    const BUNDLE_PACKAGE = '@lokkie-s-org/dsh-avs-toolkit'
    /** Locale namespace owned by this module. */
    const NS = 'avsToolkit'
    /** Credential reference used by the stored-token mode and seeded in env mode. */
    const DEFAULT_TOKEN_REF = 'VM_SESSION_MCP_TOKEN'
    /** Conventional environment variable name seeded in the wrapper's env mode. */
    const DEFAULT_EXEC_ENV_NAME = 'VM_SESSION_EXEC_BIN'
    /**
     * Legacy plugin entry id whose committed settings can seed this bundle's
     * form through the explicit import action. The import reads reference
     * names only — token literals never travel through it — and never writes
     * to, disables or removes the legacy plugin or its MCP row.
     */
    const LEGACY_NS = 'vm-session-toolkit'
    /**
     * Settings fields the legacy import may stage. The credentials domain is
     * deliberately absent: a token literal is never proposed, staged or
     * written by the import action.
     */
    const IMPORT_FIELDS = ['mcpHost', 'mcpPort', 'mcpTokenEnv', 'execBin', 'execBinEnv']
    /** Name of the virtual secret field carrying the token draft. */
    const TOKEN_FIELD = 'token'
    /** Hosts the MCP endpoint may use; must match the host-side loopback allowlist. */
    const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
    /**
     * Remote namespace of the settings bridge (host half: ./bridge.js). It
     * intentionally shares its name with the locale namespace above.
     */
    const BRIDGE_REMOTE_NS = NS
    /** One em dash for registry fields older servers do not publish. */
    const DASH = '—'

    /** English copy. Other languages fall back to it. */
    const en = {
      title: 'AVS Toolkit',
      description: 'Exec wrapper and vm_session MCP connection settings.',
      mcpSection: 'vm_session MCP connection',
      execSection: 'Session exec wrapper',
      hostLabel: 'MCP host',
      hostHint: 'Loopback host of the vm_session MCP server: 127.0.0.1, localhost or ::1. Default 127.0.0.1. This release supports the loopback deployment only; a remote endpoint is refused because the Authorization header carries a bearer credential.',
      portLabel: 'MCP port',
      portHint: 'Port of the vm_session MCP server, 1-65535. Default 8787.',
      invalidPort: 'Enter a whole number between 1 and 65535.',
      invalidHost: 'Use a loopback address: 127.0.0.1, localhost or ::1. Remote MCP endpoints are not supported.',
      tokenSourceLabel: 'Token source',
      tokenStoredOption: 'Paste token (stored)',
      tokenEnvOption: 'Environment variable',
      tokenLabel: 'MCP auth token',
      tokenStoredHint: 'Paste the MCP bearer token. Save stores it in the DSH credentials store under reference {ref}; it never travels through the settings file. A stored credential wins over the launch environment, the project .env and the harness-home .env.',
      tokenSet: 'Configured',
      tokenUnset: 'Not configured',
      clearToken: 'Remove stored token',
      tokenEnvLabel: 'Credential reference name',
      tokenEnvHint: 'Name of the credential the MCP Authorization header resolves: a stored credential under this name first, then the environment variable of this name, then the project .env, then the harness-home .env. The conventional name is {defaultRef}.',
      execSourceLabel: 'Wrapper source',
      execDefaultOption: 'Default (from PATH)',
      execPathOption: 'Custom path',
      execEnvOption: 'Environment variable',
      execDefaultHint: 'Resolves vm-session-exec from the host system PATH. The wrapper ships with the VM session infrastructure, not with this plugin.',
      execBinLabel: 'Wrapper path',
      execBinHint: 'Absolute path to the vm-session-exec wrapper script, resolved for every session_exec call. A relative path is refused.',
      execBinEnvLabel: 'Wrapper env variable',
      execBinEnvHint: 'Name of the environment variable holding the absolute path to the wrapper, resolved at call time. The conventional name is {defaultRef}.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      save: 'Save',
      saving: 'Saving',
      saveFailed: 'Save failed',
      unavailable: 'The Host is not serving this plugin’s settings.',
      readOnly: 'Read-only',
      sectionNav: 'AVS',
      settingsHeading: 'Settings',
      infoSource: 'Live state from {url}, authenticated with the {source}.',
      sourceStored: 'stored credential',
      sourceEnv: 'environment credential',
      refresh: 'Refresh',
      loading: 'Loading…',
      loadFailed: 'Could not load this block.',
      toolUnavailable: 'The vm_session MCP connection is not available right now.',
      sessionsTitle: 'Sessions',
      colSid: 'SID',
      colLabel: 'Label',
      colProfile: 'Profile',
      colResources: 'Resources',
      colState: 'State',
      colMount: 'Mounted',
      colExpiry: 'Expires (UTC)',
      sessionsEmpty: 'No VM sessions are currently allocated.',
      capacityUnit: 'free',
      capacityEmpty: 'No profiles report a session quota.',
      capacityIncomplete: 'One or more hosts could not be counted; the figures below are partial.',
      profilesTitle: 'Resource profiles',
      profilesEmpty: 'No resource profiles are configured.',
      mountPoint: 'Mount',
      expandSession: 'Expand session {sid}',
      collapseSession: 'Collapse session {sid}',
      connected: 'Connected',
      disconnected: 'Disconnected',
      memoryUnit: 'MB',
      diskUnit: 'GB',
      importSection: 'Legacy import',
      importButton: 'Import legacy settings',
      importHint: 'Preview the legacy vm-session-toolkit settings, then stage them into this form for review. Only reference names are imported — token literals never travel through this action — and the legacy plugin and its MCP row stay untouched.',
      importPreviewTitle: 'Review the values to import',
      importNothing: 'No legacy vm-session-toolkit settings were found; nothing will be staged.',
      confirmImport: 'Stage import',
      cancelImport: 'Cancel',
    }

    /** Russian copy. The locale runtime falls back per key to English. */
    const ru = {
      title: 'AVS Toolkit',
      description: 'Настройки exec-обёртки и подключения vm_session MCP.',
      mcpSection: 'Подключение vm_session MCP',
      execSection: 'Exec-обёртка сессий',
      hostLabel: 'Хост MCP',
      hostHint: 'Loopback-адрес сервера vm_session MCP: 127.0.0.1, localhost или ::1. По умолчанию 127.0.0.1. В этом релизе поддерживается только loopback-развёртывание: удалённая конечная точка отклоняется, потому что заголовок Authorization передаёт bearer-креденциал.',
      portLabel: 'Порт MCP',
      portHint: 'Порт сервера vm_session MCP, 1–65535. По умолчанию 8787.',
      invalidPort: 'Введите целое число от 1 до 65535.',
      invalidHost: 'Используйте loopback-адрес: 127.0.0.1, localhost или ::1. Удалённые конечные точки MCP не поддерживаются.',
      tokenSourceLabel: 'Источник токена',
      tokenStoredOption: 'Вставить токен (хранится)',
      tokenEnvOption: 'Переменная окружения',
      tokenLabel: 'Токен аутентификации MCP',
      tokenStoredHint: 'Вставьте bearer-токен MCP. При сохранении он записывается в хранилище креденциалов DSH под именем {ref} и не попадает в файл настроек. Хранимый креденциал имеет приоритет над переменной окружения запуска, project .env и .env домашней директории harness.',
      tokenSet: 'Настроено',
      tokenUnset: 'Не настроено',
      clearToken: 'Удалить сохранённый токен',
      tokenEnvLabel: 'Имя креденциала в окружении',
      tokenEnvHint: 'Имя, по которому заголовок Authorization MCP находит креденциал: сначала хранимый креденциал с этим именем, затем переменная окружения с этим именем, затем project .env, затем .env домашней директории harness. Обычное имя — {defaultRef}.',
      execSourceLabel: 'Источник обёртки',
      execDefaultOption: 'По умолчанию (из PATH)',
      execPathOption: 'Свой путь',
      execEnvOption: 'Переменная окружения',
      execDefaultHint: 'Обёртка vm-session-exec ищется в системном PATH хоста. Она поставляется с инфраструктурой VM-сессий, а не с этим плагином.',
      execBinLabel: 'Путь к обёртке',
      execBinHint: 'Абсолютный путь к скрипту-обёртке vm-session-exec; разрешается для каждого вызова session_exec. Относительный путь отклоняется.',
      execBinEnvLabel: 'Переменная окружения обёртки',
      execBinEnvHint: 'Имя переменной окружения, в которой хранится абсолютный путь к обёртке; разрешается при вызове. Обычное имя — {defaultRef}.',
      overridden: 'Переопределено',
      reset: 'Сбросить к значению по умолчанию',
      save: 'Сохранить',
      saving: 'Сохранение',
      saveFailed: 'Не удалось сохранить',
      unavailable: 'Хост не отдаёт настройки этого плагина.',
      readOnly: 'Только чтение',
      sectionNav: 'AVS',
      settingsHeading: 'Настройки',
      infoSource: 'Данные в реальном времени от {url}, аутентификация: {source}.',
      sourceStored: 'сохранённый креденциал',
      sourceEnv: 'креденциал из окружения',
      refresh: 'Обновить',
      loading: 'Загрузка…',
      loadFailed: 'Не удалось загрузить этот блок.',
      toolUnavailable: 'Подключение vm_session MCP сейчас недоступно.',
      sessionsTitle: 'Сессии',
      colSid: 'SID',
      colLabel: 'Метка',
      colProfile: 'Профиль',
      colResources: 'Ресурсы',
      colState: 'Состояние',
      colMount: 'Монтирование',
      colExpiry: 'Истекает (UTC)',
      sessionsEmpty: 'Сейчас нет выделенных VM-сессий.',
      capacityUnit: 'свободно',
      capacityEmpty: 'Ни один профиль не сообщает квоту сессий.',
      capacityIncomplete: 'Один или несколько хостов не удалось посчитать; цифры ниже неполные.',
      profilesTitle: 'Профили ресурсов',
      profilesEmpty: 'Профили ресурсов не настроены.',
      mountPoint: 'Точка монтирования',
      expandSession: 'Раскрыть карточку сессии {sid}',
      collapseSession: 'Свернуть карточку сессии {sid}',
      connected: 'Подключено',
      disconnected: 'Отключено',
      memoryUnit: 'МБ',
      diskUnit: 'ГБ',
      importSection: 'Импорт из устаревших настроек',
      importButton: 'Импортировать старые настройки',
      importHint: 'Просмотрите настройки устаревшего vm-session-toolkit и перенесите их в эту форму на проверку. Импортируются только имена ссылок — литералы токенов никогда не участвуют в этом действии — а устаревший плагин и его строка MCP остаются нетронутыми.',
      importPreviewTitle: 'Проверьте значения для импорта',
      importNothing: 'Настройки устаревшего vm-session-toolkit не найдены; ничего не будет перенесено.',
      confirmImport: 'Перенести',
      cancelImport: 'Отмена',
    }

    /**
     * Build the SettingsForm chrome labels from the locale binder.
     * @param t - the bound translation function.
     * @returns the label set SettingsForm expects.
     */
    function formLabels(t) {
      return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
    }

    /**
     * The message of a thrown error or a transport envelope's error field,
     * verbatim, so a credentials refusal reaches the user unchanged.
     * @param error - the thrown error, the envelope's error field, or nothing.
     * @returns a human-readable message.
     */
    function errorMessage(error) {
      if (error === null || error === undefined) return 'the credentials store refused the operation'
      if (typeof error === 'string') return error
      if (typeof error.message === 'string' && error.message !== '') return error.message
      return String(error)
    }

    /**
     * Derive the wrapper source mode from committed configuration: an
     * explicit path wins, then an environment variable name, else the PATH
     * default.
     * @param value - the committed configuration snapshot (possibly undefined).
     * @returns 'path', 'env', or 'default'.
     */
    function deriveExecMode(value) {
      if (String(value?.execBin ?? '').trim() !== '') return 'path'
      if (String(value?.execBinEnv ?? '').trim() !== '') return 'env'
      return 'default'
    }

    /**
     * Identity of the committed wrapper fields, to tell an external change
     * apart from this page's own staged edits.
     * @param value - the committed configuration snapshot (possibly undefined).
     * @returns a canonical string form of the two wrapper fields.
     */
    function execKey(value) {
      return JSON.stringify([String(value?.execBin ?? ''), String(value?.execBinEnv ?? '')])
    }

    /**
     * Locale key of the preview label for each importable settings field.
     */
    const IMPORT_LABELS = {
      mcpHost: 'hostLabel',
      mcpPort: 'portLabel',
      mcpTokenEnv: 'tokenEnvLabel',
      execBin: 'execBinLabel',
      execBinEnv: 'execBinEnvLabel',
    }

    /**
     * Build the legacy-import preview from one legacy settings snapshot: only
     * fields carrying a non-empty value are proposed, so confirming never
     * blanks a field the operator already set. Token literals are never among
     * them — the snapshot carries configuration text (host, port, reference
     * names, wrapper paths) only, never credential values.
     * @param legacyValue - the legacy scope's committed value (possibly undefined).
     * @returns `{found, entries}`; each entry is `{field, proposed}` with a
     *   trimmed string proposal. `found` is false when nothing is importable.
     */
    function buildLegacyPreview(legacyValue) {
      const source = legacyValue !== null && typeof legacyValue === 'object' ? legacyValue : {}
      const entries = []
      for (const field of IMPORT_FIELDS) {
        const raw = source[field]
        if (raw === null || raw === undefined) continue
        const proposed = String(raw).trim()
        if (proposed === '') continue
        entries.push({ field, proposed })
      }
      return { found: entries.length > 0, entries }
    }

    /** Injected stylesheet id for the page's custom (non-primitive) pieces. */
    const STYLE_ID = 'dsh-avs-toolkit-styles'

    /** Styles for the mode selector, the settings disclosure and the live-state info area; theme tokens match the settings fields. */
    const STYLES = `
.vst-field { display: flex; flex-direction: column; gap: 6px; }
.vst-field-label { font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.vst-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.vst-selector { display: inline-flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; height: 34px; padding: 0 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); font: inherit; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-label-primary); text-align: start; cursor: pointer; }
.vst-selector:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.vst-selector:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
@media (hover: hover) { .vst-selector:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.vst-selector-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vst-chevron { flex: none; color: var(--dsw-alias-label-tertiary); }
.vst-disclosure { margin: 0 0 20px; }
.vst-disclosure-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 6px 0; border: 0; background: none; font: inherit; font-size: 15px; font-weight: 600; line-height: 1.4; color: var(--dsw-alias-label-primary); text-align: start; cursor: pointer; }
.vst-disclosure-toggle:focus-visible { outline: none; color: var(--dsw-alias-state-business-primary); }
.vst-disclosure-title { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.vst-chevron-open { transform: rotate(180deg); }
/* Shared card surface: info blocks, the settings form body and friends. */
.vst-card { padding: 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); }
.vst-settings-card { padding: 14px; }
.vst-info { display: grid; gap: 12px; margin: 0 0 20px; }
.vst-info-head { display: flex; align-items: center; gap: 8px; }
.vst-status-icon { display: inline-flex; flex: none; align-items: center; }
.vst-status-connected { color: var(--dsw-alias-state-success-primary); }
.vst-status-disconnected { color: var(--dsw-alias-state-warn-primary); }
.vst-status-error { color: var(--dsw-alias-state-error-primary); }
.vst-info-hint { flex: 1; min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.vst-info-block { display: grid; gap: 8px; }
.vst-info-title { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.vst-error { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
/* Icon-only circular button (refresh / retry). */
.vst-icon-button { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 50%; background: none; color: var(--dsw-alias-label-secondary); cursor: pointer; }
@media (hover: hover) { .vst-icon-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.vst-icon-button:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }
.vst-icon-button:disabled { opacity: 0.4; cursor: default; }
.vst-glyph { display: inline-flex; flex: none; align-items: center; color: var(--dsw-alias-label-tertiary); }
/* Sessions: one expandable card per row. */
.vst-session-list { display: grid; gap: 8px; }
.vst-session-card { border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); overflow: hidden; }
.vst-session-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; border: 0; background: none; font: inherit; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-label-primary); text-align: start; cursor: pointer; }
@media (hover: hover) { .vst-session-row:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.vst-session-row:focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary); outline-offset: -1px; }
.vst-session-sid { flex: none; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.vst-session-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vst-session-profile { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.vst-session-details { display: grid; gap: 6px; padding: 8px 10px 10px; border-top: 0.5px solid var(--dsw-alias-border-l2); font-size: 12px; line-height: 1.6; }
.vst-detail-row { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); }
.vst-detail-label { flex: none; min-width: 96px; color: var(--dsw-alias-label-tertiary); }
.vst-resources { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; min-width: 0; }
.vst-resource { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
/* State pills. */
.vst-pill { display: inline-flex; flex: none; align-items: center; padding: 1px 8px; border: 0.5px solid transparent; border-radius: 999px; font-size: 12px; line-height: 1.6; white-space: nowrap; }
.vst-pill-running { color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-state-success-tertiary); }
.vst-pill-stopped { color: var(--dsw-alias-label-secondary); border-color: var(--dsw-alias-border-l2); }
.vst-pill-other { color: var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-tertiary); }
.vst-pill-mounted { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.vst-pill-unmounted { color: var(--dsw-alias-label-tertiary); border-color: var(--dsw-alias-border-l2); }
.vst-pill-failed { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.vst-pill-pending { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
.vst-pill-transport { color: var(--dsw-alias-label-secondary); border-color: var(--dsw-alias-border-l2); }
/* Capacity/profiles tiles: roomy, centred grids (operator: 96 -> 160). */
.vst-block-body { display: grid; gap: 8px; }
.vst-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px; }
.vst-tile { display: grid; gap: 4px; padding: 8px 4px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); text-align: center; }
.vst-tile-full { opacity: 0.55; }
/* Available profiles (free > 0) read green in the pill vocabulary family. */
.vst-tile-available { border-color: var(--dsw-alias-state-success-primary); }
.vst-tile-available .vst-glyph { color: var(--dsw-alias-state-success-primary); }
/* One horizontal figure strip per tile: compact gaps and smaller glyphs keep
 * the widest real profile (six-digit MB) inside the 160px floor track — verified
 * against the live inventory, ~10px slack at floor width. */
.vst-tile .vst-resources { justify-content: center; flex-wrap: nowrap; gap: 0 4px; font-size: 12px; }
.vst-tile .vst-resource { gap: 3px; }
.vst-tile .vst-glyph svg { width: 12px; height: 12px; }
/* Name carries the size resource values used before the swap (16px);
 * values carry the name's old size (12px); "N free" sits arithmetically
 * between the two. */
.vst-tile-name { font-size: 16px; font-weight: 600; line-height: 1.5; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.vst-tile-value { font-size: calc((16px + 12px) / 2); line-height: 1.5; color: var(--dsw-alias-label-secondary); }
`

    /**
     * Inject the stylesheet once per document; repeated mounts (HMR) reuse it.
     */
    function ensureStyles() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = STYLES
      document.head.appendChild(style)
    }

    /**
     * Mode selector: a trigger button plus the primitives menu, matching the
     * settings pages' dropdown pattern.
     * @param props - id, labelledBy, valueLabel, selectedId, items, disabled, onSelect.
     * @returns the element tree.
     */
    function Dropdown(props) {
      const [open, setOpen] = React.useState(false)
      const trigger = React.useRef(null)
      const shown = open && !props.disabled
      const valueId = `${props.id}-value`
      const anchor = h('button', {
        ref: trigger,
        id: props.id,
        type: 'button',
        className: 'vst-selector',
        'aria-haspopup': 'menu',
        'aria-expanded': shown,
        'aria-labelledby': `${props.labelledBy} ${valueId}`,
        disabled: props.disabled,
        onClick: () => { setOpen((value) => !value) },
      },
        h('span', { id: valueId, className: 'vst-selector-label' }, props.valueLabel),
        h(IconChevronDownOutlineRegular, { className: 'vst-chevron' }),
      )
      return h(Menu, {
        open: shown,
        onClose: () => { setOpen(false) },
        items: props.items,
        selectedId: props.selectedId,
        onSelect: (id) => {
          trigger.current?.focus({ preventScroll: true })
          setOpen(false)
          if (id !== props.selectedId) props.onSelect(id)
        },
        portal: true,
        autoFocus: true,
        minWidthFromAnchor: true,
        anchor,
      })
    }

    /**
     * Remote methods the host bridge serves, in call order. `status` gates
     * the info area and takes no arguments; the three data reads share one
     * optional `{forceRefresh}` options bag.
     */
    const BRIDGE_METHODS = ['status', 'sessions', 'capacity', 'profiles']

    /**
     * Strict parameter codec stub for one handcrafted bridge descriptor.
     * Only the Host decodes wire arguments — its gateway derives the contract
     * from the service's source text (SRC mode) — so the client passes the
     * options bag through opaquely and the factory is never called; the
     * throwing body documents that instead of pretending to decode.
     * @param method - the remote method name.
     * @returns the codec descriptor entry.
     */
    function bridgeOptionsCodec(method) {
      return {
        mode: 'strict',
        typeSymbol: `${BUNDLE_PACKAGE}/${BRIDGE_REMOTE_NS}/${method}/options`,
        create: () => {
          throw new Error(`dsh-avs-toolkit: ${method} options are decoded by the Host`)
        },
      }
    }

    /**
     * The self-mount contribution for the bridge namespace: one direct-mode
     * descriptor per method, registered under this bundle's package name so
     * the registry frees ids and the package slot together on dispose. Ids
     * must be globally unique per client process; the `$mount` effect is owned
     * by this plugin's fiber, so an HMR remount tears the old namespace down
     * before the new contribution registers.
     * @returns the `{package, descriptors}` contribution.
     */
    function bridgeContribution() {
      return {
        package: BUNDLE_PACKAGE,
        descriptors: BRIDGE_METHODS.map(method => ({
          id: `${BUNDLE_PACKAGE}#${BRIDGE_REMOTE_NS}/${method}`,
          service: BRIDGE_REMOTE_NS,
          namespace: BRIDGE_REMOTE_NS,
          method,
          invocation: { kind: 'direct' },
          parameters: method === 'status' ? [] : [{ name: 'options', wire: 'options', source: 'json', codec: bridgeOptionsCodec(method) }],
          result: { mode: 'src-json' },
        })),
      }
    }

    /** A block that has never read (or no longer reads): hidden, not failed. */
    function idleBlock() {
      return { state: 'idle', value: undefined, error: '' }
    }

    /**
     * Translate one bridge call answer into a renderable block state: the
     * envelope's own error text reaches the user verbatim, a gated read
     * (`available: false`, the MCP tool is unregistered) becomes its own
     * state, and anything else unexpected fails loudly.
     * @param call - thunk performing one namespaced remote call.
     * @returns the block state, resolved (never rejects).
     */
    async function bridgeBlock(call) {
      try {
        const response = await call()
        if (response === null || typeof response !== 'object') throw new Error('the Host returned no data')
        if (response.ok === false) throw new Error(errorMessage(response.error))
        const value = response.value
        if (value !== null && typeof value === 'object' && value.available === false) {
          return { state: 'unavailable', value: undefined, error: '' }
        }
        return { state: 'ready', value, error: '' }
      } catch (error) {
        return { state: 'error', value: undefined, error: errorMessage(error) }
      }
    }

    /**
     * Client half of the settings bridge: mounts the `avsToolkit`
     * namespace through `remote.$mount`, then reads status and the three data
     * blocks into a snapshot store. Reads coalesce client-side like the host
     * does; a failed or refused mount marks the controller unavailable and
     * the info area renders nothing for it.
     */
    class ToolkitBridgeController {
      /**
       * @param ctx - the client plugin context (`remote` resolves the namespace).
       */
      constructor(ctx) {
        this.ctx = ctx
        this.disposed = false
        /** 'mounting' | 'ready' | 'unavailable'. */
        this.phase = 'mounting'
        this.ensureFlight = undefined
        this.loadFlight = undefined
        this.statusBlock = idleBlock()
        this.sessionsBlock = idleBlock()
        this.capacityBlock = idleBlock()
        this.profilesBlock = idleBlock()
        this.refreshing = false
        this.store = createSnapshotStore(this.snapshot())
      }

      /** Release the controller; late answers find `disposed` and drop. */
      dispose() {
        this.disposed = true
        this.ensureFlight = undefined
        this.loadFlight = undefined
      }

      /** The live snapshot published to the section's hook. */
      snapshot() {
        return {
          phase: this.phase,
          status: this.statusBlock,
          sessions: this.sessionsBlock,
          capacity: this.capacityBlock,
          profiles: this.profilesBlock,
          refreshing: this.refreshing,
        }
      }

      /** Publish the current snapshot unless disposed. */
      publish() {
        if (this.disposed) return
        this.store.set(this.snapshot())
      }

      /**
       * The bridge namespace service, or undefined when it is not mounted (or
       * the host half never installed it). Remote namespaces are cordis
       * services keyed `remote.<ns>` — a child fiber of the Remote service
       * provides them globally through its own context, so property access on
       * `ctx.remote` never resolves them; the scoped `ctx.get` lookup is the
       * supported read and answers undefined while no fiber provides the key.
       * @returns the namespaced remote face, or undefined.
       */
      namespace() {
        try {
          return this.ctx.get(`remote.${BRIDGE_REMOTE_NS}`)
        } catch {
          return undefined
        }
      }

      /**
       * Idempotent bootstrap, called when the section mounts: mount the
       * contribution once (a second surface joins the same flight), then run
       * the first load. Concurrent callers coalesce.
       * @returns a promise settled once the namespace state is known and the
       *   first load finished (or was skipped as unavailable).
       */
      ensure() {
        if (this.disposed) return Promise.resolve()
        if (this.ensureFlight !== undefined) return this.ensureFlight
        this.ensureFlight = this.runEnsure().finally(() => { this.ensureFlight = undefined })
        return this.ensureFlight
      }

      /** Mount the namespace when missing, then load. */
      async runEnsure() {
        const remote = this.ctx.remote
        if (remote === undefined || typeof remote.$mount !== 'function') {
          this.phase = 'unavailable'
          this.publish()
          return
        }
        if (this.namespace() === undefined) {
          // A duplicate registration (an HMR remount that outran the previous
          // fiber's teardown) refuses here; the namespace check below decides.
          try {
            await remote.$mount(bridgeContribution())
          } catch { /* fall through to the namespace check */ }
        }
        if (this.disposed) return
        if (this.namespace() === undefined) {
          this.phase = 'unavailable'
          this.publish()
          return
        }
        this.phase = 'ready'
        this.publish()
        await this.load(false)
      }

      /**
       * Read status, then — only while configured — the three data blocks.
       * Concurrent callers coalesce into the in-flight load; a forced call
       * joins it like the host bridge does.
       * @param force - pass `{forceRefresh: true}` down to the data reads.
       * @returns the load promise (resolved even when unavailable).
       */
      load(force = false) {
        if (this.disposed || this.phase !== 'ready') return Promise.resolve()
        if (this.loadFlight !== undefined) return this.loadFlight
        this.loadFlight = this.runLoad(Boolean(force)).finally(() => { this.loadFlight = undefined })
        return this.loadFlight
      }

      /** One full read cycle; every failure lands in a block, never throws. */
      async runLoad(force) {
        const ns = this.namespace()
        if (ns === undefined) {
          this.phase = 'unavailable'
          this.publish()
          return
        }
        this.refreshing = true
        this.publish()
        try {
          // The status summary gates the whole info area and is never cached
          // host-side, so it is re-read on every load.
          let statusBlock
          try {
            const response = await ns.status()
            if (this.disposed) return
            if (response === null || typeof response !== 'object') throw new Error('the Host returned no data')
            if (response.ok === false) throw new Error(errorMessage(response.error))
            statusBlock = { state: 'ready', value: response.value, error: '' }
          } catch (error) {
            statusBlock = { state: 'error', value: undefined, error: errorMessage(error) }
          }
          if (this.disposed) return
          this.statusBlock = statusBlock
          this.publish()
          const configured = statusBlock.state === 'ready' && statusBlock.value?.configured === true
          if (!configured) {
            // Not connected (or not knowable): the info area stays hidden and
            // the data blocks retire to idle instead of reading blind.
            this.sessionsBlock = idleBlock()
            this.capacityBlock = idleBlock()
            this.profilesBlock = idleBlock()
            this.publish()
            return
          }
          const options = force ? { forceRefresh: true } : undefined
          this.sessionsBlock = { state: 'loading', value: undefined, error: '' }
          this.capacityBlock = { state: 'loading', value: undefined, error: '' }
          this.profilesBlock = { state: 'loading', value: undefined, error: '' }
          this.publish()
          const [sessions, capacity, profiles] = await Promise.all([
            bridgeBlock(() => ns.sessions(options)),
            bridgeBlock(() => ns.capacity(options)),
            bridgeBlock(() => ns.profiles(options)),
          ])
          if (this.disposed) return
          this.sessionsBlock = sessions
          this.capacityBlock = capacity
          this.profilesBlock = profiles
          this.publish()
        } finally {
          this.refreshing = false
          this.publish()
        }
      }
    }

    /**
     * Controller for the toolkit settings page: one settings form model over
     * the plugin's volatile fields, the two mode selects, and the token
     * virtual field whose write callback stores the literal in the credentials
     * domain.
     */
    class ToolkitController {
      /**
       * @param scope - the bound settings scope for the toolkit namespace.
       * @param ctx - the client plugin context (remote.credentials answers the token reads/writes).
       * @param bridge - the settings bridge controller; a successful save re-reads it.
       */
      constructor(scope, ctx, bridge) {
        this.scope = scope
        this.ctx = ctx
        this.bridge = bridge
        this.disposed = false
        this.credentialReadSequence = 0
        this.credentialReadQueued = false
        this.droppingDraft = false
        this.form = new SettingsFormModel(scope, [
          {
            ...settingsTextField('mcpHost'),
            parse: (text) => {
              const value = text.trim().toLowerCase()
              if (value === '') return { kind: 'clear' }
              return LOOPBACK_HOSTS.has(value) ? { kind: 'set', value } : undefined
            },
          },
          {
            ...settingsNumberField('mcpPort'),
            parse: (text) => {
              if (text.trim() === '') return { kind: 'clear' }
              const value = Number(text)
              return Number.isInteger(value) && value >= 1 && value <= 65535 ? { kind: 'set', value } : undefined
            },
          },
          settingsTextField('mcpTokenEnv'),
          settingsTextField('execBin'),
          settingsTextField('execBinEnv'),
        ], [{ field: TOKEN_FIELD, write: text => this.writeToken(text) }])
        this.execMode = deriveExecMode(this.scope.getSnapshot().value)
        this.execCommittedKey = execKey(this.scope.getSnapshot().value)
        this.credential = { ref: this.ref(), configured: false, writable: true }
        this.draftRef = this.ref()
        this.savingRef = this.draftRef
        /** Legacy-import preview state; see beginLegacyImport and friends. */
        this.legacyImport = { open: false, found: false, entries: [] }
        this.store = createSnapshotStore(this.projection())
        this.unsubscribe = [
          this.form.bind(() => this.form.shell()).subscribe(() => { this.publish() }),
          scope.subscribe(() => { this.queueCredentialRead() }),
        ]
        if (this.tokenMode() === 'stored') void this.readCredential()
      }

      /** Release subscriptions and stop queued reads or late answers from publishing. */
      dispose() {
        this.disposed = true
        for (const off of this.unsubscribe) off()
        this.form.dispose()
      }

      /**
       * The active token mode, derived from the staged mcpTokenEnv text: an
       * empty name means the stored (paste) mode, any name the env mode.
       * @returns 'stored' or 'env'.
       */
      tokenMode() {
        return String(this.form.field('mcpTokenEnv')?.text ?? '').trim() === '' ? 'stored' : 'env'
      }

      /**
       * The credential reference the token control addresses, previewing the
       * post-save state: the staged name, or the default reference in the
       * stored mode.
       * @returns the credential reference.
       */
      ref() {
        return String(this.form.field('mcpTokenEnv')?.text ?? '').trim() || DEFAULT_TOKEN_REF
      }

      /**
       * Whether the connection looks configured from this page's point of
       * view, which is what the settings disclosure opens against: stored
       * mode answers with the credential state just read from the Host; a
       * named reference in environment mode counts as configured on its own
       * (the page cannot resolve the variable, and naming one is the
       * operator's declaration of intent). This deliberately previews the
       * staged state — the info area's visibility waits for the bridge's
       * server-side status instead.
       * @returns true when the settings point at a configured connection.
       */
      isConfigured() {
        if (this.tokenMode() === 'stored') return this.credential.configured
        return String(this.form.field('mcpTokenEnv')?.text ?? '').trim() !== ''
      }

      /**
       * Republish after a form or scope change. Keeps the wrapper selection
       * aligned with external changes, retires stale token drafts, and refreshes
       * the credential status while the stored mode is active.
       */
      publish() {
        // Dropping a draft stages an edit, which republishes; publish once after it.
        if (this.droppingDraft) return
        // An external change to the wrapper fields retires this page's
        // selection, but only while nothing is staged here.
        const key = execKey(this.scope.getSnapshot().value)
        if (key !== this.execCommittedKey) {
          this.execCommittedKey = key
          if (!this.form.shell().dirty) this.execMode = deriveExecMode(this.scope.getSnapshot().value)
        }
        this.dropStaleTokenDraft()
        if (this.tokenMode() === 'stored') {
          const ref = this.ref()
          if (ref !== this.credential.ref) {
            this.resetCredentialReference(ref)
            this.queueCredentialRead()
          }
        }
        this.store.set(this.projection())
      }

      /** Clear a draft that belongs to a reference the control no longer addresses. */
      dropStaleTokenDraft() {
        if (this.form.field(TOKEN_FIELD).text === '') return
        if (this.draftRef === this.ref()) return
        this.droppingDraft = true
        try {
          this.form.actions().edit(TOKEN_FIELD, '')
        } finally {
          this.droppingDraft = false
        }
      }

      /**
       * Stage a token draft for the reference the control addresses now.
       * @param text - the draft text.
       */
      editToken(text) {
        if (this.tokenMode() !== 'stored') return
        this.draftRef = this.ref()
        this.form.actions().edit(TOKEN_FIELD, text)
      }

      /**
       * Stage the token mode switch: the stored mode clears the reference name
       * (the header then resolves the default), the env mode seeds the
       * conventional name when none is staged yet.
       * @param mode - 'stored' or 'env'.
       */
      setTokenSource(mode) {
        const text = String(this.form.field('mcpTokenEnv')?.text ?? '').trim()
        if (mode === 'stored') {
          if (text !== '') this.form.actions().edit('mcpTokenEnv', '')
        } else if (text === '') {
          this.form.actions().edit('mcpTokenEnv', DEFAULT_TOKEN_REF)
        }
      }

      /**
       * Stage the wrapper mode switch: each mode keeps its own field and
       * clears the other, and the env mode seeds the conventional name when
       * none is staged yet.
       * @param mode - 'default', 'path', or 'env'.
       */
      setExecSource(mode) {
        this.execMode = mode
        const text = (field) => String(this.form.field(field)?.text ?? '').trim()
        const actions = this.form.actions()
        if (mode === 'default') {
          if (text('execBin') !== '') actions.edit('execBin', '')
          if (text('execBinEnv') !== '') actions.edit('execBinEnv', '')
        } else if (mode === 'path') {
          if (text('execBinEnv') !== '') actions.edit('execBinEnv', '')
        } else {
          if (text('execBin') !== '') actions.edit('execBin', '')
          if (text('execBinEnv') === '') actions.edit('execBinEnv', DEFAULT_EXEC_ENV_NAME)
        }
      }

      /**
       * Open the legacy-import preview: read the legacy plugin's committed
       * settings and propose only their non-empty fields. Stages nothing yet;
       * a missing or unreadable legacy scope reads as "not found" rather than
       * an error, so the action degrades to a manual-entry review panel.
       */
      beginLegacyImport() {
        let legacyValue
        try {
          const legacyScope = this.ctx.configForms.get(LEGACY_NS)
          legacyValue = legacyScope?.getSnapshot?.().value
        } catch {
          legacyValue = undefined
        }
        const preview = buildLegacyPreview(legacyValue)
        this.legacyImport = { open: true, found: preview.found, entries: preview.entries }
        this.store.set(this.projection())
      }

      /**
       * Confirm the preview: stage every proposed value into the form as a
       * draft edit — the operator still commits with Save, so nothing is
       * written behind their back. The wrapper mode follows the staged exec
       * fields when any exec proposal exists. No credential literal is read
       * or written, and the legacy plugin, its MCP row and the legacy
       * settings document are never touched.
       */
      confirmLegacyImport() {
        const preview = this.legacyImport
        if (!preview.open) return
        const actions = this.form.actions()
        const staged = {}
        for (const entry of preview.entries) {
          actions.edit(entry.field, entry.proposed)
          staged[entry.field] = entry.proposed
        }
        // The wrapper mode follows the staged exec fields: an explicit path
        // wins, then an env name; without either proposal the current mode
        // stands.
        if (staged.execBin !== undefined || staged.execBinEnv !== undefined) {
          this.execMode = deriveExecMode({
            execBin: staged.execBin ?? this.form.field('execBin')?.text ?? '',
            execBinEnv: staged.execBinEnv ?? this.form.field('execBinEnv')?.text ?? '',
          })
        }
        this.legacyImport = { open: false, found: preview.found, entries: preview.entries }
        this.store.set(this.projection())
      }

      /**
       * Cancel the preview: close it and leave every committed and staged
       * value exactly as it was.
       */
      cancelLegacyImport() {
        if (!this.legacyImport.open) return
        this.legacyImport = { ...this.legacyImport, open: false }
        this.store.set(this.projection())
      }

      /** Build the page snapshot from the form shell, its fields, and the credential view. */
      projection() {
        const shell = this.form.shell()
        return {
          available: shell.available,
          writable: shell.writable,
          dirty: shell.dirty,
          invalid: shell.invalid,
          saving: shell.saving,
          failed: shell.failed,
          mcpHost: this.form.field('mcpHost'),
          mcpPort: this.form.field('mcpPort'),
          mcpTokenEnv: this.form.field('mcpTokenEnv'),
          execBin: this.form.field('execBin'),
          execBinEnv: this.form.field('execBinEnv'),
          tokenMode: this.tokenMode(),
          execMode: this.execMode,
          token: {
            text: this.form.field(TOKEN_FIELD).text,
            ref: this.credential.ref,
            configured: this.credential.configured,
            writable: this.credential.writable,
          },
          legacyImport: this.legacyImport,
        }
      }

      /** Reset the credential view when the addressed reference changes. */
      resetCredentialReference(ref) {
        this.credential = { ref, configured: false, writable: true }
        this.credentialReadSequence++
      }

      /** Combine publications into one coalesced credential read. */
      queueCredentialRead() {
        if (this.credentialReadQueued) return
        this.credentialReadQueued = true
        queueMicrotask(() => {
          this.credentialReadQueued = false
          void this.readCredential()
        })
      }

      /**
       * Ask the credentials domain about the reference the token control names
       * (plus one just written, when given).
       * @param written - a reference written during this save, if any.
       * @returns the describe views, or undefined when the read failed.
       */
      async readCredential(written) {
        const ref = this.ref()
        if (ref !== this.credential.ref) {
          this.resetCredentialReference(ref)
          this.store.set(this.projection())
        }
        const sequence = ++this.credentialReadSequence
        const names = [...new Set([ref, ...(written === undefined ? [] : [written])])]
        const response = await this.ctx.remote.credentials.describe(names)
        // dispose() can run during the await.
        if (this.disposed || !response.ok) return undefined
        const views = response.value
        if (sequence !== this.credentialReadSequence) return views
        if (ref !== this.ref()) {
          // The reference changed outside a publication: drop this answer.
          this.publish()
          return views
        }
        const view = views[ref]
        // An unknown reference is treated as writable: the control stays usable
        // and the Host is what refuses, rather than the page guessing a refusal.
        const next = { ref, configured: view?.configured ?? false, writable: view?.writable ?? true }
        if (next.configured !== this.credential.configured || next.writable !== this.credential.writable) {
          this.credential = next
          this.publish()
        }
        return views
      }

      /**
       * Re-read after the Host reports a change to the reference this page
       * watches: a token written elsewhere (another page, the CLI) changes no
       * settings section, so this is the only signal.
       * @param ref - the reference the Host reports as changed.
       */
      refreshCredential(ref) {
        if (this.tokenMode() !== 'stored') return
        if (ref !== this.credential.ref) return
        void this.readCredential()
      }

      /**
       * Persist the whole form: staged settings fields commit in place, and
       * the token draft writes through the credentials domain under the
       * reference its draft belonged to when the save started.
       */
      async save() {
        const state = this.projection()
        if (!state.available || state.invalid || state.saving) return
        if (!this.form.shell().dirty) return
        this.savingRef = this.draftRef
        await this.form.save()
        // A committed save can change what the info area shows (a fresh token
        // configures the connection, a new host/port moves its URL), so a
        // successful one re-reads the bridge. Failures land in the form shell
        // and leave the last good read standing.
        if (!this.form.shell().failed) this.onSaved?.()
      }

      /**
       * Write the staged token under the reference its draft belonged to when
       * the save started, then verify the end state: the store must accept the
       * write and report the reference configured afterwards. An already
       * configured credential is not proof that its replacement succeeded, so
       * a refusal or an unconfirmed state fails the save instead of looking
       * like success.
       * @param value - the staged credential literal.
       * @returns true once the store confirms the credential.
       */
      async writeToken(value) {
        const ref = this.savingRef
        await this.mutateCredential(() => this.ctx.remote.credentials.set(ref, value), 'storing the token')
        const views = await this.readCredential(ref)
        if (!views?.[ref]?.configured) {
          throw new Error(`the credentials store did not confirm ${ref} after the write`)
        }
        return true
      }

      /**
       * Remove the stored token so the connection falls back to the launch
       * environment (and .env files) for the addressed reference. The removal
       * counts as done only when the reference reports unconfigured afterwards,
       * whatever the store answered for the call itself.
       */
      async clearToken() {
        const ref = this.ref()
        try {
          await this.mutateCredential(() => this.ctx.remote.credentials.unset(ref), 'removing the token')
        } catch (error) {
          // The store may refuse a removal (e.g. an unknown reference); the
          // end state below is the authority.
          if ((await this.credentialState(ref)) !== false) throw error
          return
        }
        if ((await this.credentialState(ref)) !== false) {
          throw new Error(`the credentials store still reports ${ref} configured after the removal`)
        }
      }

      /**
       * Run one credentials mutation and translate every refusal into an
       * error carrying the store's own message: the transport answers a
       * rejected call with a `{ok: false, error}` envelope and may also
       * throw, and a silent failure here would read as a successful save.
       * @param mutate - thunk performing the remote mutation.
       * @param what - gerund naming the operation, for the error message.
       */
      async mutateCredential(mutate, what) {
        let result
        try {
          result = await mutate()
        } catch (error) {
          throw new Error(`failed ${what}: ${errorMessage(error)}`, { cause: error })
        }
        if (result !== null && typeof result === 'object' && result.ok === false) {
          throw new Error(`failed ${what}: ${errorMessage(result.error)}`)
        }
      }

      /**
       * The configured state of one reference, or undefined when the read
       * itself failed.
       * @param ref - the credential reference.
       * @returns true, false, or undefined.
       */
      async credentialState(ref) {
        const response = await this.ctx.remote.credentials.describe([ref])
        if (!response?.ok) return undefined
        return response.value?.[ref]?.configured ?? false
      }

      /** Build the face both surfaces' slot registrations inject. */
      inject() {
        return {
          hooks: { avsToolkit: this.store, avsToolkitBridge: this.bridge.store },
          edit: (field, text) => {
            if (field === TOKEN_FIELD) { this.editToken(text); return }
            this.form.actions().edit(field, text)
          },
          resetField: (field) => { this.form.actions().resetField(field) },
          setTokenSource: (mode) => { this.setTokenSource(mode) },
          setExecSource: (mode) => { this.setExecSource(mode) },
          // Legacy-import preview/confirm/cancel: the action stages draft
          // edits only; committing still goes through save().
          beginLegacyImport: () => this.beginLegacyImport(),
          confirmLegacyImport: () => this.confirmLegacyImport(),
          cancelLegacyImport: () => this.cancelLegacyImport(),
          save: () => this.save(),
          discard: () => { this.form.actions().discard() },
          // A removal failure has no form-level failed state (it is not part
          // of the save); the refusal is logged, and the button's own state
          // (still configured) shows that nothing was claimed.
          clearToken: () => this.clearToken().catch((error) => {
            console.error(`dsh-avs-toolkit: token removal failed: ${error?.message ?? error}`)
          }),
          // Live-state controls of the settings section's info area.
          ensureInfo: () => this.bridge.ensure(),
          refreshInfo: () => this.bridge.load(true),
          settingsInitiallyOpen: () => !this.isConfigured(),
        }
      }
    }

    /**
     * The toolkit settings page.
     * @param props - renderer-bound props: locale binder, view kind, and the
     * injected controller face (hook, edit, resetField, setTokenSource,
     * setExecSource, save, discard, clearToken).
     * @returns the element tree.
     */
    function ToolkitPage(props) {
      const t = props.t
      const state = props.useAvsToolkit(snapshot => snapshot)
      if (props.view === 'summary') return h('p', null, t('description'))
      const disabled = !state.writable || state.saving
      const tokenDisabled = !state.token.writable || state.saving
      const valueField = (id, label, hint, fieldState, name, invalidLabel) => h(SettingsValueField, {
        id,
        label,
        hint,
        numeric: name === 'mcpPort',
        overriddenLabel: t('overridden'),
        resetLabel: t('reset'),
        invalidLabel,
        disabled,
        ...fieldState,
        onEdit: (text) => { props.edit(name, text) },
        onReset: () => { props.resetField(name) },
      })
      const tokenStored = state.tokenMode === 'stored'
      const tokenOptionLabel = tokenStored ? t('tokenStoredOption') : t('tokenEnvOption')
      const execOptionLabel = { default: t('execDefaultOption'), path: t('execPathOption'), env: t('execEnvOption') }[state.execMode] ?? t('execDefaultOption')
      // Both surfaces present the same form behind the same disclosure: it
      // opens when the connection does not look configured yet (the operator
      // is mid-setup) and starts collapsed once it is.
      return h(SettingsDisclosure, { title: t('settingsHeading'), initialOpen: props.settingsInitiallyOpen },
        h('div', { className: 'vst-card vst-settings-card' },
          h(SettingsForm, {
            labels: formLabels(t),
            state,
            onSave: props.save,
            onDiscard: props.discard,
          },
      h('section', { style: { display: 'grid', gap: '12px', margin: '0 0 20px' } },
        h('h4', { style: { margin: 0 } }, t('mcpSection')),
        valueField('vst-mcp-host', t('hostLabel'), t('hostHint'), state.mcpHost, 'mcpHost', t('invalidHost')),
        valueField('vst-mcp-port', t('portLabel'), t('portHint'), state.mcpPort, 'mcpPort', t('invalidPort')),
        h('div', { className: 'vst-field' },
          h('div', { id: 'vst-token-source-label', className: 'vst-field-label' }, t('tokenSourceLabel')),
          h(Dropdown, {
            id: 'vst-token-source',
            labelledBy: 'vst-token-source-label',
            valueLabel: tokenOptionLabel,
            selectedId: state.tokenMode,
            items: [
              { id: 'stored', label: t('tokenStoredOption') },
              { id: 'env', label: t('tokenEnvOption') },
            ],
            disabled,
            onSelect: props.setTokenSource,
          }),
        ),
        tokenStored
          ? h('div', { style: { display: 'grid', gap: '12px' } },
              h(SettingsSecretField, {
                id: 'vst-mcp-token',
                label: t('tokenLabel'),
                hint: t('tokenStoredHint', { ref: DEFAULT_TOKEN_REF }),
                // The credentials domain accepts a token even when the settings
                // document itself is read-only; they are separate stores with
                // separate refusals. The token's own writability does disable it
                // (a value sourced from the process environment cannot be written
                // from here), and so does a save in flight.
                disabled: tokenDisabled,
                text: state.token.text,
                configured: state.token.configured,
                stateLabel: state.token.configured ? t('tokenSet') : t('tokenUnset'),
                onEdit: (text) => { props.edit(TOKEN_FIELD, text) },
              }),
              h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                h(Button, {
                  disabled: !state.token.configured || tokenDisabled,
                  onClick: props.clearToken,
                }, t('clearToken')),
              ),
            )
          : valueField('vst-mcp-token-env', t('tokenEnvLabel'), t('tokenEnvHint', { defaultRef: DEFAULT_TOKEN_REF }), state.mcpTokenEnv, 'mcpTokenEnv', undefined),
      ),
      h('section', { style: { display: 'grid', gap: '12px' } },
        h('h4', { style: { margin: 0 } }, t('execSection')),
        h('div', { className: 'vst-field' },
          h('div', { id: 'vst-exec-source-label', className: 'vst-field-label' }, t('execSourceLabel')),
          h(Dropdown, {
            id: 'vst-exec-source',
            labelledBy: 'vst-exec-source-label',
            valueLabel: execOptionLabel,
            selectedId: state.execMode,
            items: [
              { id: 'default', label: t('execDefaultOption') },
              { id: 'path', label: t('execPathOption') },
              { id: 'env', label: t('execEnvOption') },
            ],
            disabled,
            onSelect: props.setExecSource,
          }),
          state.execMode === 'default' ? h('p', { className: 'vst-hint' }, t('execDefaultHint')) : null,
        ),
        state.execMode === 'path'
          ? valueField('vst-exec-bin', t('execBinLabel'), t('execBinHint'), state.execBin, 'execBin', undefined)
          : null,
        state.execMode === 'env'
          ? valueField('vst-exec-bin-env', t('execBinEnvLabel'), t('execBinEnvHint', { defaultRef: DEFAULT_EXEC_ENV_NAME }), state.execBinEnv, 'execBinEnv', undefined)
          : null,
      ),
      h('section', { style: { display: 'grid', gap: '12px' } },
        h('h4', { style: { margin: 0 } }, t('importSection')),
        h('p', { className: 'vst-hint' }, t('importHint')),
        state.legacyImport.open
          ? h('div', { className: 'vst-card', style: { display: 'grid', gap: '8px' } },
              h('div', { className: 'vst-info-title' }, t('importPreviewTitle')),
              state.legacyImport.found
                ? h('div', { className: 'vst-session-list' },
                    state.legacyImport.entries.map((entry) => h('div', { key: entry.field, className: 'vst-detail-row' },
                      h('span', { className: 'vst-detail-label' }, t(IMPORT_LABELS[entry.field])),
                      h('span', null, `${displayValue(state[entry.field]?.text)} → ${entry.proposed}`))))
                : h('p', { className: 'vst-hint' }, t('importNothing')),
              h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
                h(Button, { disabled: !state.legacyImport.found || disabled, onClick: props.confirmLegacyImport }, t('confirmImport')),
                h(Button, { disabled, onClick: props.cancelLegacyImport }, t('cancelImport')),
              ),
            )
          : h('div', null,
              h(Button, { disabled, onClick: props.beginLegacyImport }, t('importButton')),
            ),
      )))
      )
    }

    /**
     * The collapsible "Settings" heading both surfaces wrap the form in: a
     * button with the standard disclosure semantics (aria-expanded, chevron)
     * whose open state starts from `initialOpen()` evaluated at mount only —
     * a later credential or mode change never yanks the panel under the
     * operator; the toggle always wins afterwards.
     * @param props - title (bound label), initialOpen thunk, children.
     * @returns the element tree.
     */
    function SettingsDisclosure(props) {
      const [open, setOpen] = React.useState(() => props.initialOpen())
      return h('div', { className: 'vst-disclosure' },
        h('button', {
          type: 'button',
          className: 'vst-disclosure-toggle',
          'aria-expanded': open,
          onClick: () => { setOpen((value) => !value) },
        },
        h('span', { className: 'vst-disclosure-title' },
          glyph(GEAR_ICON_SVG, 'vst-disclosure-glyph'),
          props.title),
        h(IconChevronDownOutlineRegular, { className: open ? 'vst-chevron vst-chevron-open' : 'vst-chevron' }),
        ),
        open ? props.children : null,
      )
    }

    /** Compact monochrome navigation glyph: a session host rack with a status light. */
    const SECTION_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="1.4" y="2.2" width="13.2" height="11.6" rx="2.2" stroke="currentColor" stroke-width="1.2"/><path d="M1.6 5.6h12.8" stroke="currentColor" stroke-width="1.2"/><circle cx="3.8" cy="3.9" r="0.65" fill="currentColor"/><circle cx="5.8" cy="3.9" r="0.65" fill="currentColor"/><path d="M4.4 8.6h4.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M4.4 11h7.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><circle cx="11.9" cy="8.6" r="0.9" fill="currentColor"/></svg>'

    /** Inline glyphs for the polished surfaces — all currentColor, no dependencies. */
    const REFRESH_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>'
    const GEAR_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>'
    const CPU_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="4.4" y="4.4" width="7.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.3"/><rect x="6.9" y="6.9" width="2.2" height="2.2" rx="0.5" fill="currentColor"/><path d="M6.4 1.9v2.5M9.6 1.9v2.5M6.4 11.6v2.5M9.6 11.6v2.5M1.9 6.4h2.5M1.9 9.6h2.5M11.6 6.4h2.5M11.6 9.6h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
    const MEMORY_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="1.8" y="4.2" width="12.4" height="7" rx="1.2" stroke="currentColor" stroke-width="1.3"/><path d="M4.8 6.6v2.2M8 6.6v2.2M11.2 6.6v2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M3.6 11.2v1.6M12.4 11.2v1.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
    const DISK_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><ellipse cx="8" cy="4" rx="5.6" ry="2.1" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 4v8c0 1.16 2.5 2.1 5.6 2.1s5.6-.94 5.6-2.1V4" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8c0 1.16 2.5 2.1 5.6 2.1S13.6 9.16 13.6 8" stroke="currentColor" stroke-width="1.3"/></svg>'
    const STATUS_DOT_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="currentColor"/></svg>'

    /**
     * Render one inline glyph inside a themed span. The SVGs carry
     * `aria-hidden`, so every consumer supplies its own accessible name.
     * @param svg - the glyph markup constant.
     * @param className - extra classes for the wrapper span.
     * @returns the element tree.
     */
    function glyph(svg, className) {
      return h('span', {
        className: `vst-glyph${className === undefined || className === '' ? '' : ` ${className}`}`,
        dangerouslySetInnerHTML: { __html: svg },
      })
    }

    /**
     * Icon-only circular button: a native `<button>` so the aria-label and
     * disabled state ride the control itself (the shared Button primitive
     * offers no icon shape).
     * @param props - glyph markup, accessible label, onClick, disabled.
     * @returns the element tree.
     */
    function IconButton(props) {
      return h('button', {
        type: 'button',
        className: 'vst-icon-button',
        'aria-label': props.label,
        title: props.label,
        disabled: props.disabled === true,
        onClick: props.onClick,
      }, glyph(props.glyph))
    }

    /**
     * One status pill for a session or mount state. Unknown states stay
     * readable: session states fall to the amber "other" pill, mount states
     * to the neutral gray pill; missing values render as an em dash.
     * @param kind - 'state' or 'mount'.
     * @param value - the raw host string (or null/undefined).
     * @returns the pill element.
     */
    function statePill(kind, value) {
      const text = value === null || value === undefined || value === '' ? DASH : String(value)
      let modifier
      if (kind === 'state') {
        modifier = value === 'running' ? 'running' : value === 'stopped' ? 'stopped' : 'other'
      } else {
        modifier = value === 'mounted' ? 'mounted' : value === 'failed' ? 'failed' : value === 'pending' ? 'pending' : 'unmounted'
      }
      return h('span', { className: `vst-pill vst-pill-${modifier}` }, text)
    }

    /**
     * The three resource figures of one session/profile as glyph + value
     * pairs; a missing member reads as an em dash instead of vanishing.
     * The CPU pair is a bare number — the vCPU word was dropped as redundant
     * next to the chip glyph (memory/disk keep their units).
     * @param t - the bound locale function.
     * @param spec - the sanitized `{vcpus, memory_mb, disk_gb}` source.
     * @returns an array of `{icon, text}` entries (always three).
     */
    function resourceEntries(t, spec) {
      return [
        [spec?.vcpus, CPU_ICON_SVG, null],
        [spec?.memory_mb, MEMORY_ICON_SVG, t('memoryUnit')],
        [spec?.disk_gb, DISK_ICON_SVG, t('diskUnit')],
      ].map(([value, icon, unit]) => ({
        icon,
        text: typeof value !== 'number' || !Number.isFinite(value) ? DASH : (unit === null ? String(value) : `${value} ${unit}`),
      }))
    }

    /**
     * Render resource entries as inline glyph + value spans, shared by the
     * sessions detail rows and the merged profile tiles.
     * @param entries - from `resourceEntries`.
     * @returns the inline strip element.
     */
    function resourceViews(entries) {
      return h('span', { className: 'vst-resources' },
        entries.map((entry, index) => h('span', { className: 'vst-resource', key: index }, glyph(entry.icon), entry.text)))
    }

    /**
     * The settings nav icon for this section: the registered id matches the
     * section's, so the shell picks it over the generic fallback. Rendered as
     * an inert inline glyph (the surrounding nav cell owns the accessible
     * label); `active` only tints through the shell's currentColor styling.
     * @returns the element tree.
     */
    function AvsToolkitSectionIcon() {
      return h('span', { dangerouslySetInnerHTML: { __html: SECTION_ICON_SVG } })
    }

    /**
     * One info-area block shell: title plus the block's current state —
     * loading, failure (Host text verbatim), MCP-unavailable note, or the
     * ready body. Idle blocks (never read, or retired while unconfigured)
     * render nothing.
     * @param props - t, title key, block state, and the ready-body renderer.
     * @returns the element tree, or null when hidden.
     */
    function InfoBlock(props) {
      const t = props.t
      const title = h('h5', { className: 'vst-info-title' }, t(props.titleKey))
      const block = props.block
      if (block.state === 'loading') {
        return h('section', { className: 'vst-info-block vst-card' }, title, h('p', { className: 'vst-hint' }, t('loading')))
      }
      if (block.state === 'error') {
        return h('section', { className: 'vst-info-block vst-card' }, title, h('p', { className: 'vst-error' }, `${t('loadFailed')} ${block.error}`))
      }
      if (block.state === 'unavailable') {
        return h('section', { className: 'vst-info-block vst-card' }, title, h('p', { className: 'vst-hint' }, t('toolUnavailable')))
      }
      if (block.state !== 'ready') return null
      return h('section', { className: 'vst-info-block vst-card' }, title, props.body(block.value))
    }

    /**
     * The display form of a registry string: empty, null and undefined all
     * read as an em dash so a card never shows a bare gap.
     * @param value - the raw field value.
     * @returns the display string.
     */
    function displayValue(value) {
      return value === null || value === undefined || value === '' ? DASH : String(value)
    }

    /**
     * The head-row status state for a bridge snapshot: 'error' when the
     * status read failed, 'connected' while it reports a configured
     * connection, 'disconnected' otherwise (the area hides itself in that
     * last case, so the amber state is only reachable defensively).
     * @param bridge - the bridge snapshot.
     * @returns 'connected' | 'disconnected' | 'error'.
     */
    function statusIconState(bridge) {
      if (bridge.status.state === 'error') return 'error'
      if (bridge.status.state === 'ready' && bridge.status.value?.configured === true) return 'connected'
      return 'disconnected'
    }

    /**
     * One session as an expandable card: the collapsed row shows SID, label,
     * profile and a state pill; expanding adds the mount-state pill, the
     * resource figures and the expiry. The whole row is the toggle button
     * (aria-expanded/aria-controls). Each card keeps its own open state —
     * expanding one never collapses another.
     * @param props - t, the sanitized row, and its positional index.
     * @returns the element tree.
     */
    function SessionCard(props) {
      const t = props.t
      const row = props.row
      const [open, setOpen] = React.useState(false)
      const sid = displayValue(row.sid)
      const detailsId = `vst-session-details-${props.index}`
      const toggleLabel = open ? t('collapseSession', { sid }) : t('expandSession', { sid })
      // Mount-point fields from the bridge's session_status enrichment. When
      // `mount_path` is absent (older servers, or a failed per-sid read) the
      // line hides entirely — no fallbacks are invented from other fields.
      const mountPath = typeof row.mount_path === 'string' && row.mount_path !== '' ? row.mount_path : null
      const mountTransport = typeof row.mount_transport === 'string' && row.mount_transport !== '' ? row.mount_transport : null
      return h('div', { className: 'vst-session-card' },
        h('button', {
          type: 'button',
          className: 'vst-session-row',
          'aria-expanded': open,
          'aria-controls': detailsId,
          title: toggleLabel,
          'aria-label': toggleLabel,
          onClick: () => { setOpen((value) => !value) },
        },
          h('span', { className: 'vst-session-sid', title: t('colSid') }, sid),
          h('span', { className: 'vst-session-label', title: t('colLabel') }, displayValue(row.label)),
          h('span', { className: 'vst-session-profile', title: t('colProfile') }, displayValue(row.profile)),
          statePill('state', row.state),
          h(IconChevronDownOutlineRegular, { className: open ? 'vst-chevron vst-chevron-open' : 'vst-chevron' }),
        ),
        // A collapsed card renders only its row: the detail subtree is not
        // mounted at all, so nothing can leak into the layout or innerText.
        // (The `hidden` attribute alone would NOT hide this container — the
        // author `display` rule below outranks the UA `[hidden]` rule.) The
        // aria-controls target exists whenever the card is expanded.
        open ? h('div', { id: detailsId, className: 'vst-session-details' },
          h('div', { className: 'vst-detail-row' },
            h('span', { className: 'vst-detail-label' }, t('colMount')),
            statePill('mount', row.mount_state)),
          mountPath === null ? null : h('div', { className: 'vst-detail-row' },
            h('span', { className: 'vst-detail-label' }, t('mountPoint')),
            mountPath,
            mountTransport === null ? null : h('span', { className: 'vst-pill vst-pill-transport' }, mountTransport)),
          h('div', { className: 'vst-detail-row' },
            h('span', { className: 'vst-detail-label' }, t('colResources')),
            resourceViews(resourceEntries(t, row.resources))),
          h('div', { className: 'vst-detail-row' },
            h('span', { className: 'vst-detail-label' }, t('colExpiry')),
            displayValue(row.expires_at_utc)),
        ) : null,
      )
    }

    /**
     * The live-state info area: only rendered while the bridge reports a
     * configured connection — otherwise it is absent entirely, not a
     * placeholder. A status read failure keeps the panel with its error and
     * the retry control so the operator can try again; everything else hides.
     * The head row pairs a colored status dot with a muted short hint and an
     * icon-only refresh button; both carry the full source sentence as their
     * tooltip. Each block renders in its own card below.
     * @param props - t, refreshInfo, and the bridge hook reader.
     * @returns the element tree, or null while hidden.
     */
    function InfoArea(props) {
      const t = props.t
      const bridge = props.useAvsToolkitBridge(snapshot => snapshot)
      if (bridge.phase !== 'ready') return null
      if (bridge.status.state === 'error') {
        return h('div', { className: 'vst-info' },
          h('div', { className: 'vst-card' },
            h('div', { className: 'vst-info-head' },
              h('span', {
                className: `vst-status-icon vst-status-${statusIconState(bridge)}`,
                title: t('loadFailed'),
                'aria-label': t('loadFailed'),
              }, glyph(STATUS_DOT_SVG)),
              IconButton({ glyph: REFRESH_ICON_SVG, label: t('refresh'), disabled: bridge.refreshing, onClick: props.refreshInfo }),
            ),
            h('p', { className: 'vst-error' }, `${t('loadFailed')} ${bridge.status.error}`),
          ),
        )
      }
      if (bridge.status.state !== 'ready' || bridge.status.value?.configured !== true) return null
      const status = bridge.status.value
      const url = typeof status.url === 'string' && status.url !== '' ? status.url : DASH
      const sourceText = status.tokenSource === 'stored' ? t('sourceStored') : t('sourceEnv')
      const sentence = t('infoSource', { url, source: sourceText })
      return h('div', { className: 'vst-info' },
        h('div', { className: 'vst-info-head' },
          h('span', {
            className: `vst-status-icon vst-status-${statusIconState(bridge)}`,
            title: sentence,
            'aria-label': t(statusIconState(bridge)),
          }, glyph(STATUS_DOT_SVG)),
          h('p', { className: 'vst-info-hint', title: sentence }, `${url} · ${sourceText}`),
          IconButton({ glyph: REFRESH_ICON_SVG, label: t('refresh'), disabled: bridge.refreshing, onClick: props.refreshInfo }),
        ),
        h(InfoBlock, {
          t,
          titleKey: 'sessionsTitle',
          block: bridge.sessions,
          body: (value) => {
            const rows = Array.isArray(value?.sessions) ? value.sessions : []
            if (rows.length === 0) return h('p', { className: 'vst-hint' }, t('sessionsEmpty'))
            return h('div', { className: 'vst-session-list' },
              rows.map((row, index) => h(SessionCard, { key: `${row.sid}-${index}`, t, row, index })))
          },
        }),
        // One merged block: a tile per resource profile (name, the three
        // figures, and that profile's free capacity), with capacity entries
        // lacking a profile rendered as name + free-count tiles defensively.
        // The profiles block governs the shell state; capacity data only
        // enriches the free row and the hint lines.
        h(InfoBlock, {
          t,
          titleKey: 'profilesTitle',
          block: bridge.profiles,
          body: (value) => {
            const source = value?.profiles
            const names = source !== null && typeof source === 'object' && !Array.isArray(source) ? Object.keys(source) : []
            const capReady = bridge.capacity.state === 'ready'
            const capSource = capReady ? bridge.capacity.value?.available : null
            const entries = capSource !== null && typeof capSource === 'object' && !Array.isArray(capSource) ? Object.entries(capSource) : []
            const counts = new Map(entries)
            const figureOf = (name) => {
              const count = counts.get(name)
              return typeof count === 'number' && Number.isFinite(count) ? String(count) : DASH
            }
            // Known free count drives the state class: 0 free dims the tile,
            // any positive count outlines it green; an unknown count (capacity
            // not ready) stays neutral.
            const tileOf = (name, withSpec) => {
              const count = capReady ? counts.get(name) : undefined
              const known = typeof count === 'number' && Number.isFinite(count)
              const stateClass = known ? (count === 0 ? ' vst-tile-full' : ' vst-tile-available') : ''
              return h('div', {
                key: name,
                className: `vst-tile${stateClass}`,
                title: `${name}: ${figureOf(name)} ${t('capacityUnit')}`,
              },
                h('span', { className: 'vst-tile-name' }, name),
                withSpec ? resourceViews(resourceEntries(t, source[name])) : null,
                h('span', { className: 'vst-tile-value' }, `${figureOf(name)} ${t('capacityUnit')}`))
            }
            const hints = []
            if (capReady && bridge.capacity.value?.complete !== true) {
              hints.push(h('p', { className: 'vst-hint' }, t('capacityIncomplete')))
            }
            if (capReady && entries.length === 0) {
              hints.push(h('p', { className: 'vst-hint' }, t('capacityEmpty')))
            }
            const known = new Set(names)
            const tiles = [
              ...names.map((name) => tileOf(name, true)),
              ...entries.filter(([name]) => !known.has(name)).map(([name]) => tileOf(name, false)),
            ]
            if (tiles.length === 0) {
              return h('div', { className: 'vst-block-body' }, ...hints,
                h('p', { className: 'vst-hint' }, t('profilesEmpty')))
            }
            return h('div', { className: 'vst-block-body' }, ...hints, h('div', { className: 'vst-tiles' }, tiles))
          },
        }),
      )
    }

    /**
     * The settings shell's section body: the live-state info area (when the
     * bridge is mounted and the connection configured) above the same
     * disclosure-wrapped settings form the Plugins page shows. The first
     * mount kicks the bridge bootstrap; later mounts join its flight.
     * @param props - renderer-bound props: locale binder `t` and the
     * injected controller face (form actions plus ensureInfo/refreshInfo).
     * @returns the element tree.
     */
    function AvsToolkitSection(props) {
      React.useEffect(() => { props.ensureInfo() }, [])
      return h('div', null,
        h(InfoArea, {
          t: props.t,
          refreshInfo: props.refreshInfo,
          useAvsToolkitBridge: props.useAvsToolkitBridge,
        }),
        h(ToolkitPage, props),
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.credentials', 'configForms'],
      /**
       * Mount the settings page while the Host serves the toolkit namespace,
       * the dedicated settings section, and its nav icon.
       * @param ctx - the browser plugin context.
       */
      apply(ctx) {
        ensureStyles()
        ctx.effect(() => ctx.locale.register(NS, { en, ru }), 'dsh-avs-toolkit: dictionaries')
        // The shell's nav-row projection resolves the label thunk per render;
        // bind the dictionary once here instead of re-registering per change.
        const t = ctx.locale.bind(NS)
        const bridge = new ToolkitBridgeController(ctx)
        ctx.effect(() => () => bridge.dispose(), 'dsh-avs-toolkit: settings bridge')
        const controller = new ToolkitController(ctx.configForms.get(TOOLKIT_NS), ctx, bridge)
        // A confirmed save can change what the info area shows (a fresh token
        // configures the connection; a new host/port moves its URL).
        controller.onSaved = () => void bridge.load(true)
        ctx.effect(() => () => controller.dispose(), 'dsh-avs-toolkit: controller')
        // Tokens are not part of any settings section, so no scope publishes
        // when one is written; the Host event is the only invalidation signal.
        ctx.effect(
          () => ctx.remote.$on('credentials/reference-updated', (ref) => { controller.refreshCredential(ref) }),
          'dsh-avs-toolkit: credential invalidations',
        )
        ctx.effect(() => ctx.configForms.whileServed([TOOLKIT_NS], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: BUNDLE_PACKAGE,
          locale: NS,
          inject: () => controller.inject(),
        }, ToolkitPage))), 'dsh-avs-toolkit: settings page')
        // The settings shell section (order 50 keeps it after the shell's own
        // sections) and its nav glyph; both register under the same id so the
        // shell pairs body and icon.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: TOOLKIT_NS,
          order: 50,
          label: () => t('sectionNav'),
          locale: NS,
          inject: () => controller.inject(),
        }, AvsToolkitSection))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: TOOLKIT_NS,
          order: 0,
        }, AvsToolkitSectionIcon))
      },
    }
  },
})