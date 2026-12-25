const fs = require('node:fs/promises')
const path = require('node:path')

const REQUIRED_SAMPLE_FILES = [
  ...Array.from({ length: 8 }, (_, o) => `salamander/A${o}.mp3`),
  ...Array.from({ length: 7 }, (_, i) => `salamander/Ds${i + 1}.mp3`),
  ...Array.from({ length: 8 }, (_, i) => `salamander/C${i + 1}.mp3`),
  ...Array.from({ length: 7 }, (_, i) => `salamander/Fs${i + 1}.mp3`),
  ...['A2', 'A3', 'A4', 'B2', 'B3', 'Cs3', 'Cs4', 'D2', 'D3', 'D4', 'E2', 'E3', 'E4', 'Fs2', 'Fs3', 'Fs4', 'G2', 'G3', 'G4'].map(n => `strumstick/${n}.ogg`),
  ...['A2', 'A4', 'B3', 'C3', 'C5', 'D4', 'E3', 'E5', 'F2', 'F4', 'G3'].map(n => `vibraphone/${n}.ogg`),
  ...['A4', 'B1', 'B5', 'B6', 'C3', 'D4', 'E5', 'F2', 'F6', 'G3'].map(n => `ksharp/${n}.ogg`),
  ...['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'Fs1', 'Fs2', 'Fs3', 'Fs4', 'Fs5'].map(n => `pipeorgan/${n}.ogg`)
]

async function pruneLocales(appOutDir) {
  const directory = path.join(appOutDir, 'locales')
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pak')) continue
    if (entry.name === 'zh-CN.pak' || entry.name === 'en-US.pak') continue
    await fs.unlink(path.join(directory, entry.name))
  }
}

async function assertNoSf2Recursive(dir, root) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await assertNoSf2Recursive(full, root)
    else if (entry.name.toLowerCase().endsWith('.sf2')) {
      throw new Error(`打包校验失败：精简安装包不应包含 SF2 文件 resources/sound/${path.relative(root, full).replace(/\\/g, '/')}`)
    }
  }
}

async function verifyPackedBuiltinSamples(appOutDir) {
  const soundDir = path.join(appOutDir, 'resources', 'sound')
  for (const rel of REQUIRED_SAMPLE_FILES) {
    const full = path.join(soundDir, ...rel.split('/'))
    let stat
    try {
      stat = await fs.stat(full)
    } catch {
      throw new Error(`打包校验失败：缺少必需内置采样文件 resources/sound/${rel}`)
    }
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error(`打包校验失败：必需内置采样文件无效 resources/sound/${rel}`)
    }
  }
  await assertNoSf2Recursive(soundDir, soundDir)
}

module.exports = async ({ appOutDir }) => {
  await pruneLocales(appOutDir)
  await verifyPackedBuiltinSamples(appOutDir)
}
module.exports.pruneLocales = pruneLocales
module.exports.verifyPackedBuiltinSamples = verifyPackedBuiltinSamples
module.exports.REQUIRED_SAMPLE_FILES = REQUIRED_SAMPLE_FILES
