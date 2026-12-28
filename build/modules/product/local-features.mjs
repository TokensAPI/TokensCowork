import { replaceOnce, requireOnce } from '../../pipeline/anchors.mjs'

const languages = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const voice = 'packages/experimental/voice-input-bundle'
const mcp = 'packages/experimental/client-ui-connectors'
const cards = folder => Object.fromEntries(languages.map(lang => [lang, folder + '/locale/' + lang + '.json']))

// 上游详情页介绍云端语音和七个官方连接器，不能继续把这些操作展示给用户。
const localCopy = {
  // 本地识别说明、服务器管理说明、ZIP 导入说明
  zh: ['首次使用需下载 SenseVoice 模型并允许麦克风访问，录音在本机识别。', '在插件设置侧栏管理 MCP 服务器，可从 Codex、Claude Code、Kimi Code、ZCode 和 Antigravity 导入。', '从 DeepSeek 官网导出的 ZIP 文件导入聊天记录，在 TokensCowork 中继续对话。'],
  en: ['Download SenseVoice and allow microphone access to transcribe audio locally.', 'Manage MCP servers or import them from Codex and Claude Code.', 'Import a DeepSeek ZIP export to continue chats in TokensCowork.'],
  ja: ['SenseVoice をダウンロードし、マイクの使用を許可して端末で音声を認識します。', 'MCP サーバーの管理と Codex、Claude Code からのインポート。', 'DeepSeek の ZIP ファイルから会話をインポートします。'],
  es: ['Descarga SenseVoice y permite el acceso al micrófono para transcribir en el dispositivo.', 'Gestiona servidores MCP o impórtalos de Codex y Claude Code.', 'Importa conversaciones de un ZIP exportado desde DeepSeek.'],
  fr: ['Téléchargez SenseVoice et autorisez le microphone pour la transcription locale.', 'Gérez les serveurs MCP ou importez-les depuis Codex et Claude Code.', 'Importez vos conversations depuis un fichier ZIP exporté par DeepSeek.'],
  de: ['SenseVoice herunterladen und das Mikrofon für die lokale Transkription freigeben.', 'MCP-Server verwalten oder aus Codex und Claude Code importieren.', 'Chats aus einer DeepSeek-ZIP-Datei importieren.'],
  ru: ['Загрузите SenseVoice и разрешите доступ к микрофону для локального распознавания.', 'Управление серверами MCP и импорт из Codex и Claude Code.', 'Импорт чатов из ZIP-архива DeepSeek.'],
  pt: ['Baixe o SenseVoice e permita o uso do microfone para transcrição local.', 'Gerencie servidores MCP ou importe do Codex e do Claude Code.', 'Importe conversas de um arquivo ZIP exportado pelo DeepSeek.'],
}

function localCards(files, kind) {
  return Object.fromEntries(languages.map(lang => {
    const data = JSON.parse(files[lang])
    const title = kind === 'voice' ? (lang === 'zh' ? '本地语音输入' : data.meta.title)
      : (lang === 'zh' ? '自定义 MCP' : 'MCP')
    const description = localCopy[lang][kind === 'voice' ? 0 : 1]
    data.meta = { title, description }
    return [lang, JSON.stringify(data, null, 2) + '\n']
  }))
}

function zipOnly(source) {
  const start = "    ctx.effect(\n      () => ctx.connection.fetch.register({\n        path: ACCOUNT_PATH,"
  const end = "      'deepseek-chat-import: account route',\n    )\n"
  requireOnce(source, start)
  requireOnce(source, end)
  const zip = source.slice(0, source.indexOf(start)) + source.slice(source.indexOf(end) + end.length)
  return replaceOnce(zip, "account: this.ctx.get('deepseekAccount') !== undefined,", 'account: false,')
    .replace('import { ACCOUNT_PATH, UPLOAD_PATH }', 'import { UPLOAD_PATH }')
    .replace('import { createAccountRoute, createUploadRoute }', 'import { createUploadRoute }')
}

// 保留原生的列表、添加、编辑、风险确认和导入组件，只移除目录及安装操作。
function customServersOnly(source) {
  // Keep the upstream ownership filter so connector bundles cannot reappear as ordinary plugins.
  let text = replaceOnce(source, '      entries: [...customEntries, ...officialEntries],', '      entries: customEntries,')
  const start = '    const connectorState = connectors.store.getSnapshot()'
  const end = '    const customState = customController?.store.getSnapshot()'
  requireOnce(text, start)
  requireOnce(text, end)
  text = text.slice(0, text.indexOf(start)) + text.slice(text.indexOf(end))
  text = replaceOnce(text, "import { CONNECTOR_ICONS } from './connector-icons.ts'\n", '')
  return replaceOnce(text, 'import { OFFICIAL_ENTRY_PREFIX, SERVER_ENTRY_PREFIX }', 'import { SERVER_ENTRY_PREFIX }')
}

