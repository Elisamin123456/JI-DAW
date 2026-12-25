const path = require('node:path')
const fs = require('node:fs/promises')

async function resolveAsset(payload, known = {}) {
  const extensions = payload?.kind === 'sf2' ? new Set(['.sf2']) : new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.aac', '.webm'])
  const original = typeof payload?.path === 'string' ? payload.path : ''
  const name = path.basename(original || String(payload?.name || ''))
  const candidates = []
  if (original && path.isAbsolute(original)) candidates.push(original)
  if (typeof payload?.projectPath === 'string' && path.isAbsolute(payload.projectPath)) {
    const folder = path.dirname(payload.projectPath)
    if (original && !path.isAbsolute(original)) candidates.push(path.resolve(folder, original))
    for (const subfolder of ['', 'sound', 'assets', 'fonts', 'audio']) candidates.push(path.join(folder, subfolder, name))
  }
  if (known[name.toLowerCase()]) candidates.push(known[name.toLowerCase()])
  for (const candidate of [...new Set(candidates)]) {
    if (!extensions.has(path.extname(candidate).toLowerCase())) continue
    try { if ((await fs.stat(candidate)).isFile()) return { path: candidate } } catch { /* Try the next project/known location. */ }
  }
  return null
}

const optionalFonts = new Set(['PC-98 Soundfont.sf2', 'Touhou.sf2'])

function checkInside(root, file) {
  const relative = path.relative(root, file)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('内置音色路径越界')
  }
}

async function isFile(file) {
  try {
    return (await fs.stat(file)).isFile()
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}

async function locateBuiltinSound(relativePath, options) {
  const isFont = optionalFonts.has(relativePath)
  if (typeof relativePath !== 'string' || (!isFont && !/^[a-z0-9_-]+\/[a-z0-9_-]+\.(mp3|ogg)$/i.test(relativePath))) {
    throw new Error('内置音色路径无效')
  }
  const roots = [
    options?.userSoundRoot,
    options?.resourcesSoundRoot,
    ...(options?.includeDefaultRoots === false ? [] : [
      path.resolve(__dirname, '..', 'dist', 'sound'),
      path.resolve(__dirname, '..', 'sound')
    ])
  ]
  for (const root of roots) {
    if (!root) continue
    const file = path.resolve(root, relativePath)
    checkInside(root, file)
    if (!await isFile(file)) continue
    // A junction or symbolic link in the sound folder must not escape it.
    const realFile = await fs.realpath(file)
    checkInside(await fs.realpath(root), realFile)
    return realFile
  }
  if (isFont) {
    const known = options?.knownAssets?.[relativePath.toLowerCase()]
    if (typeof known === 'string' && path.isAbsolute(known) && path.extname(known).toLowerCase() === '.sf2' && await isFile(known)) {
      const realKnown = await fs.realpath(known)
      if (path.extname(realKnown).toLowerCase() === '.sf2' && await isFile(realKnown)) return realKnown
    }
  }
  return null
}

async function hasBuiltinSound(relativePath, options) {
  return (await locateBuiltinSound(relativePath, options)) !== null
}

async function readBuiltinSound(relativePath, options) {
  const filePath = await locateBuiltinSound(relativePath, options)
  if (!filePath) {
    if (optionalFonts.has(relativePath)) throw new Error(`未内置可选音源 ${relativePath}。精简版未包含该 SF2，请改用内置乐器/合成器，或通过“本地 SF2”选择文件（也可将 ${relativePath} 放入软件 sound 目录）。`)
    throw new Error(`未找到内置采样：${relativePath}`)
  }
  return { path: filePath, bytes: await fs.readFile(filePath) }
}

module.exports = { resolveAsset, readBuiltinSound, hasBuiltinSound }
