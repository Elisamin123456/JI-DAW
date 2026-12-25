const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const { deserializeProject, normalizeTuningDefinition, sanitizeProject, serializeProject } = require('../src/project-codec.ts')
const { AUTOSAVE_KEY, ProjectStore } = require('../src/project-store.ts')
const { makeDrumTrack, makeTrack } = require('../src/project-tracks.ts')
const { CHORD_PRESETS, createChordNotes } = require('../src/chords.ts')
const { intervalColor, intervalConnectionAnchors, intervalConnectionStyle, intervalName, parseRatio, primeLimit } = require('../src/ratio.ts')
const { drumLevel } = require('../src/mixer.ts')
const { parseMidi } = require('../src/midi.ts')
const { midiImportTracks } = require('../src/midi-import.ts')
const { drumVoiceForNote } = require('../src/drums.ts')
const { setSf2Program } = require('../src/soundfonts.ts')
const { createEffectiveNoteFrequency, indexNoteRelationships, recalculateProjectRatioNotes } = require('../src/note-relationships.ts')
const { nearestEdoGridFrequency, nearestTunedFrequency, tuningPitches } = require('../src/tuning.ts')

const note = (trackId, index) => ({ id: `note-${index}`, trackId, beat: index / 32, duration: .5, frequency: 440.125, velocity: .75 })
const pitchFields = ({ id, parentId, ratio, frequency, ghost }) => ({ id, parentId, ratio, frequency, ghost })
const centsBetween = (a, b) => Math.abs(1200 * Math.log2(a / b))
const testStore = project => new ProjectStore(() => project, {
  storage: () => ({ getItem: () => null, setItem: () => {} })
})

test('v2 file and history preserve every track, note, annotation and audio clip above old limits', () => {
  const tracks = Array.from({ length: 66 }, (_, index) => ({ ...makeTrack(index), id: `track-${index}` }))
  const melody = tracks[64]
  melody.instrument = { kind: 'sf2', name: 'External.sf2', path: 'media/External.sf2', programIndex: 2, bank: 0, missing: false }
  melody.notes = Array.from({ length: 10002 }, (_, index) => note(melody.id, index))
  Object.assign(melody.notes.at(-1), { ghost: true, parentId: 'note-0', ratio: { numerator: 7, denominator: 4, direction: 'up' }, frequency: 770.125 })
  melody.annotations = Array.from({ length: 1002 }, (_, index) => ({
    id: `annotation-${index}`, trackId: melody.id, beat: index / 16, frequency: 440.25, html: `<b>第 ${index} 拍</b>`
  }))
  const audio = tracks.at(-1)
  audio.type = 'audio'
  audio.audioClips = Array.from({ length: 258 }, (_, index) => ({
    id: `clip-${index}`, trackId: audio.id, name: `Clip ${index}`, path: `media/${index}.wav`, beat: index / 2,
    sourceDuration: 10, offsetSeconds: .125, gain: .5, missing: false
  }))

  const restored = deserializeProject(serializeProject({ version: 2, tracks }))
  assert.deepEqual(restored.tracks.map(track => track.id), tracks.map(track => track.id))
  assert.deepEqual(restored.tracks[64].notes.map(pitchFields), melody.notes.map(pitchFields))
  assert.deepEqual(restored.tracks[64].notes.map(({ trackId, beat, duration, velocity }) => ({ trackId, beat, duration, velocity })),
    melody.notes.map(({ trackId, beat, duration, velocity }) => ({ trackId, beat, duration, velocity })))
  assert.deepEqual(restored.tracks[64].annotations, melody.annotations)
  assert.deepEqual(restored.tracks[65].audioClips, audio.audioClips)
  assert.equal(restored.tracks[64].instrument.path, melody.instrument.path)
  assert.equal(restored.tracks[64].instrument.missing, false)
  assert.equal(restored.tracks[0].instrument.bundledId, 'pc98')

  const store = testStore(restored)
  const before = serializeProject(store.project)
  store.checkpoint()
  store.project.tracks[64].notes.at(-1).frequency = 822.51
  store.project.tracks[65].audioClips.at(-1).gain = .75
  store.commit()
  const after = serializeProject(store.project)
  assert.ok(store.undo())
  assert.equal(serializeProject(store.project), before)
  assert.ok(store.redo())
  assert.equal(serializeProject(store.project), after)
  store.flushAutosave()
})