function customServerTests(browser) {
  let text = replaceOnce(browser, "expect(section?.snapshot.label).toBe('Connectors')", "expect(section?.snapshot.label).toBe('MCP')")
  const catalog = "    'official:feishu', 'official:wecom', 'official:dingtalk', 'official:tencent-meeting',\n"
    + "    'official:notion', 'official:tencent-docs', 'official:linear',\n"
  text = replaceOnce(text, catalog, '')
  text = replaceOnce(text, "'server:mcp-server-first', 'official:feishu',", "'server:mcp-server-first',")
  return text
}

function mcpTitles(locales) {
  const title = /^  title: '[^']+',$/gmu
  if (locales.match(title)?.length !== languages.length) throw new Error('Recheck connector section locales')
  return locales.replace(title, "  title: 'MCP',")
}

function zipSpec(spec) {
  const account = "it('imports the export of the signed-in account through the registered account route'"
  requireOnce(spec, account)
  const tail = spec.slice(spec.indexOf(account))
  requireOnce(tail, "\n})\n", 'account import test boundary')
  const upload = replaceOnce(spec.slice(0, spec.indexOf(account)), `  expect(routes.get(ACCOUNT_PATH)).toMatchObject({ methods: ['POST'], requestBody: 'buffered' })
  expect(await lines(await postAccount())).toEqual([{
    type: 'outcome', outcome: { ok: false, error: { reason: 'signed-out', message: 'the DeepSeek account service is not mounted' } },
  }])`, `  expect(routes.has(ACCOUNT_PATH)).toBe(false)
  expect(() => postAccount()).toThrow('account route is not registered')`)
  return upload.replace('CLIENT, fileHost, finishedTask, scriptedAccount', 'CLIENT, scriptedAccount') + `it('keeps account export unavailable even with a signed-in account', async () => {
  const account = scriptedAccount({ requests: ['exists'], tasks: [] })
  const { ctx, routes } = await boot(undefined, account.source)
  expect(ctx.get('deepseekChatImport')?.limits(new AbortController().signal).account).toBe(false)
  expect(routes.has(ACCOUNT_PATH)).toBe(false)
  expect(account.calls).toEqual([])
})
`
}

function settingsCopy(text, values) {
  return text.split(/(?=export const \w+[: ])/u).map(block => {
    const lang = block.match(/^export const (\w+)/u)?.[1]
    if (!languages.includes(lang)) return block
    const copy = values(lang)
    return block.replace(/^  'settings\.(title|description|details|detailsLabel)': .*,$/gmu,
      (line, key) => copy[key] ? "  'settings." + key + "': " + JSON.stringify(copy[key]) + ',' : line)
  }).join('')
}

function creationCopy(text) {
  const copy = {
    en: ['AI interface creation', 'Suggest a reusable page or tool below a reply.',
      'Choose Create to generate and install a removable local interface plugin. You can dismiss the suggestion.','About AI interface creation'],
    zh: ['AI 创建个性化界面', '当你需要反复使用的页面或小工具时，在回答下方显示创建建议。',
      '点击「创建」后，AI 会在后台生成并安装可移除的本地界面插件。你也可以忽略建议。', '关于 AI 创建个性化界面'],
    ja: ['AI による画面作成', '回答の下に再利用できるページやツールを提案します。',
      '「作成」を選ぶと、削除可能なローカルプラグインを生成してインストールします。', 'AI による画面作成について'],
    es: ['Interfaces con IA', 'Sugerir páginas y herramientas reutilizables debajo de la respuesta.',
      'Al pulsar Crear, se genera e instala un complemento local que puedes eliminar.', 'Acerca de las interfaces con IA'],
    fr: ['Interfaces créées par IA', 'Proposer des pages et outils réutilisables sous la réponse.',
      'Choisir Créer génère et installe une extension locale que vous pouvez supprimer.', 'À propos des interfaces créées par IA'],
    de: ['KI-Oberflächen', 'Unter der Antwort wiederverwendbare Seiten und Werkzeuge vorschlagen.',
      'Mit „Erstellen“ wird ein lokales Plugin erstellt und installiert. Es lässt sich wieder entfernen.', 'Über KI-Oberflächen'],
    ru: ['Создание интерфейса с ИИ', 'Предлагать страницы и инструменты под ответом.',
      'Кнопка «Создать» запускает создание и установку локального плагина, который можно удалить.', 'О создании интерфейса с ИИ'],
    pt: ['Interfaces com IA', 'Sugerir páginas e ferramentas reutilizáveis abaixo da resposta.',
      'Ao clicar em Criar, um plugin local é gerado e instalado. Você pode removê-lo.', 'Sobre interfaces com IA'],
  }
  return settingsCopy(text, lang => {
    const [title, description, details, detailsLabel] = copy[lang]
    return { title, description, details, detailsLabel }
  })
}

