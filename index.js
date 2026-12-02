import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

export const inject = ['commands', 'timer']

const DEFAULTS = {
  repo: 'obsidianmd/obsidian-skills',
  ref: 'main',
  targetDir: '~/.agents/skills',
  intervalMinutes: 30,
  autoSync: true,
  syncOnStart: true,
  keepBackup: true,
}

const SKILL_PREFIX = 'plugins/obsidian/skills/'
const USER_AGENT = 'dsh-obsidian-skills-sync/1.0.0'

function expandHome(value) {
  const p = String(value || '')
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return resolve(p)
}

function stateDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'obsidian-skills-sync')
}

function statePath() {
  return join(stateDir(), 'state.json')
}

function shortSha(sha) {
  return String(sha || 'none').slice(0, 8)
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function safeSkillName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith('.')
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

function githubHeaders(json = true) {
  const headers = {
    'User-Agent': USER_AGENT,
    Accept: json ? 'application/vnd.github+json' : 'application/octet-stream',
  }
  const token = process.env.GITHUB_TOKEN
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

async function githubJson(url) {
  const res = await fetch(url, { headers: githubHeaders(true) })
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${url}`)
  return res.json()
}

async function fetchBuffer(url) {
  const res = await fetch(url, { headers: githubHeaders(false) })
  if (!res.ok) throw new Error(`Download ${res.status}: ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

function refPath(ref) {
  return String(ref).split('/').map(encodeURIComponent).join('/')
}

async function latestSha(config) {
  const data = await githubJson(
    `https://api.github.com/repos/${config.repo}/commits/${refPath(config.ref)}`
  )
  if (!data?.sha) throw new Error('GitHub commit response has no sha')
  return data.sha
}

async function treeEntries(config, sha) {
  const data = await githubJson(
    `https://api.github.com/repos/${config.repo}/git/trees/${sha}?recursive=1`
  )
  if (data?.truncated) throw new Error('GitHub tree response was truncated')
  const rows = Array.isArray(data?.tree) ? data.tree : []
  return rows.filter(
    (row) => row.type === 'blob' && typeof row.path === 'string' && row.path.startsWith(SKILL_PREFIX)
  )
}

function skillNamesFrom(entries) {
  const names = new Set()
  for (const entry of entries) {
    const rest = entry.path.slice(SKILL_PREFIX.length)
    const name = rest.split('/')[0]
    if (safeSkillName(name)) names.add(name)
  }
  return [...names].sort()
}

function skillHasManifest(entries, name) {
  return entries.some((entry) => entry.path === `${SKILL_PREFIX}${name}/SKILL.md`)
}

async function writeSkillFiles(config, sha, entries, stageRoot, state) {
  let files = { ...(state.files || {}) }
  for (const entry of entries) {
    const relative = entry.path.slice(SKILL_PREFIX.length)
    const parts = relative.split('/')
    const skill = parts[0]
    if (!safeSkillName(skill) || !skillHasManifest(entries, skill)) continue
    if (parts.some((part) => part === '..' || part.includes('\\'))) continue

    const target = join(stageRoot, relative)
    const url = `https://raw.githubusercontent.com/${config.repo}/${sha}/${entry.path
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`
    const body = await fetchBuffer(url)
    const digest = sha256(body)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, body)
    files[relative] = digest
  }
  return files
}

async function replaceManagedDirs(config, stageRoot, names, state) {
  const targetRoot = expandHome(config.targetDir)
  const oldManaged = Array.isArray(state.managed) ? state.managed.filter(safeSkillName) : []
  const allNames = [...new Set([...names, ...oldManaged])].sort()
  const oldShort = shortSha(state.sha)
  const newShort = shortSha(stageRoot.split(/[/-]/).pop())
  const backupRoot = join(stateDir(), 'backups', `${oldShort}-to-${newShort}`)

  await mkdir(targetRoot, { recursive: true })
  if (config.keepBackup) await mkdir(backupRoot, { recursive: true })

  for (const name of allNames) {
    const target = join(targetRoot, name)
    if (await exists(target)) {
      if (config.keepBackup) {
        const backup = join(backupRoot, name)
        await rm(backup, { recursive: true, force: true })
        await rename(target, backup)
      } else {
        await rm(target, { recursive: true, force: true })
      }
    }
    const staged = join(stageRoot, name)
    if (await exists(staged)) await rename(staged, target)
  }

  return backupRoot
}

async function removeOldBackups(before) {
  const root = join(stateDir(), 'backups')
  let rows
  try {
    rows = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  const dirs = rows
    .filter((row) => row.isDirectory() && row.name !== before)
    .map((row) => join(root, row.name))
    .sort()
  for (const dir of dirs.slice(0, Math.max(0, dirs.length - 4))) {
    await rm(dir, { recursive: true, force: true })
  }
}

async function doSync(config, force = false) {
  const root = stateDir()
  await mkdir(root, { recursive: true })
  const path = statePath()
  const state = await readJson(path, {})
  const sha = await latestSha(config)

  if (!force && state.sha === sha && Array.isArray(state.managed) && state.managed.length) {
    return { changed: false, sha, skipped: 'up-to-date' }
  }

  const entries = await treeEntries(config, sha)
  const discovered = skillNamesFrom(entries)
  const names = discovered.filter((name) => skillHasManifest(entries, name))
  if (!names.length) throw new Error('No skills with SKILL.md found in upstream tree')

  const stageRoot = join(root, `stage-${shortSha(sha)}`)
  await rm(stageRoot, { recursive: true, force: true })
  await mkdir(stageRoot, { recursive: true })

  const files = await writeSkillFiles(config, sha, entries, stageRoot, state)
  const backupRoot = await replaceManagedDirs(config, stageRoot, names, state)
  await rm(stageRoot, { recursive: true, force: true })
  await removeOldBackups(basename(backupRoot))

  const next = {
    repo: config.repo,
    ref: config.ref,
    targetDir: config.targetDir,
    sha,
    syncedAt: new Date().toISOString(),
    managed: names,
    files,
    lastBackup: backupRoot,
  }
  await writeJsonAtomic(path, next)
  return { changed: true, sha, managed: names, backupRoot }
}

async function statusText(config) {
  const state = await readJson(statePath(), null)
  if (!state?.sha) return '状态：未同步'
  const targetRoot = expandHome(config.targetDir)
  const installed = []
  for (const name of state.managed || []) {
    if (await exists(join(targetRoot, name, 'SKILL.md'))) installed.push(name)
  }
  return [
    `状态：${state.sha}（${state.ref || config.ref}）`,
    `仓库：${state.repo || config.repo}`,
    `同步时间：${state.syncedAt || '-'}`,
    `已安装：${installed.join(', ') || '-'}`,
    `目标：${expandHome(config.targetDir)}`,
    `备份：${state.lastBackup || '-'}`,
  ].join('\n')
}

export async function apply(ctx, pluginConfig) {
  const config = { ...DEFAULTS, ...(pluginConfig && typeof pluginConfig === 'object' ? pluginConfig : {}) }
  let running = null

  const sync = (force = false) => {
    if (running) return { changed: false, skipped: 'running' }
    running = doSync(config, force).finally(() => {
      running = null
    })
    return running
  }

  const report = (error) => {
    const text = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`[obsidian-skills-sync] ${text}`)
    return text
  }

  if (config.syncOnStart) {
    ctx.effect(() =>
      ctx.timeout(() => {
        void sync(false).catch(report)
      }, 1500)
    )
  }

  if (config.autoSync) {
    ctx.effect(() =>
      ctx.interval(() => {
        void sync(false).catch(report)
      }, Math.max(1, config.intervalMinutes) * 60_000)
    )
  }

  ctx.effect(() =>
    ctx.commands.register({
      name: 'obsidian-skills-sync',
      description: 'Sync official Obsidian Agent Skills from GitHub',
      handler: async (invocation) => {
        const arg = String(invocation.rawInput || '').trim().split(/\s+/)[0] || 'status'
        try {
          if (arg === 'now') {
            const result = await sync(true)
            return {
              kind: 'success',
              text: result.changed
                ? `已同步 ${result.sha}；技能：${result.managed.join(', ')}；备份：${result.backupRoot}`
                : `无需更新：${result.sha}${result.skipped ? `（${result.skipped}）` : ''}`,
            }
          }
          if (arg === 'check') {
            const sha = await latestSha(config)
            const state = await readJson(statePath(), {})
            return {
              kind: 'success',
              text: state.sha === sha ? `已是最新：${sha}` : `有更新：${state.sha || '-'} → ${sha}`,
            }
          }
          if (arg === 'status') {
            return { kind: 'success', text: await statusText(config) }
          }
          return {
            kind: 'error',
            text: '用法：/obsidian-skills-sync now | check | status',
          }
        } catch (error) {
          return { kind: 'error', text: report(error) }
        }
      },
    })
  )
}