test('legacy v2 samples open and round-trip with their notes, labels and asset references', () => {
  for (const filename of ['DEMO.jidaw', '东方旧作音色预制.jidaw', 'tests/七限纯律东方风试作.jidaw']) {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'))
    const project = sanitizeProject(raw)
    assert.deepEqual(project.pitchRatios, raw.pitchRatios, filename)
    assert.equal(project.tuningSystem, raw.tuningSystem ?? 'preset', filename)
    assert.deepEqual(project.tracks.map(track => track.id), raw.tracks.map(track => track.id), filename)
    project.tracks.forEach((track, index) => {
      const original = raw.tracks[index]
      assert.deepEqual(track.notes.map(pitchFields), original.notes.map(pitchFields), filename)
      assert.deepEqual(track.annotations, original.annotations ?? [], filename)
      assert.equal(track.instrument.programIndex, original.instrument.programIndex, filename)
      assert.equal(track.instrument.path, original.instrument.path, filename)
      if (original.instrument.bundledId) assert.equal(track.instrument.bundledId, original.instrument.bundledId)
    })
    assert.deepEqual(deserializeProject(serializeProject(project)), project, filename)
  }
})

test('project and tuning normalization retain field validation', () => {
  const track = makeTrack(0)
  track.notes = [null, { ...note(track.id, 0), frequency: NaN, duration: -2, beat: -1, ratio: { numerator: 3, denominator: 0 } }]
  const project = sanitizeProject({ version: 2, tracks: [null, track] })
  assert.equal(project.tracks.length, 1)
  assert.equal(project.tracks[0].notes.length, 1)
  const [clean] = project.tracks[0].notes
  assert.equal(clean.beat, 0)
  assert.equal(clean.duration, 1 / 32)
  assert.equal(clean.frequency, 440)
  assert.equal(clean.ratio, undefined)
  assert.throws(() => deserializeProject('{"version":1,"tracks":[]}'), /第 2 版/)
  const definition = normalizeTuningDefinition({ system: 'ratio', intervals: [{ numerator: 22, denominator: 18, name: ' 中性三度 ' }] })
  assert.deepEqual(definition.intervals, [{ numerator: 11, denominator: 9, name: '中性三度' }])
  assert.throws(() => normalizeTuningDefinition({ system: 'edo', edo: 31, intervals: [{ steps: 9 }, { steps: 9 }] }), /重复/)
})

test('MIDI import preserves per-channel 14-bit bends and RPN sensitivity at Note On to within 0.1 cent', () => {
  const events = Buffer.from([
    0, 0xb0, 101, 0, 0, 0xb0, 100, 0, 0, 0xb0, 6, 12, 0, 0xb0, 38, 35,
    0, 0xc0, 5,
    0, 0xe0, 59, 75, 0, 0x90, 69, 100,
    0, 0xe0, 0, 0, 0, 0x90, 0, 80,
    0, 0xe1, 21, 54, 0, 0x91, 60, 85,
    0, 0xe9, 0, 0, 0, 0x99, 51, 90,
    120, 0x80, 69, 0, 0, 0x80, 0, 0, 0, 0x81, 60, 0, 0, 0x89, 51, 0,
    0, 0xff, 0x2f, 0
  ])
  const trackHeader = Buffer.alloc(8)
  trackHeader.write('MTrk')
  trackHeader.writeUInt32BE(events.length, 4)
  const midi = parseMidi(Buffer.concat([Buffer.from('4d54686400000006000000010078', 'hex'), trackHeader, events]))
  const tracks = midiImportTracks(midi)
  const project = deserializeProject(serializeProject({ version: 2, tracks }))
  const channelOne = project.tracks.find(track => track.name.endsWith('Ch 1'))
  const channelTwo = project.tracks.find(track => track.name.endsWith('Ch 2'))
  const drum = project.tracks.find(track => track.type === 'drum')
  const expected = (pitch, bend, range) => 440 * 2 ** ((pitch + (bend - 8192) / 8192 * range - 69) / 12)
  assert.equal(channelOne.instrument.programIndex, 5)
  assert.ok(centsBetween(channelOne.notes[1].frequency, expected(69, 75 * 128 + 59, 12.35)) < .1)
  assert.ok(centsBetween(channelOne.notes[0].frequency, expected(0, 0, 12.35)) < .1)
  assert.ok(centsBetween(channelTwo.notes[0].frequency, expected(60, 54 * 128 + 21, 2)) < .1)
  assert.ok(centsBetween(drum.notes[0].frequency, expected(51, 8192, 2)) < .1)
  assert.equal(drum.notes[0].drumId, 'midi-51')
})

