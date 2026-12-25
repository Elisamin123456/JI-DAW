import { copyFileSync, mkdirSync, readdirSync, readFileSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
const web = join(root, 'JI-DAW web')
const complete = join(web, 'complete-src')
const patch = '@gwegash+sf2-player+0.1.0.patch'

// Fail before creating any destinations if the Web checkout is incomplete.
if (!lstatSync(web, { throwIfNoEntry: false })?.isDirectory() || realpathSync(web) !== web) {
  throw new Error('缺少 Web 工程目录或路径无效：' + web)
}
for (const name of ['complete.vite.config.ts', 'package.json']) {
  const path = join(web, name)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('缺少 Web 工程文件或路径无效：' + path)
}

function checkedDirectory(path) {
  mkdirSync(path, { recursive: true })
  const actual = realpathSync(path)
  if (actual !== path || relative(root, actual).startsWith('..' + sep)) throw new Error('同步目录超出工作区：' + path)
}

function syncFile(source, target) {
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('同步目标是符号链接：' + target)
  const current = lstatSync(target, { throwIfNoEntry: false })
  if (!current || current.size !== lstatSync(source).size || !readFileSync(source).equals(readFileSync(target))) {
    copyFileSync(source, target)
  }
}

function syncSources(source, target) {
  checkedDirectory(target)
  const entries = readdirSync(source, { withFileTypes: true })
  const names = new Set(entries.map(entry => entry.name))
  for (const entry of entries) {
    const from = join(source, entry.name), to = join(target, entry.name)
    if (entry.isDirectory()) syncSources(from, to)
    else if (entry.isFile()) syncFile(from, to)
  }
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (entry.isFile() && /\.tsx?$/.test(entry.name) && !names.has(entry.name)) unlinkSync(join(target, entry.name))
  }
}

checkedDirectory(complete)
checkedDirectory(join(web, 'patches'))
checkedDirectory(join(web, 'sound'))
syncSources(join(root, 'src'), join(complete, 'src'))
for (const name of ['index.html', 'style.css', 'favicon.ico', 'shasav.otf', 'Lapisia-Elegant.otf', '东方旧作音色预制.jidaw']) {
  syncFile(join(root, name), join(complete, name))
}
syncFile(join(root, 'patches', patch), join(web, 'patches', patch))
// Touhou is already split for static hosting. PC-98 fits in one static file.
syncFile(join(root, 'sound', 'PC-98 Soundfont.sf2'), join(web, 'sound', 'PC-98 Soundfont.sf2'))
console.log('Web 完整版源码与 PC-98 音源已同步。')
