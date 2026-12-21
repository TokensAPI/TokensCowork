import { CLIENT_VERSION, rolloutBucket, rolloutCaller } from './rollouts.js'
import { pickAppVersion, recordInstallation } from './app-releases.js'
import { releaseList, releaseEntry, releaseSummary, releaseHighlights, officialBase, feedAssetName } from './app-release-notes.js'

/**
 * The update feed of the desktop app on the official DeepSeek Harness base (0.8.0 and later). That
 * app updates itself with electron-updater's generic provider and asks
 *   GET /dsh-desk/feeds/<target>/<channel>.yml          (Windows; stable, develop or nightly)
 *   GET /dsh-desk/feeds/<target>/<channel>-mac.yml      (macOS)
 * on its download origin. Instead of a static file, each caller gets the feed of the version the
 * staged-rollout rules give it -- the very rules of GET /v1/app/update (services/app-releases.js),
 * the same rollout rows, lists and buckets -- with the installation bucketed by the updater's
 * device id. A caller the rules give nothing gets its own version back, which the updater reads
 * as "no update".
 *
 * The channel (the file name, chosen in 通用设置) only decides whether GitHub pre-releases are
 * candidates, as the official channels do: `stable` takes released versions only, `develop` also
 * pre-releases. We build no nightly, and the official app shows `nightly` only after an explicit
 * unlock without any fallback of its own, so `nightly` is answered as `develop`. The rollout rules
 * then pick among the candidates exactly as before: a channel never reaches a version they do not
 * give the caller, and no list puts a pre-release on `stable`.
 *
 * The files stay where the release put them: the GitHub release v<version> carries, per target,
 * the electron-builder feed renamed TokensCowork-<version>-<target>.yml next to the installer (or
 * the macOS zip) and its .blockmap. The market reads that feed once (kept an hour), keeps the
 * files, sizes and SHA-512s, makes relative file names absolute GitHub download URLs, drops any
 * stagingPercentage (the rollout has already been decided here; the updater would filter again)
 * and adds the release notes in the caller's language.
 */
export const FEED_TARGETS = Object.freeze({
  'win-x64': { platform: 'win32', arch: 'x64', suffix: '' },
  'mac-arm64': { platform: 'darwin', arch: 'arm64', suffix: '-mac' },
  'mac-x64': { platform: 'darwin', arch: 'x64', suffix: '-mac' },
})
const CHANNELS = ['stable', 'develop', 'nightly']
/** Whether a channel takes GitHub pre-releases: every channel but `stable`. */
export const acceptsPrerelease = channel => channel !== 'stable'
const FEED_PATH = /^\/dsh-desk\/feeds\/([a-z0-9-]{1,16})\/([a-z]{1,16}(?:-mac)?\.yml)$/u
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const SHA512 = /^[A-Za-z0-9+/]{86}==$/u
const MAX_FEED_BYTES = 64 * 1024
const MAX_NOTES = 8000
const FEED_OK_MS = 60 * 60_000
const FEED_FAILED_MS = 60_000
const FEED_CACHE_LIMIT = 200
const GITHUB_DOWNLOAD = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/download\//u

function feedAsset(entry, version, target) {
  const asset = (Array.isArray(entry?.assets) ? entry.assets : []).find(item => item?.name === feedAssetName(version, target))
  return asset && typeof asset.browser_download_url === 'string' && GITHUB_DOWNLOAD.test(asset.browser_download_url) ? asset : null
}

// ── Reading electron-builder's feed ─────────────────────────────────────────────────────────────

/**
 * electron-builder's update feed, read as the YAML subset that tool writes: top-level `key: value`
 * pairs, the `files:` list of `- key: value` maps, plain, single-quoted, double-quoted and folded
 * (`>-`, `>`) or literal (`|-`, `|`) scalars. Anything else is refused rather than guessed at.
 */