test('SF2 percussion switching, file recovery and history keep melodic metadata intact', () => {
  const track = makeTrack(0)
  track.notes = [note(track.id, 0), {
    ...note(track.id, 1), parentId: 'note-0', ratio: { numerator: 7, denominator: 6, direction: 'up' },
    frequency: 513.4791666666666, ghost: true
  }]
  const expected = track.notes.map(pitchFields)
  const store = testStore(sanitizeProject({ version: 2, tracks: [track] }))
  const melody = { name: 'Piano', bank: 0 }, drum = { name: 'Percussion', bank: 128 }
  const current = () => store.project.tracks[0]
  store.checkpoint()
  setSf2Program(current(), 143, drum)
  assert.equal(current().type, 'drum')
  assert.equal(drumVoiceForNote(current(), current().notes[0]).id, 'midi-69')
  assert.deepEqual(current().notes.map(pitchFields), expected)
  assert.ok(store.undo())
  assert.equal(current().type, 'instrument')
  assert.deepEqual(current().notes.map(pitchFields), expected)
  assert.ok(store.redo())
  assert.equal(current().type, 'drum')
  assert.deepEqual(current().notes.map(pitchFields), expected)
  store.flushAutosave()

  const recovered = deserializeProject(serializeProject(store.project)).tracks[0]
  recovered.instrument.path = 'relocated/External.sf2'
  setSf2Program(recovered, 10, drum)
  assert.equal(recovered.instrument.programIndex, 10)
  assert.deepEqual(recovered.notes.map(pitchFields), expected)
  setSf2Program(recovered, 0, melody)
  assert.equal(recovered.type, 'instrument')
  assert.deepEqual(recovered.notes.map(pitchFields), expected)

  const legacyDrum = makeDrumTrack(1)
  const drumNote = { ...note(legacyDrum.id, 0), drumId: 'snare' }
  assert.equal(drumVoiceForNote(legacyDrum, drumNote).id, 'midi-38')
  legacyDrum.drumVolumes = { snare: 0 }
  assert.equal(drumLevel(legacyDrum, 'midi-38'), 0)
  legacyDrum.drumVolumes['midi-38'] = .6
  assert.equal(drumLevel(legacyDrum, 'midi-38'), .6)
})

test('large reversed chains and many roots recalculate and project in linear passes', () => {
  const track = makeTrack(0)
  const size = 20000
  const root = note(track.id, 0)
  const chain = Array.from({ length: size }, (_, index) => index ? {
    ...note(track.id, index), parentId: `note-${index - 1}`,
    ratio: { numerator: 3, denominator: 2, direction: index % 2 ? 'up' : 'down' }
  } : root)
  const roots = Array.from({ length: 2000 }, (_, index) => note(track.id, size + index))
  track.notes = [...chain].reverse().concat(roots)
  const project = { tracks: [track], pitchTonic: 9, tuningSystem: 'edo', tuningEdo: 19, harmonizeRatiosToEdo: true }
  const index = indexNoteRelationships(track.notes)
  assert.equal(index.childrenByParent.get(root.id)[0], chain[1])
  assert.equal(index.byId.size, size + roots.length)
  recalculateProjectRatioNotes(project)
  assert.ok(centsBetween(chain.at(-1).frequency, root.frequency * 3 / 2) < 1e-6)
  assert.ok(centsBetween(chain.at(-2).frequency, root.frequency) < 1e-6)

  const frequencyOf = createEffectiveNoteFrequency(track, project, index.byId)
  const projectedRoot = nearestEdoGridFrequency(root.frequency, project)
  assert.ok(centsBetween(frequencyOf(chain.at(-1)), projectedRoot * 2 ** (11 / 19)) < 1e-6)
  track.notes.forEach(item => assert.ok(Number.isFinite(frequencyOf(item))))
  const a = { ...note('cycle', 0), parentId: 'note-1', ratio: { numerator: 1, denominator: 1, direction: 'up' } }
  const b = { ...a, id: 'note-1', parentId: a.id }
  assert.equal(createEffectiveNoteFrequency({ notes: [a, b] }, project)(a), projectedRoot)
})

