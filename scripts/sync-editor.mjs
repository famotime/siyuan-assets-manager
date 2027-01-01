/* eslint-disable node/prefer-global/process */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT_DIR = process.cwd()
const EDITOR_REPO_DIR = path.resolve(ROOT_DIR, '../tui.image-editor')
const EDITOR_PKG_DIR = path.join(EDITOR_REPO_DIR, 'apps/image-editor')
const EDITOR_SRC_DIR = path.join(EDITOR_PKG_DIR, 'src')
const EDITOR_DIST_FILE = path.join(EDITOR_PKG_DIR, 'dist/tui-image-editor.js')

const mode = process.argv.includes('--pre')
  ? 'pre'
  : process.argv.includes('--post')
    ? 'post'
    : 'all'

function getLatestMtimeMs(dirPath) {
  let latest = 0
  if (!fs.existsSync(dirPath)) return latest

  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      latest = Math.max(latest, getLatestMtimeMs(fullPath))
    } else if (entry.isFile()) {
      const mtime = fs.statSync(fullPath).mtimeMs
      if (mtime > latest) latest = mtime
    }
  }
  return latest
}

function readEnvValue(key) {
  if (process.env[key]) return process.env[key]
  const envPath = path.join(ROOT_DIR, '.env')
  if (!fs.existsSync(envPath)) return ''

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) continue
    const k = line.slice(0, eqIndex).trim()
    if (k !== key) continue
    return line.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  return ''
}

function syncEditorBuildIfNeeded() {
  if (process.env.CI === 'true' || process.env.CI === '1') {
    return
  }
  if (!fs.existsSync(EDITOR_SRC_DIR)) {
    return
  }

  const distExists = fs.existsSync(EDITOR_DIST_FILE)
  const distMtime = distExists ? fs.statSync(EDITOR_DIST_FILE).mtimeMs : 0
  const srcLatestMtime = getLatestMtimeMs(EDITOR_SRC_DIR)

  if (distExists && srcLatestMtime <= distMtime) {
    console.log('[sync-editor] tui-image-editor dist 已是最新，跳过重建。')
    return
  }

  console.log('[sync-editor] 检测到 tui-image-editor 源码有更新，开始自动重建...')
  execSync('npm run build:image-editor', {
    cwd: EDITOR_REPO_DIR,
    stdio: 'inherit',
  })
  console.log('[sync-editor] tui-image-editor 重建完成。')
}

function syncDistToWorkspace() {
  if (process.env.CI === 'true' || process.env.CI === '1') {
    return
  }
  const workspacePath = readEnvValue('VITE_SIYUAN_WORKSPACE_PATH')
  if (!workspacePath) {
    return
  }

  const pluginJsonPath = path.join(ROOT_DIR, 'plugin.json')
  if (!fs.existsSync(pluginJsonPath)) {
    return
  }
  const pluginInfo = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'))
  const srcDist = path.join(ROOT_DIR, 'dist')
  const targetDir = path.join(workspacePath, 'data/plugins', pluginInfo.name)

  if (!fs.existsSync(srcDist) || !fs.existsSync(workspacePath)) {
    return
  }

  fs.mkdirSync(targetDir, { recursive: true })
  fs.cpSync(srcDist, targetDir, {
    recursive: true,
    force: true,
  })
  console.log(`[sync-editor] 已同步最新构建产物到思源工作空间: ${targetDir}`)
}

if (mode === 'pre' || mode === 'all') {
  syncEditorBuildIfNeeded()
}
if (mode === 'post' || mode === 'all') {
  syncDistToWorkspace()
}
