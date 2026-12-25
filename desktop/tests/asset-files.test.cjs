const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { resolveAsset, readBuiltinSound, hasBuiltinSound } = require('../electron/asset-files.cjs')
const { pruneLocales, verifyPackedBuiltinSamples, REQUIRED_SAMPLE_FILES } = require('../scripts/after-pack.cjs')

test('desktop bridge reads bundled PC-98 and rejects arbitrary paths', async () => {
  const result = await readBuiltinSound('PC-98 Soundfont.sf2')
  assert.equal(path.basename(result.path), 'PC-98 Soundfont.sf2')
  assert.equal(result.bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(result.bytes.toString('ascii', 8, 12), 'sfbk')
  assert.equal(await hasBuiltinSound('PC-98 Soundfont.sf2'), true)
  await assert.rejects(readBuiltinSound('../PC-98 Soundfont.sf2'), /路径/)
  await assert.rejects(readBuiltinSound('C:/PC-98 Soundfont.sf2'), /路径/)
  await assert.rejects(hasBuiltinSound('../PC-98 Soundfont.sf2'), /路径/)
})

test('builtin sound resolution honors priority roots, remembered SF2 and friendly missing message', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ji-daw-sound-roots-'))
  try {
    const userSoundRoot = path.join(root, 'user-sound')
    const resourcesSoundRoot = path.join(root, 'resources-sound')
    const externalDir = path.join(root, 'external')
    await fs.mkdir(path.join(resourcesSoundRoot, 'salamander'), { recursive: true })
    await fs.mkdir(userSoundRoot, { recursive: true })
    await fs.mkdir(externalDir, { recursive: true })

    await fs.writeFile(path.join(resourcesSoundRoot, 'salamander', 'C4.mp3'), 'res-sample')
    const opts = { userSoundRoot, resourcesSoundRoot, includeDefaultRoots: false }

    assert.equal(await hasBuiltinSound('salamander/C4.mp3', opts), true)
    assert.equal((await readBuiltinSound('salamander/C4.mp3', opts)).bytes.toString('utf8'), 'res-sample')

    assert.equal(await hasBuiltinSound('PC-98 Soundfont.sf2', opts), false)
    assert.equal(await hasBuiltinSound('Touhou.sf2', opts), false)
    await assert.rejects(readBuiltinSound('PC-98 Soundfont.sf2', opts), /未内置可选音源 PC-98 Soundfont\.sf2/)
    await assert.rejects(readBuiltinSound('Touhou.sf2', opts), /未内置可选音源 Touhou\.sf2/)

    const rememberedSf2 = path.join(externalDir, 'PC-98 Soundfont.sf2')
    await fs.writeFile(rememberedSf2, 'remembered-sf2')
    const optsWithKnown = { ...opts, knownAssets: { 'pc-98 soundfont.sf2': rememberedSf2, 'touhou.sf2': path.join(externalDir, 'bad.txt') } }
    assert.equal(await hasBuiltinSound('PC-98 Soundfont.sf2', optsWithKnown), true)
    assert.equal((await readBuiltinSound('PC-98 Soundfont.sf2', optsWithKnown)).bytes.toString('utf8'), 'remembered-sf2')
    assert.equal(await hasBuiltinSound('Touhou.sf2', optsWithKnown), false)

    await fs.writeFile(path.join(resourcesSoundRoot, 'PC-98 Soundfont.sf2'), 'resources-sf2')
    assert.equal((await readBuiltinSound('PC-98 Soundfont.sf2', optsWithKnown)).bytes.toString('utf8'), 'resources-sf2')

    await fs.writeFile(path.join(userSoundRoot, 'PC-98 Soundfont.sf2'), 'user-sf2')
    assert.equal((await readBuiltinSound('PC-98 Soundfont.sf2', optsWithKnown)).bytes.toString('utf8'), 'user-sf2')
  } finally {
    if (!path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}ji-daw-sound-roots-`)) throw new Error('Unexpected test cleanup target')
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('after-pack hook keeps only zh-CN and en-US locale paks and verifies required samples', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ji-daw-locales-'))
  try {
    const locales = path.join(root, 'locales')
    await fs.mkdir(locales, { recursive: true })
    for (const file of ['zh-CN.pak', 'en-US.pak', 'fr.pak', 'ja.pak', 'de.pak', 'readme.txt']) {
      await fs.writeFile(path.join(locales, file), file)
    }
    await pruneLocales(root)
    const remaining = (await fs.readdir(locales)).sort()
    assert.deepEqual(remaining, ['en-US.pak', 'readme.txt', 'zh-CN.pak'])

    await assert.rejects(verifyPackedBuiltinSamples(root), /缺少必需内置采样文件/)
    for (const rel of REQUIRED_SAMPLE_FILES) {
      const full = path.join(root, 'resources', 'sound', ...rel.split('/'))
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, 'sample')
    }
    await verifyPackedBuiltinSamples(root)

    const missingOne = path.join(root, 'resources', 'sound', 'salamander', 'C4.mp3')
    await fs.unlink(missingOne)
    await assert.rejects(verifyPackedBuiltinSamples(root), /salamander\/C4\.mp3/)
    await fs.writeFile(missingOne, 'sample')

    const nestedSf2 = path.join(root, 'resources', 'sound', 'salamander', 'Touhou.sf2')
    await fs.writeFile(nestedSf2, 'forbidden')
    await assert.rejects(verifyPackedBuiltinSamples(root), /不应包含 SF2 文件/)
    await fs.unlink(nestedSf2)
    await verifyPackedBuiltinSamples(root)
  } finally {
    if (!path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}ji-daw-locales-`)) throw new Error('Unexpected test cleanup target')
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('moved projects resolve relative, nearby and remembered assets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ji-daw-asset-test-'))
  try {
    const folder = path.join(root, 'moved-project'), fonts = path.join(folder, 'fonts')
    await fs.mkdir(fonts, { recursive: true })
    const font = path.join(fonts, 'Touhou.sf2'), projectPath = path.join(folder, 'song.jidaw')
    await fs.writeFile(font, 'test')
    assert.deepEqual(await resolveAsset({ kind: 'sf2', name: 'Touhou.sf2', path: 'fonts/Touhou.sf2', projectPath }), { path: font })
    assert.deepEqual(await resolveAsset({ kind: 'sf2', name: 'Touhou.sf2', path: path.join(root, 'old-folder', 'Touhou.sf2'), projectPath }), { path: font })
    assert.deepEqual(await resolveAsset({ kind: 'sf2', name: 'Touhou.sf2', projectPath: path.join(root, 'elsewhere', 'song.jidaw') }, { 'touhou.sf2': font }), { path: font })
    assert.equal(await resolveAsset({ kind: 'sf2', name: 'missing.sf2', projectPath }), null)
    assert.equal(await resolveAsset({ kind: 'audio', name: 'Touhou.sf2', path: font, projectPath }), null)
  } finally {
    if (!path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}ji-daw-asset-test-`)) throw new Error('Unexpected test cleanup target')
    await fs.rm(root, { recursive: true, force: true })
  }
})