export const localFeatures = [
  {
    id: 'product.local-voice', phase: 'prepare', upstream: ['harness'], kind: 'customization',
    files: { patch: voice + '/cordis.patch.yml', help: 'packages/experimental/client-ui-voice-input/src/client/locales.ts', ...cards(voice) },
    apply: ({ patch, help, ...files }) => ({
      ...localCards(files, 'voice'),
      patch: replaceOnce(replaceOnce(patch, 'defaultProvider: auto\n        autoOrder: [deepseek-asr, sensevoice-local]',
        'defaultProvider: sensevoice-local\n        autoOrder: [sensevoice-local]'),
        "    - id: speech-to-text-deepseek\n      name: '@deepseek-ai/dsh-speech-to-text-deepseek'\n", ''),
      help: help.replace(/^  'selection.autoHelp': .*,$/gmu, "  'selection.autoHelp': 'SenseVoice',"),
    }),
    why: '允许用户自行启用本地语音输入。只注册 SenseVoice，不注册 DeepSeek 云端识别。',
    retireWhen: '上游提供仅本地的独立语音包时切换。',
  },
  {
    id: 'product.custom-mcp', phase: 'prepare', upstream: ['harness'], kind: 'customization',
    files: { locales: mcp + '/src/client/locales.ts', source: mcp + '/src/client/connectors-section-source.ts', detail: mcp + '/src/client/ConnectorDetail.tsx',
      browser: mcp + '/tests/browser-plugin.client.spec.ts', ...cards(mcp) },
    apply: ({ source, detail, browser, locales, ...files }) => ({
      locales: mcpTitles(locales),
      ...localCards(files, 'mcp'),
      source: customServersOnly(source),
      detail: replaceOnce(detail, '  const connectorId = entryId.startsWith(OFFICIAL_ENTRY_PREFIX)',
        '  if (entryId.startsWith(OFFICIAL_ENTRY_PREFIX)) return null\n  const connectorId = entryId.startsWith(OFFICIAL_ENTRY_PREFIX)'),
      browser: customServerTests(browser),
    }),
    why: '保留 MCP 管理、导入与风险确认，移除官方连接器商店和下载按钮。',
    retireWhen: '上游单独提供自定义 MCP 管理页时切换。',
  },
  {
    id: 'product.chat-zip', phase: 'prepare', upstream: ['harness'], kind: 'customization',
    files: { host: 'packages/account/deepseek-chat-import/src/index.ts',
      locales: 'packages/account/deepseek-chat-import/src/client/locales.ts',
      dialog: 'packages/account/deepseek-chat-import/tests/import-sessions.client.spec.tsx',
      spec: 'packages/account/deepseek-chat-import/tests/composition.host.spec.ts' },
    apply: ({ host, spec, locales, dialog }) => ({ host: zipOnly(host), spec: zipSpec(spec),
      dialog: replaceOnce(dialog, 'Import your chats from your DeepSeek account or from a ZIP export of the DeepSeek website, and continue them in DeepSeek Harness.',
        'Import a DeepSeek ZIP export to continue chats in TokensCowork.'),
      locales: settingsCopy(locales, lang => ({ description: localCopy[lang][2] })) }),
    why: '通用设置允许所有者选择 DeepSeek 导出 ZIP 文件，保留大小限制和工作区检查，不注册账号导入路由。',
    retireWhen: '上游把账号导入改为可独立关闭时使用官方配置。',
  },
  {
    id: 'product.interface-creation', phase: 'prepare', upstream: ['harness'], kind: 'customization',
    files: { locales: 'packages/client/ui-action-cards/src/client/locales.ts' },
    apply: ({ locales }) => ({ locales: creationCopy(locales) }),
    why: '共享操作卡片只开放 AI 创建界面，设置中说明确认后会安装本地插件，不推荐官方插件。',
    retireWhen: '上游按实际启用的推荐器展示设置说明后移除。',
  },
]