test('nearestTunedFrequency builds the pitch table once and preserves the nearest pitch across octaves', () => {
  for (const config of [
    { pitchMode: 'ionian', pitchTonic: 2 },
    { tuningSystem: 'ratio', tuningIntervals: [{ numerator: 11, denominator: 9 }] },
    { tuningSystem: 'edo', tuningEdo: 31, tuningIntervals: [{ steps: 9 }, { steps: 22 }] }
  ]) {
    const tuning = sanitizeProject({ version: 2, tracks: [], ...config })
    const tonic = 440 * 2 ** (-9 / 12) * 2 ** (tuning.pitchTonic / 12)
    const pitches = tuningPitches(tuning)
    const tableKey = tuning.tuningSystem === 'preset' ? 'pitchRatios' : 'tuningIntervals'
    const table = tuning[tableKey]
    let builds = 0
    Object.defineProperty(tuning, tableKey, { get: () => { builds++; return table } })
    for (const input of [5, 8, 39.77, 261.625565, 444.44, 1040.25, 23999, 30000]) {
      const candidates = Array.from({ length: 19 }, (_, octave) => pitches.map(pitch => tonic * pitch.value * 2 ** (octave - 9)))
        .flat().filter(hz => hz >= 8 && hz <= 24000)
      const expected = candidates.reduce((a, b) => centsBetween(input, b) < centsBetween(input, a) ? b : a)
      builds = 0
      assert.equal(nearestTunedFrequency(input, tuning), expected)
      assert.equal(builds, 1)
    }
  }
})

test('autosave tolerates quota and storage access failures, preserves history, and coalesces later edits', async () => {
  const fallback = sanitizeProject({ version: 2, name: 'clean', tracks: [makeTrack(0)] })
  let quota = true
  const errors = [], writes = []
  let onSaved
  const store = new ProjectStore(() => fallback, {
    autosaveDelayMs: 15,
    onStorageError: error => errors.push(error.name),
    storage: () => ({
      getItem() { throw new DOMException('Storage unavailable', 'SecurityError') },
      setItem(key, text) {
        if (quota) throw new DOMException('Quota exceeded', 'QuotaExceededError')
        writes.push([key, text])
        onSaved?.()
      }
    })
  })
  store.checkpoint()
  store.project.name = 'unsaved edit'
  store.commit()
  assert.equal(errors.length, 0)
  store.flushAutosave()
  assert.deepEqual(errors, ['QuotaExceededError'])
  assert.equal(store.project.name, 'unsaved edit')
  assert.ok(store.undo())
  assert.equal(store.project.name, 'clean')
  assert.ok(store.redo())
  assert.equal(store.project.name, 'unsaved edit')

  quota = false
  const saved = new Promise(resolve => { onSaved = resolve })
  store.project.name = 'first edit'; store.commit()
  store.project.name = 'latest edit'; store.commit()
  assert.equal(writes.length, 0)
  await saved
  assert.equal(writes.length, 1)
  assert.equal(writes[0][0], AUTOSAVE_KEY)
  const reopened = new ProjectStore(() => { throw new Error('Stored project should load') }, {
    storage: () => ({ getItem: () => writes[0][1], setItem: () => {} })
  })
  assert.equal(reopened.project.name, 'latest edit')

  store.project.name = 'edit before opening another project'
  store.commit()
  store.replace({ ...reopened.project, name: 'opened project' })
  store.flushAutosave()
  assert.equal(writes.length, 2)
  assert.equal(deserializeProject(writes[1][1]).name, 'edit before opening another project')
  assert.equal(store.project.name, 'opened project')
  assert.equal(store.undo(), false)
})

test('JIDAW keeps explicit long projects and expands legacy bars for note and clip tails', () => {
  const melody = makeTrack(0)
  melody.notes = [{ ...note(melody.id, 0), beat: 1025, duration: 7 }]
  const audio = { ...makeTrack(1), type: 'audio' }
  audio.audioClips = [{ id: 'clip-after-256', trackId: audio.id, beat: 1031, sourceDuration: 12, offsetSeconds: 2 }]
  const raw = { version: 2, bpm: 60, signature: '4/4', bars: 256, tracks: [melody, audio] }
  const reloaded = deserializeProject(serializeProject(raw))
  assert.equal(reloaded.bars, 261)
  assert.equal(reloaded.tracks[0].notes[0].beat, 1025)
  assert.equal(reloaded.tracks[1].audioClips[0].beat, 1031)
  assert.equal(deserializeProject(serializeProject({ ...raw, bars: 600 })).bars, 600)
})