export function parseFeedYaml(text) {
  const lines = String(text).split(/\r?\n/u)
  const indentOf = line => line.length - line.trimStart().length
  const meaningful = line => line.trim() !== '' && !line.trimStart().startsWith('#')
  let i = 0
  // One scalar after `key:`; a block scalar takes the following lines indented beyond `indent`.
  const scalar = (rest, indent) => {
    const value = rest.trim()
    const block = /^([>|])([+-]?)$/u.exec(value)
    if (block) {
      const taken = []
      while (i < lines.length && (!meaningful(lines[i]) || indentOf(lines[i]) > indent)) taken.push(lines[i++].trim())
      while (taken.length && taken.at(-1) === '') taken.pop()
      return block[1] === '>' ? taken.join(' ').replace(/ {2,}/gu, ' ') : taken.join('\n')
    }
    if (value.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/u.test(value)) throw new Error('unterminated quoted scalar')
      return value.slice(1, -1).replace(/''/gu, "'")
    }
    if (value.startsWith('"')) return JSON.parse(value)
    if (value === '[]') return []
    if (/^[[{&*!|>%@`]/u.test(value)) throw new Error(`unsupported YAML: ${value.slice(0, 20)}`)
    if (/^(?:0|[1-9][0-9]{0,15})$/u.test(value)) return Number(value)
    if (value === 'true' || value === 'false') return value === 'true'
    return value
  }
  const pair = line => {
    const match = /^\s*([A-Za-z][A-Za-z0-9_]*):(?:\s+(.*)|\s*)$/u.exec(line)
    if (!match) throw new Error(`unsupported YAML line: ${line.trim().slice(0, 40)}`)
    return [match[1], match[2] ?? '']
  }
  const result = {}
  while (i < lines.length) {
    const line = lines[i]
    if (!meaningful(line)) { i++; continue }
    if (indentOf(line) !== 0) throw new Error('unexpected indentation')
    const [key, rest] = pair(line)
    i++
    if (rest.trim() !== '') { result[key] = scalar(rest, 0); continue }
    // A list of maps (files:) or an empty value.
    const items = []
    while (i < lines.length && (!meaningful(lines[i]) || indentOf(lines[i]) > 0)) {
      const item = lines[i]
      if (!meaningful(item)) { i++; continue }
      const dash = /^(\s*)- (.*)$/u.exec(item)
      if (!dash) throw new Error('expected a list item')
      const fieldIndent = dash[1].length + 2
      const entry = {}
      let [name, value] = pair(' '.repeat(fieldIndent) + dash[2])
      i++
      entry[name] = scalar(value, fieldIndent)
      while (i < lines.length && meaningful(lines[i]) && indentOf(lines[i]) === fieldIndent && !/^\s*- /u.test(lines[i])) {
        ;[name, value] = pair(lines[i])
        i++
        entry[name] = scalar(value, fieldIndent)
      }
      items.push(entry)
    }
    result[key] = items.length ? items : null
  }
  return result
}

/**
 * The checked feed of one release for one target: { version, files: [{ url, sha512, size,
 * blockMapSize? }], releaseDate }. Relative file names are resolved against the feed's own download
 * directory and must name an asset of the same release; absolute ones must be https.
 */
export function feedFiles(raw, { version, entry, baseUrl }) {
  if (!raw || typeof raw !== 'object') throw new Error('feed is not a map')
  if (raw.version !== version) throw new Error(`feed is for ${String(raw.version)}, not ${version}`)
  if (!Array.isArray(raw.files) || !raw.files.length || raw.files.length > 8) throw new Error('feed lists no files')
  const assets = new Set((Array.isArray(entry?.assets) ? entry.assets : []).map(asset => asset?.name))
  const files = raw.files.map(file => {
    if (typeof file?.url !== 'string' || !file.url) throw new Error('a file has no url')
    if (typeof file.sha512 !== 'string' || !SHA512.test(file.sha512)) throw new Error('a file has no SHA-512')
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error('a file has no size')
    let url
    if (/^[a-z][a-z0-9+.-]*:/iu.test(file.url)) {
      url = new URL(file.url)
      if (url.protocol !== 'https:') throw new Error('a file url is not https')
    } else {
      if (file.url.includes('/') || !assets.has(file.url)) throw new Error(`the release has no asset ${file.url}`)
      url = new URL(encodeURIComponent(file.url), baseUrl)
    }
    return { url: url.href, sha512: file.sha512, size: file.size, ...(Number.isSafeInteger(file.blockMapSize) ? { blockMapSize: file.blockMapSize } : {}) }
  })
  return { version, files, releaseDate: typeof raw.releaseDate === 'string' ? raw.releaseDate : null }
}

const feeds = new Map()

/** One release's feed for one target, read from GitHub and kept an hour (a failure a minute). */
export async function releaseFeed(entry, version, target, fetcher = fetch) {
  const asset = feedAsset(entry, version, target)
  if (!asset) return null
  const key = `${asset.browser_download_url}#${asset.id ?? ''}@${asset.updated_at ?? ''}`
  const cached = feeds.get(key)
  if (cached && cached.expires > Date.now()) {
    if (cached.error) throw cached.error
    return cached.feed
  }
  let feed, error
  try {
    const response = await fetcher(asset.browser_download_url, { redirect: 'follow', signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > MAX_FEED_BYTES) throw new Error('feed too large')
    const baseUrl = asset.browser_download_url.slice(0, asset.browser_download_url.lastIndexOf('/') + 1)
    feed = feedFiles(parseFeedYaml(new TextDecoder().decode(bytes)), { version, entry, baseUrl })
  } catch (failure) {
    error = Object.assign(new Error(`更新源 ${asset.name} 读取失败：${failure?.message ?? failure}`), { status: 503 })
    console.error('reading an app feed failed:', asset.name, failure?.message ?? failure)
  }
  if (feeds.size >= FEED_CACHE_LIMIT) feeds.delete(feeds.keys().next().value)
  feeds.set(key, error ? { error, expires: Date.now() + FEED_FAILED_MS } : { feed, expires: Date.now() + FEED_OK_MS })
  if (error) throw error
  return feed
}

// ── Release notes and the YAML written back ─────────────────────────────────────────────────────

/** 'en' when the caller asks for English (X-Client-Locale, else Accept-Language), otherwise 'zh'. */
export function feedLanguage(request) {
  const asked = request.headers.get('x-client-locale') || request.headers.get('accept-language') || ''
  return /^\s*en\b/iu.test(asked) ? 'en' : 'zh'
}

/** The release's notes as short Markdown: the summary (Chinese only) and the update points. */
export function feedNotes(entry, language) {
  const sections = language === 'en' ? releaseHighlights(entry?.body, 'en') : []
  const english = sections.length > 0
  const lines = []
  if (!english) {
    const summary = releaseSummary(entry?.body)
    if (summary) lines.push(summary, '')
    sections.push(...releaseHighlights(entry?.body))
  }
  for (const section of sections) {
    if (section.title) lines.push(`### ${section.title}`)
    for (const item of section.items) lines.push(`- ${item}`)
    lines.push('')
  }
  const text = lines.join('\n').trim()
  return text.length > MAX_NOTES ? `${text.slice(0, MAX_NOTES - 1)}…` : text
}

// Every string double-quoted the JSON way, which YAML reads as the same string; line and paragraph
// separators are dropped from the notes first (YAML would fold them).
const quote = value => JSON.stringify(String(value).replace(/[\u2028\u2029]/gu, ' '))

/** The feed YAML one caller is answered with. */
export function feedYaml({ version, files = [], releaseDate = null, releaseNotes = '' }) {
  const lines = [`version: ${quote(version)}`]
  if (!files.length) lines.push('files: []')
  else {
    lines.push('files:')
    for (const file of files) {
      lines.push(`  - url: ${quote(file.url)}`, `    sha512: ${quote(file.sha512)}`, `    size: ${file.size}`)
      if (file.blockMapSize) lines.push(`    blockMapSize: ${file.blockMapSize}`)
    }
    // The single-file fields older updaters read.
    lines.push(`path: ${quote(files[0].url)}`, `sha512: ${quote(files[0].sha512)}`)
  }
  if (releaseDate) lines.push(`releaseDate: ${quote(releaseDate)}`)
  if (releaseNotes) lines.push(`releaseNotes: ${quote(releaseNotes)}`)
  return `${lines.join('\n')}\n`
}

const yamlHeaders = { 'content-type': 'text/yaml; charset=utf-8', 'cache-control': 'no-store' }
const plain = (message, status) => new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })

/** Whether a path is the feed's; the worker routes these here. */
export const feedPath = pathname => pathname.startsWith('/dsh-desk/')

/** GET /dsh-desk/feeds/<target>/<channel>[-mac].yml: the feed one installation is given. Anonymous, never cached. */
export async function appFeedRoute(request, env, url) {
  if (!['GET', 'HEAD'].includes(request.method)) return plain('method not allowed', 405)
  const match = FEED_PATH.exec(url.pathname)
  const target = match && Object.hasOwn(FEED_TARGETS, match[1]) ? FEED_TARGETS[match[1]] : null
  const channel = target && match[2].endsWith(`${target.suffix}.yml`) ? match[2].slice(0, -(target.suffix.length + 4)) : null
  if (!target || !CHANNELS.includes(channel)) return plain('not found', 404)
  if (!env.MARKET_DB) return plain('市场数据库未配置', 503)
  try {
    const device = request.headers.get('x-client-device-id') || request.headers.get('x-user-staging-id') || ''
    const deviceId = DEVICE.test(device) ? device.toLowerCase() : null
    const reported = (request.headers.get('x-client-version') ?? '').trim()
    const current = CLIENT_VERSION.test(reported) && reported.length <= 64 ? reported.replace(/^v/u, '') : null
    const who = await rolloutCaller(request, env)
    const list = await releaseList(env)
    const prerelease = acceptsPrerelease(channel)
    const servable = version => {
      const entry = officialBase(version) ? releaseEntry(list, version) : null
      return entry !== null && (prerelease || entry.prerelease !== true) && feedAsset(entry, version, match[1]) !== null
    }
    const version = await pickAppVersion(env, { current: current ?? '0.0.0', organizationId: who.organizationId, accountId: who.accountId },
      deviceId ? v => rolloutBucket(deviceId, v) : null, servable)
    let body
    if (version) {
      const entry = releaseEntry(list, version)
      const feed = await releaseFeed(entry, version, match[1])
      body = feedYaml({ ...feed, releaseDate: feed.releaseDate ?? entry.published_at ?? null, releaseNotes: feedNotes(entry, feedLanguage(request)) })
    } else {
      // Nothing new for this caller: its own version, which the updater takes as "up to date".
      body = feedYaml({ version: current ?? '0.0.0' })
    }
    if (deviceId && current) {
      await recordInstallation(env, { installationId: deviceId, current, platform: target.platform, arch: target.arch, accountId: who.accountId, offered: version })
    }
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: yamlHeaders })
  } catch (error) {
    return plain(error?.status === 503 ? '更新源暂时不可用' : '更新服务暂时不可用', 503)
  }
}