test('Shasav interval endpoints use the child span for every prime limit and short note length', () => {
  const childBaseX = 512
  const parentHead = 12
  const anchors = {
    2: [.5, .5], 3: [0, 0], 5: [1, 1], 7: [1, 0], 11: [0, 1], 13: [0, 0], 17: [1, 1]
  }
  for (const [limit, up] of Object.entries(anchors)) {
    for (const direction of ['up', 'down']) {
      const expected = direction === 'down' && ['7', '11'].includes(limit) ? [...up].reverse() : up
      const style = intervalConnectionStyle({ numerator: Number(limit), denominator: 1, direction })
      for (const length of [0, 1.5, 6, 40]) {
        const { childX, parentX } = intervalConnectionAnchors(childBaseX, length, style)
        for (const [index, endpoint] of [childX, parentX].entries()) {
          const anchor = expected[index]
          assert.notEqual(endpoint, parentHead)
          assert.ok(endpoint >= childBaseX && endpoint <= childBaseX + length, `${limit}-limit, ${direction}, ${length}px`)
          assert.equal(endpoint, childBaseX + length * anchor - Math.sign(anchor - .5) * Math.min(style.width / 2, length / 2))
        }
      }
    }
  }
  const style = intervalConnectionStyle(parseRatio(19, 16, 'up'))
  for (const [length, offset] of [[0, 0], [1.5, .75], [6, 3], [9, 4.5], [10, 5.5], [37.5, 23.25], [40, 24.8]]) {
    const x = childBaseX + offset
    assert.deepEqual(intervalConnectionAnchors(childBaseX, length, style), { childX: x, parentX: x }, `19-limit, ${length}px`)
  }
})

test('19-limit and higher connections use distinct vertical styles', () => {
  const limits = [19, 23, 29, 31, 37]
  const colors = limits.map(limit => {
    const ratio = parseRatio(limit, limit < 32 ? 16 : 32, 'up')
    const { color, ...geometry } = intervalConnectionStyle(ratio)
    const anchor = limit === 19 ? 0.62 : .5
    assert.deepEqual(geometry, { width: 9, childAnchor: anchor, parentAnchor: anchor, middleOffset: 0 })
    assert.deepEqual(intervalConnectionStyle({ ...ratio, direction: 'down' }), { color, ...geometry })
    assert.equal(intervalColor(ratio), color)
    assert.notEqual(color, '#d6dde5')
    return color
  })
  assert.deepEqual(colors.slice(0, 4), ['#c8cdd6', '#5d9bff', '#e879d4', '#5ce8b8'])
  const legacyColors = [2, 3, 5, 7, 11, 13, 17].map(limit => intervalColor(parseRatio(limit, 1, 'up')))
  assert.equal(new Set([...legacyColors, ...colors]).size, legacyColors.length + limits.length)
})

test('17-limit and 19-limit otonal and utonal intervals have named ratios', () => {
  for (const [numerator, denominator, limit, name] of [
    [17, 8, 17, '第 17 谐音'], [17, 16, 17, '十七限小二度'], [32, 17, 17, '下行十七限大七度'],
    [19, 16, 19, '十九限小三度'], [32, 19, 19, '下行十九限大六度']
  ]) {
    const ratio = parseRatio(numerator, denominator, 'up')
    assert.equal(primeLimit(ratio), limit)
    assert.equal(intervalName(ratio), name)
    if (numerator === 32) assert.equal(intervalName(parseRatio(denominator, 16, 'down')), name)
  }
  assert.equal(intervalName({ numerator: 34, denominator: 16, direction: 'up' }), '第 17 谐音')
  assert.equal(intervalName(parseRatio(17, 4, 'up')), '十七限小二度')
})

test('inserting a chord works after an instrument track passes 10000 notes', () => {
  const track = makeTrack(0)
  track.notes = Array.from({ length: 10_001 }, (_, index) => note(track.id, index))
  const root = track.notes[0], chord = CHORD_PRESETS.find(entry => entry.id === 'harmonic-seventh')
  let next = 0
  track.notes.push(...createChordNotes(root, track, chord, () => `harmony-${next++}`))
  assert.equal(track.notes.length, 10_004)
  assert.deepEqual(track.notes.slice(-3).map(voice => voice.ratio.numerator), [5, 3, 7])
  assert.ok(track.notes.slice(-3).every(voice => voice.parentId === root.id))
})
