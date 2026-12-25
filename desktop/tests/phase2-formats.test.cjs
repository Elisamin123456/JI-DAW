const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const { deserializeProject, normalizeTuningDefinition, sanitizeProject, sanitizeSignature, serializeProject } = require('../src/project-codec.ts')
const { makeDrumTrack, makeTrack } = require('../src/project-tracks.ts')
const { createEffectiveNoteFrequency } = require('../src/note-relationships.ts')
const { defaultRegularTemperament, regularPrimeCents, temperedRatioCents, wellTemperamentCents } = require('../src/temperament.ts')
const { meter, meterPulses, projectBarsForContent } = require('../src/timing.ts')
const { LEGACY_C4, PITCH_MODES, edoHarmonizationActive, keyboardFrequency, nearestEdoGridFrequency, nearestTunedFrequency, tuningGrid, tuningHarmonizationActive, tuningNoteName, tuningPeriod, tuningPitches, tuningScaleIntervals } = require('../src/tuning.ts')
const { parseScl, exportScl, parseKbm, exportKbm, parseTun, exportTun } = require('../src/tuning-formats.ts')
const { parseMusicXml, exportMusicXml } = require('../src/musicxml.ts')
const { parseMidi } = require('../src/midi.ts')
const { createMtsSingleNoteTuning, exportMidi } = require('../src/midi-export.ts')
const { midiImportTracks } = require('../src/midi-import.ts')

const hz = pitch => 440 * 2 ** ((pitch - 69) / 12)
const centsBetween = (a, b) => Math.abs(1200 * Math.log2(a / b))
const assertFrequency = (actual, expected, tolerance = 1e-6) => {
  const cents = centsBetween(actual, expected)
  assert.ok(cents < tolerance, 'expected ' + expected + ' Hz, got ' + actual + ' Hz (' + cents + ' cents)')
}
const project = fields => sanitizeProject({ version: 2, tracks: [], ...fields })
const tuneProject = definition => project({
  tuningSystem: definition.system, tuningEdo: definition.edo, tuningIntervals: definition.intervals,
  tuningName: definition.name, periodRatio: definition.periodRatio, periodCents: definition.periodCents,
  referenceHz: definition.referenceHz, keyboardMapping: definition.keyboardMapping
})
const mapping = (middleKey = 60) => ({ firstKey: 0, lastKey: 127, middleKey, referenceKey: 69, periodDegree: 0, degrees: [] })
const note = (track, id, pitch, beat = 0, duration = 1) => ({ trackId: track.id, id: String(id), frequency: hz(pitch), beat, duration, velocity: .75 })

test('Scala SCL and KBM preserve ordered ratios, fractional cents, a tritave and a 442 Hz sparse keyboard mapping', () => {
  const scl = '! Scala example\nBohlen-Pierce & mixed\n4 ! degrees\n7/5 ignored label\n250.125\n2\n3/1 ! tritave'
  const kbm = '! custom keyboard\n4\n12\n100\n60\n62\n442.0\n5\n-1\nx\n3\n6'
  const definition = { ...parseScl(scl), ...parseKbm(kbm) }
  const tuning = project({ ...tuneProject(definition), tracks: [makeTrack(0)] })
  assert.equal(tuningPeriod(tuning), 3)
  assert.deepEqual(tuning.tuningIntervals.map(({ numerator, denominator, cents }) => [numerator, denominator, cents]), [
    [7, 5, undefined], [undefined, undefined, 250.125], [2, 1, undefined]
  ])
  assert.equal(tuning.referenceHz, 442)
  assertFrequency(keyboardFrequency(62, tuning), 442)
  assertFrequency(keyboardFrequency(64, tuning), 663)
  assertFrequency(keyboardFrequency(59, tuning), 221 * 7 / 5)
  assert.equal(keyboardFrequency(61, tuning), undefined)
  assert.equal(keyboardFrequency(8, tuning), undefined)
  assert.deepEqual(parseKbm(exportKbm(tuning)), parseKbm(kbm))
  assert.deepEqual(parseScl(exportScl(tuning, definition.name)), parseScl(scl))
  assert.deepEqual(normalizeTuningDefinition(JSON.parse(JSON.stringify(definition))), definition)
  assert.deepEqual(deserializeProject(serializeProject(tuning)), tuning)
  const blankName = parseScl('! blank description\n\n2\n2.5\n1200.0')
  assert.equal(blankName.periodCents, 1200)
  assert.equal(blankName.intervals[0].cents, 2.5)
  assert.deepEqual(parseScl('limits\n2\n2147483647/2147483646\n2').intervals[0].numerator, 2147483647)
  assert.throws(() => parseKbm(kbm.replace('\n62\n', '\n61\n')), /参考键未映射/)
})

test('19-EDO provides the same full pitch grid, snapping and harmonization until an explicit subset is entered', () => {
  const tuning = project({ tuningSystem: 'edo', tuningEdo: 19, referenceHz: 442, harmonizeRatiosToEdo: true })
  assert.equal(tuningPitches(tuning).length, 19)
  assert.equal(tuningPitches(tuneProject(parseScl(exportScl(tuning, '19-EDO')))).length, 19)
  const grid = [...tuningGrid(tuning, 442, 883.9999)]
  assert.equal(grid.length, 19)
  grid.forEach(({ frequency }, index) => {
    const expected = 442 * 2 ** (index / 19)
    assertFrequency(frequency, expected)
    const input = expected * 2 ** (.19 / 19)
    assertFrequency(nearestTunedFrequency(input, tuning), expected)
    assertFrequency(nearestEdoGridFrequency(input, tuning), expected)
  })
  const subset = { ...tuning, tuningIntervals: [{ steps: 3 }, { steps: 14 }] }
  assert.equal(tuningPitches(subset).length, 3)
  const tritave = { ...tuning, periodRatio: [3, 1] }
  const track = makeTrack(0)
  const parent = { ...note(track, 'root', 69), frequency: 442 }
  const child = { ...note(track, 'child', 76), parentId: parent.id, ratio: { numerator: 3, denominator: 2, direction: 'up' } }
  track.notes = [parent, child]
  const step = Math.round(Math.log(3 / 2) / Math.log(3) * 19)
  assert.equal(edoHarmonizationActive(tritave), true)
  assertFrequency(createEffectiveNoteFrequency(track, tritave)(child), 442 * 3 ** (step / 19))
  assertFrequency(nearestTunedFrequency(442 * 3 ** (step / 19), tritave), 442 * 3 ** (step / 19))
  assert.equal(createEffectiveNoteFrequency(track, { ...tritave, harmonizeRatiosToEdo: false })(child), child.frequency)
})

test('AnaMark V2 retains 19-EDO and mixed tritave keyboard frequencies at 442 Hz', () => {
  const examples = [
    project({ tuningSystem: 'edo', tuningEdo: 19, referenceHz: 442, keyboardMapping: mapping() }),
    project({ tuningSystem: 'ratio', tuningIntervals: [{ numerator: 7, denominator: 5 }, { cents: 800.12345 }, { numerator: 7, denominator: 3 }],
      periodRatio: [3, 1], referenceHz: 442, keyboardMapping: mapping() })
  ]
  for (const [index, original] of examples.entries()) {
    const data = exportTun(original, '调律 ' + index)
    assert.match(data, /\[Tuning\][\s\S]*\[Exact Tuning\][\s\S]*\[Functional Tuning\]/)
    const definition = parseTun(data)
    const tuning = tuneProject(definition)
    assert.equal(definition.name, '调律 ' + index)
    assertFrequency(tuning.referenceHz, 442)
    assertFrequency(tuningPeriod(tuning), tuningPeriod(original))
    assert.equal(tuningPitches(tuning).length, tuningPitches(original).length)
    for (let key = 0; key < 128; key++) assertFrequency(keyboardFrequency(key, tuning), keyboardFrequency(key, original))
    const exactOnly = data.replace(/\[Functional Tuning\][\s\S]*?(?=\[Scale End\])/, '')
    const exact = tuneProject(parseTun(exactOnly))
    for (let key = 0; key < 128; key++) assertFrequency(keyboardFrequency(key, exact), keyboardFrequency(key, original))
  }
})

test('AnaMark accepts legacy integer tables, exact auto completion and functional keyboard mappings', () => {
  const legacy = tuneProject(parseTun('[Tuning]\nNote 69 = 6905 ; A4 offset'))
  assertFrequency(keyboardFrequency(69, legacy), hz(69.05))
  const exact = tuneProject(parseTun('[Tuning]\nNote 69 = 100\n[Exact Tuning]\nBaseFreq = 8.25\nNote 4 = 412.5\nNote 12 = 1200'))
  assertFrequency(keyboardFrequency(4, exact), 8.25 * 2 ** (412.5 / 1200))
  assertFrequency(keyboardFrequency(16, exact), 2 * keyboardFrequency(4, exact))
  const functional = tuneProject(parseTun('[Exact Tuning]\nNote 127 = 2\n[Functional Tuning]\nInitEqual = (69,442)\nNote 1 = "#> -1 * 3 / 2"\n[Mapping]\nKeyboard 3 = 1'))
  assertFrequency(keyboardFrequency(3, functional), keyboardFrequency(0, functional) * 1.5)
  assertFrequency(keyboardFrequency(69, functional), 442)
  assert.equal(functional.keyboardMapping.keyFrequencies.length, 128)
  const restored = tuneProject(parseTun(exportTun(functional)))
  for (let key = 0; key < 128; key++) assertFrequency(keyboardFrequency(key, restored), keyboardFrequency(key, functional))
})

test('MusicXML preserves parts, chords, rests, voices, decimal alters and ties across measures', () => {
  const fixture = [
    '<?xml version="1.0"?><!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0"><work><work-title>Test &#x266A;</work-title></work><part-list>',
    '<score-part id="P1"><part-name>弦乐 &amp; 合奏</part-name></score-part>',
    '<score-part id="P2"><part-name><![CDATA[鼓 <1>]]></part-name><score-instrument id="I2"><instrument-name>Ride</instrument-name></score-instrument><midi-instrument id="I2"><midi-channel>10</midi-channel><midi-unpitched>52</midi-unpitched></midi-instrument></score-part>',
    '</part-list><part id="P1"><measure number="1">',
    '<attributes><divisions>12</divisions><time><beats>5</beats><beat-type>8</beat-type></time></attributes>',
    '<direction><direction-type><metronome><beat-unit>eighth</beat-unit><per-minute>200</per-minute></metronome></direction-type><sound tempo="137.25"/></direction>',
    '<note><grace/><pitch><step>D</step><octave>4</octave></pitch></note><note><rest/><duration>18</duration></note>',
    '<note><pitch><step>C</step><alter>0.37234567</alter><octave>4</octave></pitch><duration>12</duration><tie type="start"/><voice>1</voice></note>',
    '<note><chord/><pitch><step>E</step><alter>-0.34</alter><octave>4</octave></pitch><duration>12</duration><voice>1</voice></note>',
    '<backup><duration>18</duration></backup><note><pitch><step>A</step><alter>-0.24</alter><octave>3</octave></pitch><duration>18</duration><voice>2</voice></note>',
    '</measure><measure number="2"><attributes><divisions>24</divisions></attributes>',
    '<note><pitch><step>C</step><alter>0.372345670</alter><octave>4</octave></pitch><duration>16</duration><tie type="stop"/><voice>1</voice></note>',
    '</measure></part><part id="P2"><measure number="1"><attributes><divisions>12</divisions></attributes><forward><duration>6</duration></forward>',
    '<note><unpitched><display-step>A</display-step><display-octave>4</display-octave></unpitched><duration>6</duration><instrument id="I2"/></note>',
    '</measure></part></score-partwise>'
  ].join('\n')
  const score = parseMusicXml(fixture)
  assert.equal(score.name, 'Test ♪')
  assert.equal(score.signature, '5/8')
  assert.equal(score.bpm, 137.25)
  assert.deepEqual(score.tracks.map(track => track.name), ['弦乐 & 合奏', '鼓 <1>'])
  const [strings, drums] = score.tracks
  assert.deepEqual(strings.notes.map(note => note.beat), [1, 1.5, 1.5])
  const tied = strings.notes.find(note => note.duration > 1.6 && note.beat === 1.5)
  assert.ok(Math.abs(tied.duration - 5 / 3) < 1e-12)
  assertFrequency(tied.frequency, hz(60.37234567))
  assert.equal(drums.type, 'drum')
  assert.equal(drums.notes[0].drumId, 'midi-51')
  const xml = exportMusicXml(project(score))
  for (const token of ['<score-partwise version="4.0">', '<chord/>', '<rest', '<tie type="start"/>', '<tie type="stop"/>', '<backup>', '<alter>0.372345670</alter>']) {
    assert.ok(xml.includes(token), token)
  }
  const restored = parseMusicXml(xml)
  const normalize = track => [...track.notes].sort((a, b) => a.beat - b.beat || a.frequency - b.frequency)
  assert.equal(restored.tracks.length, score.tracks.length)
  assert.equal(restored.bpm, score.bpm)
  assert.equal(restored.signature, score.signature)
  restored.tracks.forEach((track, index) => {
    assert.equal(track.name, score.tracks[index].name)
    const notes = normalize(track), originals = normalize(score.tracks[index])
    assert.equal(notes.length, originals.length)
    notes.forEach((note, position) => {
      const expected = originals[position]
      assert.ok(Math.abs(note.beat - expected.beat) < 1e-10)
      assert.ok(Math.abs(note.duration - expected.duration) < 1e-10)
      assertFrequency(note.frequency, expected.frequency, .5)
      assert.equal(note.drumId, expected.drumId)
    })
  })
})

test('MusicXML writes B-flat for both pure and equal-tempered F4 down a pure fifth', () => {
  for (const [frequency, alter] of [[352, '-0.882687147'], [hz(65), '-1.019550009']]) {
    const track = makeTrack(0)
    const root = { ...note(track, 'f', 65), frequency }
    const child = { ...note(track, 'flat', 58, 1), frequency: frequency * 2 / 3, parentId: root.id,
      ratio: { numerator: 3, denominator: 2, direction: 'down' } }
    track.notes = [root, child]
    const score = { ...project({ tuningSystem: 'preset', jiPreset: 'duodene', pitchTonic: 9 }), tracks: [track] }
    const xml = exportMusicXml(score)
    assert.ok(xml.includes(`<pitch><step>B</step><alter>${alter}</alter><octave>3</octave></pitch>`))
    const restored = parseMusicXml(xml).tracks[0].notes
    assert.equal(restored.length, 2)
    restored.forEach((item, index) => assertFrequency(item.frequency, track.notes[index].frequency, 5.1e-8))
  }
})

test('MusicXML clamps written octaves to 0..9 for extreme frequencies while preserving exact Hz', () => {
  const track = makeTrack(0)
  track.notes = [
    { ...note(track, 'sub', 11, 0), frequency: 10 },
    { ...note(track, 'm11', 11, 1), frequency: hz(11) },
    { ...note(track, 'hi', 120, 2), frequency: 18000 }
  ]
  const xml = exportMusicXml({ ...project(), tracks: [track] })
  const octaves = [...xml.matchAll(/<octave>(-?\d+)<\/octave>/g)].map(match => Number(match[1]))
  assert.equal(octaves.length, 3)
  assert.ok(octaves.every(oct => oct >= 0 && oct <= 9), `expected octaves in 0..9, got ${octaves.join(', ')}`)
  const restored = parseMusicXml(xml).tracks[0].notes
  assert.equal(restored.length, 3)
  restored.forEach((item, index) => assertFrequency(item.frequency, track.notes[index].frequency, 5.1e-8))
})

test('MusicXML export survives extreme KBM scaleDegreeRatio overflow and subnormal referenceHz without dropping notes', () => {
  const track = makeTrack(0)
  track.notes = [
    { ...note(track, 'a4', 69, 0), frequency: 440 },
    { ...note(track, 'e5', 76, 1), frequency: 660 }
  ]
  const overflowKbm = {
    ...project({ tuningSystem: 'edo', tuningEdo: 12 }),
    keyboardMapping: { firstKey: 0, lastKey: 127, middleKey: 60, referenceKey: 69, periodDegree: 2048, degrees: [0] },
    referenceHz: 440,
    tracks: [track]
  }
  const tinyRef = { ...project({ tuningSystem: 'edo', tuningEdo: 12 }), referenceHz: 1e-307, tracks: [track] }
  for (const score of [overflowKbm, tinyRef]) {
    const xml = exportMusicXml(score)
    assert.ok(!xml.includes('undefined') && !xml.includes('NaN'), xml)
    const restored = parseMusicXml(xml).tracks[0].notes
    assert.equal(restored.length, 2)
    restored.forEach((item, index) => assertFrequency(item.frequency, track.notes[index].frequency, 5.1e-8))
  }
})

test('E Pythagorean Locrian spells 2187/2048 as E-sharp and a fifth below it as A-sharp', () => {
  const tuning = project({ tuningSystem: 'preset', jiPreset: 'pythagorean', pitchTonic: 4, pitchMode: 'locrian' })
  const track = makeTrack(0)
  const e4 = hz(64), eSharp4 = e4 * 2187 / 2048
  const root = { ...note(track, 'e-sharp', 65, 0), frequency: eSharp4 }
  const child = { ...note(track, 'a-sharp', 58, 1), frequency: eSharp4 * 2 / 3, parentId: root.id,
    ratio: { numerator: 3, denominator: 2, direction: 'down' } }
  track.notes = [root, child]
  const byId = new Map(track.notes.map(item => [item.id, item]))
  assert.equal(tuningNoteName(root, byId, tuning), 'E♯4')
  assert.equal(tuningNoteName(child, byId, tuning), 'A♯3')
  const xml = exportMusicXml({ ...tuning, tracks: [track] })
  assert.match(xml, /<step>E<\/step><alter>1\.\d{9}<\/alter><octave>4<\/octave>/)
  assert.match(xml, /<step>A<\/step><alter>1\.\d{9}<\/alter><octave>3<\/octave>/)
  const restored = parseMusicXml(xml).tracks[0].notes
  assert.equal(restored.length, 2)
  restored.forEach((item, i) => assertFrequency(item.frequency, track.notes[i].frequency, 5.1e-8))
})

test('FJS comma drift leaves stored, playback and MusicXML frequencies intact', () => {
  const track = makeTrack(0)
  const scale = project({ tuningSystem: 'preset', jiPreset: 'duodene', pitchTonic: 0, harmonizeRatiosToEdo: false })
  const root = { ...note(track, 'root', 60), ghost: true }
  track.notes = [root]
  for (let i = 1; i <= 20; i++) {
    const parent = track.notes.at(-1)
    track.notes.push({ ...note(track, i, 60), ghost: i < 20, parentId: parent.id,
      ratio: { numerator: 33, denominator: 32, direction: 'up' }, frequency: parent.frequency * 33 / 32 })
  }
  const stored = track.notes.map(item => item.frequency)
  const last = track.notes.at(-1)
  assert.ok(stored.at(-1) > hz(70))
  const notes = new Map(track.notes.map(item => [item.id, item]))
  assert.equal(tuningNoteName(last, notes, scale), 'C4¹¹')
  const xml = exportMusicXml({ ...scale, tracks: [track] })
  assert.match(xml, /<step>C<\/step><alter>10\.\d{9}<\/alter><octave>4<\/octave>/)
  const restored = parseMusicXml(xml).tracks[0].notes
  assert.equal(restored.length, 1)
  assertFrequency(restored[0].frequency, stored.at(-1), 5.1e-8)
  assert.deepEqual(track.notes.map(item => item.frequency), stored)
  assert.deepEqual(track.notes.map(createEffectiveNoteFrequency(track, scale)), stored)
})

test('MusicXML keeps written octaves across C and calculates microtonal alters from the natural letter', () => {
  for (const [pitchTonic, rootHz, n, d, step, octave, naturalMidi] of [
    [0, hz(60), 17, 16, 'D', 4, 62], [0, hz(60), 13, 8, 'A', 4, 69], [0, hz(72), 13, 8, 'A', 5, 81], [9, 440, 13, 8, 'F', 5, 77],
    [1, hz(61), 15, 8, 'B', 4, 71], [0, hz(60) * 4 / 3, 7, 5, 'C', 5, 72]
  ]) {
    const track = makeTrack(0)
    const root = { ...note(track, 'root', 60), frequency: rootHz, ghost: true }
    const frequency = rootHz * n / d
    track.notes = [root, { ...note(track, 'child', 60), parentId: root.id, frequency,
      ratio: { numerator: n, denominator: d, direction: 'up' } }]
    const xml = exportMusicXml({ ...project({ tuningSystem: 'preset', jiPreset: 'duodene', pitchTonic }), tracks: [track] })
    const alter = (69 + 12 * Math.log2(frequency / 440) - naturalMidi).toFixed(9)
    assert.ok(xml.includes(`<pitch><step>${step}</step><alter>${alter}</alter><octave>${octave}</octave></pitch>`))
    const restored = parseMusicXml(xml).tracks[0].notes
    assert.equal(restored.length, 1)
    assertFrequency(restored[0].frequency, frequency, 5.1e-8)
  }
})

test('MusicXML tolerates namespace prefixes, pickups and meter changes, and converts dotted metronomes to quarter BPM', () => {
  const xml = '<m:score-partwise xmlns:m="urn:score"><m:part id="P"><measure number="0" implicit="yes">'
    + '<attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes>'
    + '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>80</per-minute></metronome></direction-type></direction>'
    + '<note><rest/><duration>1</duration></note></measure>'
    + '<measure number="1"><attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>2</duration></note></measure>'
    + '<measure number="2"><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></m:part></m:score-partwise>'
  const score = parseMusicXml(xml)
  assert.equal(score.signature, '6/8')
  assert.equal(score.bpm, 120)
  assert.equal(score.tracks[0].notes[0].beat, 3)
  Object.assign(score.tracks[0].notes[0], { beat: 1 / 11, duration: 1 / 13 })
  const [unusual] = parseMusicXml(exportMusicXml(project(score))).tracks[0].notes
  assert.ok(Math.abs(unusual.beat - 1 / 11) < 1e-9)
  assert.ok(Math.abs(unusual.duration - 1 / 13) < 1e-9)
  assert.throws(() => parseMusicXml('<score-partwise><part></score-partwise>'), /闭合/)
})

test('SMF Format 1 writes a conductor and separate named parts with program, bank, channel-10 drums and exact short durations', () => {
  const melody = makeTrack(0, '旋律 19-EDO'), bass = makeTrack(1, '低音'), drums = makeDrumTrack(2, '鼓轨')
  melody.instrument.midiProgram = 7
  melody.instrument.midiBank = 2 * 128 + 5
  bass.instrument.programIndex = 51
  melody.notes = [note(melody, 1, 69.137, 0, 1 / 64), note(melody, 2, 72.41), note(melody, 3, 76.41)]
  bass.notes = [note(bass, 1, 37.03)]
  drums.notes = [{ ...note(drums, 1, 51, .5, 1 / 8), drumId: 'midi-51' }]
  const music = project({ name: '导出测试', signature: '5/8', bpm: 132, tracks: [melody, bass, drums] })
  const bytes = Buffer.from(exportMidi(music)), parsed = parseMidi(bytes)
  assert.equal(bytes.readUInt16BE(8), 1)
  assert.equal(bytes.readUInt16BE(10), 4)
  for (let offset = 14, count = 0; offset < bytes.length;) {
    assert.equal(bytes.toString('ascii', offset, offset + 4), 'MTrk')
    offset += 8 + bytes.readUInt32BE(offset + 4)
    if (++count === 4) assert.equal(offset, bytes.length)
  }
  assert.deepEqual(parsed.tracks.map(track => track.name), ['导出测试', melody.name, bass.name, drums.name])
  assert.deepEqual(parsed.tracks.map(track => track.notes.length), [0, 3, 1, 1])
  assert.deepEqual(parsed.tracks[1].notes.map(item => item.bank), [261, 261, 261])
  assert.equal(parsed.tracks[2].notes[0].program, 51)
  assert.equal(parsed.tracks[3].notes[0].channel, 9)
  assert.equal(new Set(parsed.tracks[1].notes.map(item => item.channel)).size, 2)
  assert.ok(parsed.tracks[1].notes.every(item => item.channel !== parsed.tracks[2].notes[0].channel))
  const imported = deserializeProject(serializeProject(project({ tracks: midiImportTracks(parsed) }))).tracks
  assert.deepEqual(imported.map(track => track.name), [melody.name, bass.name, drums.name])
  assert.equal(imported[0].instrument.midiProgram, 7)
  assert.equal(imported[0].instrument.midiBank, 261)
  assert.equal(imported[2].notes[0].drumId, 'midi-51')
  assert.equal(imported[0].notes[0].duration, 1 / 64)
  imported.forEach((track, index) => track.notes.forEach((item, position) => assertFrequency(item.frequency, music.tracks[index].notes[position].frequency, .5)))
})

test('MIDI reports channel exhaustion across tracks and simultaneous bends, while sharing compatible bend channels', () => {
  const tracks = Array.from({ length: 16 }, (_, index) => {
    const track = makeTrack(index, '轨道 ' + (index + 1))
    track.notes = [note(track, 1, 60 + index)]
    return track
  })
  assert.throws(() => exportMidi(project({ tracks })), /轨道 16.*15 个旋律通道已耗尽/)
  const track = tracks[0]
  track.notes = Array.from({ length: 16 }, (_, index) => note(track, index, 60 + index / 32))
  assert.throws(() => exportMidi(project({ tracks: [track] })), /独立弯音/)
  track.notes = Array.from({ length: 24 }, (_, index) => note(track, index, 60 + index + .125))
  assert.equal(new Set(parseMidi(exportMidi(project({ tracks: [track] }))).tracks[1].notes.map(item => item.channel)).size, 1)
})

function smf(...tracks) {
  const header = Buffer.from('4d54686400000006000100000078', 'hex')
  header.writeUInt16BE(tracks.length, 10)
  const parts = tracks.flatMap(events => {
    const chunk = Buffer.from('4d54726b00000000', 'hex')
    chunk.writeUInt32BE(events.length, 4)
    return [chunk, Buffer.from(events)]
  })
  return Buffer.concat([header, ...parts])
}
const end = [0, 0xff, 0x2f, 0]

test('MTS applies global bulk dumps, split real-time single note changes and pitch bend in MIDI time order', () => {
  const table = Array.from({ length: 128 }, (_, key) => key === 69 ? [72, 32, 0] : [key, 0, 0]).flat()
  const dump = [0x7e, 0x7f, 8, 1, 0, ...Array(16).fill(32), ...table]
  dump.push(dump.reduce((a, b) => a ^ b, 0), 0xf7)
  const realtime = [...createMtsSingleNoteTuning([{ key: 69, frequency: 442 }])]
  assert.deepEqual(realtime.slice(0, 8), [0xf0, 0x7f, 0x7f, 8, 2, 0, 1, 69])
  const setup = [0, 0xf0, 0x83, dump.length - 384, ...dump,
    60, 0xf0, 4, ...realtime.slice(1, 5), 0, 0xf7, realtime.length - 5, ...realtime.slice(5), ...end]
  const part = [0, 0xe0, 0, 72, 0, 0x90, 69, 100, 30, 0x80, 69, 0,
    30, 0xe0, 0, 64, 0, 0x90, 69, 100, 30, 0x80, 69, 0, ...end]
  const [track] = midiImportTracks(parseMidi(smf(setup, part)))
  assert.equal(track.notes.length, 2)
  assertFrequency(track.notes[0].frequency, hz(72.5))
  assertFrequency(track.notes[1].frequency, 442, .01)
})

test('MTS handles banked tuning selection without confusing it with the note instrument program', () => {
  const sysex = createMtsSingleNoteTuning([{ key: 60, frequency: hz(61.5) }], { bank: 6, program: 2 })
  const setup = [0, 0xf0, sysex.length - 1, ...sysex.slice(1), ...end]
  const part = [
    0, 0xc0, 42,
    0, 0xb0, 101, 0, 0, 0xb0, 100, 4, 0, 0xb0, 6, 6,
    0, 0xb0, 100, 3, 0, 0xb0, 6, 2,
    0, 0x90, 60, 100, 60, 0x80, 60, 0, ...end
  ]
  const [track] = midiImportTracks(parseMidi(smf(setup, part)))
  assert.equal(track.instrument.midiProgram, 42)
  assertFrequency(track.notes[0].frequency, hz(61.5))
})

test('long MIDI and MusicXML round trips preserve notes beyond beat 1024 and expand imported bars', () => {
  const { projectBarsForContent } = require('../src/timing.ts')
  const track = makeTrack(0)
  track.notes = [note(track, 'late', 69, 1025, 5)]
  const source = project({ bars: 256, tracks: [track] })
  const xml = parseMusicXml(exportMusicXml(source))
  const midi = parseMidi(exportMidi(source))
  for (const [tracks, minimum] of [[xml.tracks, xml.bars], [midiImportTracks(midi), 0]]) {
    assert.equal(tracks[0].notes[0].beat, 1025)
    assert.equal(tracks[0].notes[0].duration, 5)
    assert.equal(projectBarsForContent({ ...source, bars: 256, tracks }, minimum), 258)
  }
  assert.equal(xml.bars, 258)
})

test('same-key MIDI drums end before retrigger across shared tracks and keep the later hit duration', () => {
  const first = makeDrumTrack(0, 'First'), second = makeDrumTrack(1, 'Second')
  first.notes = [
    { ...note(first, 'long', 36, 0, 4), drumId: 'kick' },
    { ...note(first, 'retrigger', 36, 1, .25), drumId: 'kick' },
    { ...note(first, 'reverse-track-order', 36, 3, .5), drumId: 'kick' },
    { ...note(first, 'same-tick', 36, 3, .25), drumId: 'kick' }
  ]
  second.notes = [{ ...note(second, 'other-track', 36, 2, 4), drumId: 'kick' }]
  const { tracks, division } = parseMidi(exportMidi(project({ tracks: [first, second] })))
  assert.deepEqual(tracks[1].notes.map(n => [n.tick, n.durationTicks, n.channel]), [
    [0, division, 9], [division, division / 4, 9], [3 * division, 1, 9], [3 * division + 1, division / 4 - 1, 9]
  ])
  assert.equal(tracks[2].notes[0].tick, 2 * division)
  assert.equal(tracks[2].notes[0].durationTicks, division - 1)
})

test('MTS scale/octave 08 and 09 decode both SysEx modes and all channel mask groups', () => {
  for (const realtime of [0x7e, 0x7f]) for (const wide of [false, true]) {
    const offsets = Array.from({ length: 12 }, (_, key) => {
      if (wide) return key === 9 ? [0x20, 0] : [0x40, 0] // A = -50 cents
      return key === 9 ? [89] : [64] // A = +25 cents
    }).flat()
    const sysEx = [realtime, 0x7f, 8, wide ? 9 : 8, 2, 1, 1, ...offsets, 0xf7]
    const setup = [0, 0xf0, sysEx.length, ...sysEx, ...end]
    const part = [0, 1, 7, 15].flatMap(channel => [0, 0x90 | channel, 69, 100, 40, 0x80 | channel, 69, 0])
    const score = parseMidi(smf(setup, [...part, 0, 0x90, 81, 100, 40, 0x80, 81, 0, ...end]))
    const offset = wide ? -.5 : .25
    assert.deepEqual(score.tracks[1].notes.map(n => n.tunedPitch), [69 + offset, undefined, 69 + offset, 69 + offset, 81 + offset])
  }
})

test('optional MTS MIDI export round-trips simultaneous microtones and per-track tuning programs', () => {
  const first = makeTrack(0, 'MTS 1'), second = makeTrack(1, 'MTS 2')
  first.notes = [note(first, 1, 69.12345, 0, 2), note(first, 2, 69.31234, 0, 1), note(first, 3, 69.3321, 2, 1)]
  second.notes = [note(second, 4, 69.2345), note(second, 5, 3.2345)]
  const score = parseMidi(exportMidi(project({ tracks: [first, second] }), { tuningMode: 'mts' }))
  assert.ok(score.tracks.slice(1).every(track => track.notes.every(n => n.bendSemitones === 0 && n.tunedPitch !== undefined)))
  assert.notEqual(score.tracks[1].notes[0].channel, score.tracks[1].notes[1].channel)
  const restored = midiImportTracks(score)
  const ordered = track => [...track.notes].sort((a, b) => a.beat - b.beat || a.frequency - b.frequency)
  for (const [index, original] of [first, second].entries()) {
    assert.equal(restored[index].name, original.name)
    ordered(restored[index]).forEach((actual, i) => {
      const expected = ordered(original)[i]
      assertFrequency(actual.frequency, expected.frequency, .004)
      assert.equal(actual.duration, expected.duration)
      assert.equal(actual.beat, expected.beat)
    })
  }
})

test('MusicXML transpose follows the part, staff and score position across measures', () => {
  const c4 = staff => '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><staff>' + staff + '</staff></note>'
  const xml = '<score-partwise><part-list><score-part id="P1"><part-name>B-flat trumpet</part-name></score-part></part-list><part id="P1">' +
    '<measure number="1"><attributes><divisions>1</divisions><transpose><chromatic>-2</chromatic></transpose></attributes>' + c4(1) +
    '<attributes><transpose number="2"><chromatic>1</chromatic><octave-change>-1</octave-change></transpose></attributes>' +
    '<backup><duration>1</duration></backup>' + c4(2) + c4(2) + '</measure>' +
    '<measure number="2">' + c4(1) + c4(2) + '</measure>' +
    '<measure number="3"><attributes><transpose><chromatic>0</chromatic></transpose></attributes>' + c4(2) +
    '</measure></part></score-partwise>'
  const { tracks } = parseMusicXml(xml)
  const expected = [58, 58, 49, 58, 49, 60]
  assert.equal(tracks[0].notes.length, expected.length)
  tracks[0].notes.forEach((item, index) => assertFrequency(item.frequency, hz(expected[index])))
})

test('MusicXML ignores a stale drumId on a melodic track and keeps SF2 percussion unpitched', () => {
  const melody = makeTrack(0, 'Melody'), drums = makeTrack(1, 'SF2 drum kit')
  melody.notes = [{ ...note(melody, 'old-drum', 69.25), drumId: 'kick' }]
  drums.instrument = { kind: 'sf2', bank: 128, name: 'Percussion', programIndex: 0 }
  drums.notes = [{ ...note(drums, 'drum', 42), drumId: 'hat-closed' }]
  const exported = exportMusicXml({ ...project(), tracks: [melody, drums] })
  assert.doesNotMatch(exported.match(/<score-part id="P1">[^]*?<\/score-part>/)[0], /P1D|<midi-channel>10|<midi-unpitched>/)
  assert.match(exported, /<pitch><step>A<\/step><alter>0\.250*<\/alter>/)
  assert.equal((exported.match(/<unpitched>/g) ?? []).length, 1)
  const { tracks } = parseMusicXml(exported)
  assert.equal(tracks[0].type, 'instrument')
  assertFrequency(tracks[0].notes[0].frequency, melody.notes[0].frequency)
  assert.equal(tracks[1].type, 'drum')
  assert.equal(tracks[1].notes[0].drumId, 'midi-42')
})

test('tiny Scala periods are rejected and a high-density custom period caps visible grid work', () => {
  assert.throws(() => parseScl('Dense cents\n1\n0.0001'), /Scala 周期/)
  assert.throws(() => parseScl('Dense ratio\n1\n10000001/10000000'), /Scala 周期/)
  assert.throws(() => normalizeTuningDefinition({ system: 'edo', edo: 19, periodCents: .0001 }), /调律/)
  const dense = project({ tuningSystem: 'edo', tuningEdo: 9999, periodCents: 2 })
  assert.equal(tuningPitches(dense).length, 9999)
  const grid = [...tuningGrid(dense, 8, 24000)]
  assert.ok(grid.length >= 1000 && grid.length <= 4096)
  assert.ok(grid.every(({ frequency }, i) => frequency >= 8 && frequency <= 24000 && (!i || frequency > grid[i - 1].frequency)))
})

test('TUN export reports keys filled by 12-TET and preserves the mapped frequencies on reimport', () => {
  const definition = { ...parseScl('19-EDO excerpt\n2\n63.1578947368421\n126.3157894736842'),
    ...parseKbm('3\n0\n127\n60\n69\n442\n3\n0\nx\n1') }
  const source = tuneProject(definition)
  const output = exportTun(source)
  const unmapped = Array.from({ length: 128 }, (_, key) => key).filter(key => keyboardFrequency(key, source) === undefined)
  assert.ok(unmapped.includes(61))
  const diagnostic = output.match(/^; Unmapped MIDI keys filled with 12-TET \(A4=440 Hz\): (.+)$/m)
  assert.deepEqual(diagnostic?.[1].split(', ').map(Number), unmapped)
  const restored = tuneProject(parseTun(output))
  for (let key = 0; key < 128; key++) assertFrequency(keyboardFrequency(key, restored), keyboardFrequency(key, source) ?? hz(key))
})

test('free meters keep exact bar and click spacing and export through SMF and MusicXML', () => {
  const examples = [
    ['4/4', 4, '4/4'], ['7/8', 3.5, '7/8'], ['11/16', 2.75, '11/16'],
    ['4/3', 16 / 3, '4/4'], ['5/6', 10 / 3, '5/8'], ['7/12', 7 / 3, '7/16'],
    ['5/11', 20 / 11, '5/8'], ['5/23', 20 / 23, '5/16'], ['1/127', 4 / 127, '1/128'], ['255/128', 255 / 32, '255/128']
  ]
  for (const [signature, length, midiSignature] of examples) {
    const track = makeTrack(0)
    track.notes = [note(track, 1, 69, length - length / 4, length / 2), note(track, 2, 72, length, length / 4)]
    const score = project({ signature, bpm: 132, tracks: [track] })
    const { numerator, denominator, beatLength, barLength } = meter(score.signature)
    assert.equal(sanitizeSignature(signature.replace('/', ' / ')), signature)
    assert.equal(barLength, length)
    assert.equal(projectBarsForContent({ ...score, bars: 4, tracks: [{ ...track, notes: [note(track, 3, 69, 5 * length, 0)] }] }), 5)
    const pulses = [...meterPulses(signature, 0, 3 * length)]
    assert.equal(pulses.length, numerator * 3)
    const downbeats = pulses.filter(pulse => pulse.downbeat)
    assert.equal(downbeats.length, 3)
    downbeats.forEach((pulse, index) => assert.ok(Math.abs(pulse.beat - index * length) < 1e-12))
    assert.ok(Math.abs(pulses[1].beat - beatLength) < 1e-12)
    assert.deepEqual([...meterPulses(signature, length, length + beatLength * .5)], [downbeats[1]])

    const smf = parseMidi(exportMidi(score))
    assert.equal(smf.signature, midiSignature)
    const [first, second] = smf.tracks[1].notes
    assert.equal(first.tick, Math.round((length - length / 4) * smf.division))
    assert.equal(second.tick, Math.round(length * smf.division))

    const xml = exportMusicXml(score)
    assert.match(xml, new RegExp(`<time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time>`))
    const divisions = Number(xml.match(/<divisions>(\d+)<\/divisions>/)[1])
    assert.equal(divisions * 4 % denominator, 0, signature)
    const restored = parseMusicXml(xml)
    assert.equal(restored.signature, signature)
    assert.equal(restored.bars, 2)
    assert.equal(restored.tracks[0].notes.length, 2, 'cross-bar ties must be reassembled')
    for (const [index, imported] of restored.tracks[0].notes.entries()) {
      assert.ok(Math.abs(imported.beat - track.notes[index].beat) < 1e-9, signature)
      assert.ok(Math.abs(imported.duration - track.notes[index].duration) < 1e-9, signature)
    }
  }
  for (const invalid of ['0/4', '256/4', '5/129', '3.5/4', '4/2.5', '4/0', 'four/eight']) {
    assert.equal(sanitizeSignature(invalid), '4/4')
  }
})

test('Just Intonation presets preserve the Duodene, Ptolemy and Aeolian degrees', () => {
  const ratios = tuning => tuningPitches(tuning).map(pitch => pitch.source)
  const duodene = project({ tuningSystem: 'preset', jiPreset: 'duodene' })
  assert.deepEqual(ratios(duodene), ['1/1', '16/15', '9/8', '6/5', '5/4', '4/3', '45/32', '3/2', '8/5', '5/3', '9/5', '15/8'])
  assert.deepEqual(PITCH_MODES.aeolian, [0, 2, 3, 5, 7, 8, 10])
  assert.deepEqual(ratios({ ...duodene, pitchMode: 'aeolian' }), ['1/1', '9/8', '6/5', '4/3', '3/2', '8/5', '9/5'])
  assert.deepEqual(ratios({ ...duodene, jiPreset: 'ptolemy' }), ['1/1', '9/8', '5/4', '4/3', '3/2', '5/3', '15/8'])
  assert.equal(ratios({ ...duodene, jiPreset: 'pythagorean' }).length, 12)
  assert.ok(['7/6', '7/5', '7/4'].every(ratio => ratios({ ...duodene, jiPreset: 'septimal-ji' }).includes(ratio)))
  assert.equal(LEGACY_C4, hz(60))
  const saved = project({ pitchRatios: ratios(duodene).map(ratio => ratio.split('/').map(Number)) })
  assert.deepEqual(ratios(saved), ratios(duodene))
})

test('well temperament fifths use the historical cycles and reproduce XenWiki scale positions', () => {
  const cents = (n, d) => 1200 * Math.log2(n / d)
  const examples = [
    ['werckmeister-iii', [0, 1, 2, 5], cents(531441, 524288) / 4, 390.22499567],
    ['kirnberger-iii', [0, 1, 2, 3], cents(81, 80) / 4, cents(5, 4)],
    ['vallotti', [11, 0, 1, 2, 3, 4], cents(531441, 524288) / 6, 392.17999654],
    ['young-ii', [0, 1, 2, 3, 4, 5], cents(531441, 524288) / 6, 392.17999654]
  ]
  for (const [wellPreset, narrow, deduction, third] of examples) {
    const pitches = wellTemperamentCents(wellPreset)
    assert.equal(pitches[0], 0)
    assert.ok(Math.abs(pitches[4] - third) < 1e-8, wellPreset)
    const tuning = project({ tuningSystem: 'well', wellPreset })
    assert.deepEqual(tuning.tuningIntervals, [])
    assert.equal(tuningPitches(tuning).length, 12)
    for (let fifth = 0; fifth < 12; fifth++) {
      const measured = (1200 + pitches[((fifth + 1) * 7) % 12] - pitches[(fifth * 7) % 12]) % 1200
      const shift = narrow.includes(fifth) ? deduction : (wellPreset === 'kirnberger-iii' && fifth === 6 ? cents(32805, 32768) : 0)
      assert.ok(Math.abs(measured - (cents(3, 2) - shift)) < 1e-9, `${wellPreset} fifth ${fifth}`)
    }
    assert.equal(deserializeProject(serializeProject(tuning)).wellPreset, wellPreset)
  }
  assert.ok(Math.abs(wellTemperamentCents('vallotti')[6] - 592.17999654) < 1e-8)
  assert.ok(Math.abs(wellTemperamentCents('young-ii')[6] - 588.26999481) < 1e-8)
})

test('Meantone, Marvel and well temperament retain spellings for grid notes and derived ratios', () => {
  const regular = project({ tuningSystem: 'regular', regularTemperament: defaultRegularTemperament() })
  const chromatic = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
  assert.deepEqual(tuningPitches(regular).map(p => p.name), chromatic)
  assert.deepEqual(tuningScaleIntervals(regular).map(p => p.fifths).sort((a, b) => a - b), [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6])
  const well = project({ tuningSystem: 'well' })
  assert.deepEqual(tuningScaleIntervals(well).map(p => p.spelling), chromatic.slice(1))
  assert.equal(tuningPitches({ ...well, pitchTonic: 9 })[1].name, 'B♭')
  for (const steps of [19, 31]) {
    const tuning = { ...regular, regularTemperament: { ...defaultRegularTemperament(), steps } }
    const pitches = tuningPitches(tuning)
    assert.ok(pitches.every(p => p.name === p.spelling))
    for (const [sharp, flat] of [['D♯', 'E♭'], ['G♯', 'A♭'], ['C♯', 'D♭']]) {
      assert.ok(pitches.find(p => p.name === sharp).value < pitches.find(p => p.name === flat).value)
    }
    const root = { id: 'sharp', frequency: LEGACY_C4 * pitches.find(p => p.name === 'D♯').value }
    const child = { id: 'fifth', parentId: root.id, frequency: root.frequency * 1.5, ratio: { numerator: 3, denominator: 2, direction: 'up' } }
    assert.equal(tuningNoteName(child, new Map([[root.id, root]]), tuning), 'A♯4')
  }
  const marvel = tuningScaleIntervals({ ...regular, regularTemperament: defaultRegularTemperament('marvel') })
  const fifthAndThird = 1200 * Math.log2(15 / 8)
  const leading = marvel.find(interval => Math.abs(interval.cents - fifthAndThird) < 1e-8)
  assert.equal(leading.fifths, 5)
  assert.equal(leading.spelling, 'B')
})

test('rank-2 Meantone and rank-3 Marvel map ratios by prime without changing stored note pitches', () => {
  const tempered = (preset, numerator, denominator) =>
    temperedRatioCents({ numerator, denominator, direction: 'up' }, regularPrimeCents(defaultRegularTemperament(preset)))
  const pure = (n, d) => 1200 * Math.log2(n / d)
  for (const preset of ['quarter-comma', 'third-comma', 'two-sevenths-comma', 'septimal-meantone']) {
    assert.ok(Math.abs(tempered(preset, 81, 80)) < 1e-9)
  }
  for (const preset of ['quarter-comma', 'third-comma', 'two-sevenths-comma']) {
    assert.ok(Math.abs(tempered(preset, 7, 1) - pure(7, 1)) < 1e-9)
  }
  assert.ok(Math.abs(tempered('quarter-comma', 3, 2) - 696.5784284662) < 1e-9)
  assert.ok(Math.abs(tempered('quarter-comma', 5, 4) - pure(5, 4)) < 1e-9)
  assert.ok(Math.abs(tempered('third-comma', 6, 5) - pure(6, 5)) < 1e-9)
  assert.ok(Math.abs(tempered('two-sevenths-comma', 25, 24) - pure(25, 24)) < 1e-9)
  assert.ok(Math.abs(tempered('septimal-meantone', 225, 224)) < 1e-9)
  assert.ok(Math.abs(tempered('marvel', 225, 224)) < 1e-9)
  assert.ok(Math.abs(tempered('marvel', 81, 80) - pure(81, 80)) < 1e-9)
  const marvel = { ...defaultRegularTemperament('marvel'), fifthCents: 700.6, thirdCents: 383.5, steps: 19 }
  const primes = regularPrimeCents(marvel)
  assert.ok(Math.abs(temperedRatioCents({ numerator: 225, denominator: 224, direction: 'up' }, primes)) < 1e-9)
  const track = makeTrack(0), root = note(track, 'root', 69)
  const ratios = [{ numerator: 3, denominator: 2, direction: 'up' }, { numerator: 5, denominator: 4, direction: 'down' }]
  const fifth = { ...root, id: 'fifth', parentId: root.id, ratio: ratios[0], frequency: 660 }
  const child = { ...root, id: 'child', parentId: fifth.id, ratio: ratios[1], frequency: 528 }
  track.notes = [child, fifth, root]
  const tuning = project({ tuningSystem: 'regular', pitchTonic: 9, regularTemperament: marvel, tracks: [track], harmonizeRatiosToEdo: true })
  const frequencyOf = createEffectiveNoteFrequency(track, tuning)
  assertFrequency(frequencyOf(fifth), root.frequency * 2 ** (700.6 / 1200))
  assertFrequency(frequencyOf(child), root.frequency * 2 ** ((700.6 - 383.5) / 1200))
  const restored = deserializeProject(serializeProject(tuning))
  assert.deepEqual(restored.regularTemperament, marvel)
  assert.deepEqual(restored.tracks[0].notes.map(current => current.ratio), [ratios[1], ratios[0], undefined])
  assert.equal(restored.harmonizeRatiosToEdo, true)
  assert.equal(createEffectiveNoteFrequency(track, { ...tuning, harmonizeRatiosToEdo: false })(child), 528)
  assert.ok(tuningPitches(tuning).length > 19)
  const meantone = { ...tuning, regularTemperament: defaultRegularTemperament('quarter-comma') }
  assertFrequency(createEffectiveNoteFrequency(track, meantone)(child), root.frequency * 2 ** ((696.5784284662 - pure(5, 4)) / 1200))
  for (const steps of [7, 12, 19, 31, 24]) {
    const chain = { ...tuning, regularTemperament: { ...defaultRegularTemperament('quarter-comma'), steps } }
    assert.equal(tuningPitches(chain).length, steps)
    const grid = [...tuningGrid(chain, LEGACY_C4, LEGACY_C4 * 1.999)]
    assert.equal(grid.length, steps)
  }
})

test('Well Temperament follows chromatic keys through fifths, commas and octave boundaries', () => {
  const hzFromCents = cents => LEGACY_C4 * 2 ** (cents / 1200)
  const track = makeTrack(0)
  const root = { ...note(track, 'c', 72), frequency: hzFromCents(1195), parentId: 'missing', ratio: { numerator: 3, denominator: 2, direction: 'up' } }
  const sharp = note(track, 'f-sharp', 66)
  const child = (parent, id, numerator, denominator, direction = 'up') => ({
    ...note(track, id, 60), parentId: parent.id, ratio: { numerator, denominator, direction },
    frequency: parent.frequency * (direction === 'up' ? numerator / denominator : denominator / numerator)
  })
  const cThird = child(root, 'c-third', 5, 4)
  const sharpThird = child(sharp, 'f-sharp-third', 5, 4)
  const below = child(sharp, 'below', 3, 2, 'down')
  const fifths = []
  const commas = []
  for (let index = 0; index < 4; index++) {
    fifths.push(child(fifths.at(-1) ?? root, 'fifth-' + index, 3, 2))
    commas.push(child(commas.at(-1) ?? root, 'comma-' + index, 81, 80))
  }
  track.notes = [...commas, ...fifths, sharpThird, cThird, below, sharp, root]
  const original = JSON.stringify(track.notes)
  for (const [wellPreset, cColor] of [['werckmeister-iii', 390.22499567], ['vallotti', 392.17999654]]) {
    const tuning = project({ tuningSystem: 'well', wellPreset, harmonizeRatiosToEdo: true })
    const effective = createEffectiveNoteFrequency(track, tuning)
    const cents = wellTemperamentCents(wellPreset)
    assert.equal(tuningHarmonizationActive(tuning), true)
    assert.equal(edoHarmonizationActive(tuning), false)
    assertFrequency(effective(root), hzFromCents(1200))
    assertFrequency(effective(cThird), hzFromCents(1200 + cColor))
    assertFrequency(effective(sharpThird), effective(sharp) * 2 ** (407.82000346 / 1200))
    assertFrequency(effective(below), hzFromCents(cents[11] - 1200))
    const steps = [7, 14, 21, 28]
    fifths.forEach((fifth, index) => {
      const key = steps[index]
      assertFrequency(effective(fifth), hzFromCents(1200 * (1 + Math.floor(key / 12)) + cents[key % 12]))
    })
    for (const comma of commas) assert.equal(effective(comma), effective(root))
    assert.equal(tuningNoteName(commas.at(-1), new Map(track.notes.map(item => [item.id, item])), tuning, effective(root)), 'C5')
    const disabled = createEffectiveNoteFrequency(track, { ...tuning, harmonizeRatiosToEdo: false })
    for (const item of track.notes) assert.equal(disabled(item), item.frequency)
    assert.equal(JSON.stringify(track.notes), original)
  }
})

test('Meantone, Septimal meantone and Marvel harmonize independent roots and apply prime mappings only when enabled', () => {
  const track = makeTrack(0)
  const ratio = { numerator: 7, denominator: 4, direction: 'up' }
  for (const preset of ['quarter-comma', 'septimal-meantone', 'marvel']) {
    const temperament = preset === 'marvel'
      ? { ...defaultRegularTemperament(preset), fifthCents: 700.6, thirdCents: 383.5 }
      : defaultRegularTemperament(preset)
    const alignedRoot = LEGACY_C4 * 2 ** (temperament.fifthCents / 1200)
    const root = { ...note(track, 'root', 67), frequency: alignedRoot * 2 ** (.01 / 1200) }
    const derived = { ...note(track, 'derived', 77), frequency: root.frequency * 7 / 4, parentId: root.id, ratio }
    const explicit = { ...derived, id: 'override', frequency: 700, edoPitchOverride: true }
    track.notes = [derived, explicit, root]
    const tuning = project({ tuningSystem: 'regular', regularTemperament: temperament, tracks: [track] })
    const disabled = createEffectiveNoteFrequency(track, tuning)
    assert.equal(tuning.harmonizeRatiosToEdo, false)
    assert.deepEqual(track.notes.map(disabled), track.notes.map(item => item.frequency))
    const enabled = createEffectiveNoteFrequency(track, { ...tuning, harmonizeRatiosToEdo: true })
    const interval = preset === 'quarter-comma' ? 1200 * Math.log2(7 / 4)
      : preset === 'marvel' ? 2 * (temperament.fifthCents + temperament.thirdCents) - 1200
      : 10 * temperament.fifthCents - 6000
    assertFrequency(enabled(root), alignedRoot)
    assertFrequency(enabled(derived), alignedRoot * 2 ** (interval / 1200))
    assert.equal(enabled(explicit), 700)
    assert.equal(derived.frequency, root.frequency * 7 / 4)
    assert.deepEqual(derived.ratio, ratio)
  }
})

test('Just Intonation and Free Cents project each stored pitch onto the current scale without changing the note', () => {
  const track = makeTrack(0)
  const root = note(track, 'root', 62)
  const child = { ...note(track, 'child', 64), parentId: root.id, ratio: { numerator: 9, denominator: 8, direction: 'up' } }
  track.notes = [root, child]
  const original = JSON.stringify(track.notes)
  for (const [jiPreset, third] of [['duodene', 5 / 4], ['pythagorean', 81 / 64]]) {
    const tuning = project({ tuningSystem: 'preset', jiPreset, harmonizeRatiosToEdo: true })
    const enabled = createEffectiveNoteFrequency(track, tuning)
    assertFrequency(enabled(root), LEGACY_C4 * 9 / 8)
    assertFrequency(enabled(child), LEGACY_C4 * third)
    const disabled = createEffectiveNoteFrequency(track, { ...tuning, harmonizeRatiosToEdo: false })
    assert.deepEqual(track.notes.map(disabled), track.notes.map(item => item.frequency))
  }

  const cents = 380
  for (const [system, interval, expected] of [['ratio', { numerator: 5, denominator: 4 }, 5 / 4], ['cents', { cents }, 2 ** (cents / 1200)]]) {
    const definition = normalizeTuningDefinition({
      system, intervals: [interval, { cents: 245 }], referenceHz: LEGACY_C4 / 3, periodRatio: [3, 1], harmonizeRatiosToEdo: true
    })
    assert.equal(normalizeTuningDefinition(JSON.parse(JSON.stringify(definition))).harmonizeRatiosToEdo, true)
    const tuning = { ...tuneProject(definition), harmonizeRatiosToEdo: true }
    const enabled = createEffectiveNoteFrequency(track, tuning)
    assertFrequency(enabled(root), LEGACY_C4 * 2 ** (245 / 1200))
    assertFrequency(enabled(child), LEGACY_C4 * expected)
    const disabled = createEffectiveNoteFrequency(track, { ...tuning, harmonizeRatiosToEdo: false })
    assert.deepEqual(track.notes.map(disabled), track.notes.map(item => item.frequency))
  }
  assert.equal(JSON.stringify(track.notes), original)
})

test('Free Cents preserves mixed intervals and A4 reference through Scala and TUN round trips', () => {
  const tuning = project({
    tuningSystem: 'cents', referenceHz: 442, keyboardMapping: mapping(),
    tuningIntervals: [{ cents: 100 }, { cents: 386.31 }, { cents: 701.955 }, { numerator: 7, denominator: 4 }]
  })
  assertFrequency(keyboardFrequency(69, tuning), 442)
  const scl = parseScl(exportScl(tuning, 'Free Cents'))
  const kbm = parseKbm(exportKbm(tuning))
  assert.equal(scl.system, 'cents')
  assert.deepEqual(scl.intervals.map(({ cents, numerator, denominator }) => [cents, numerator, denominator]), [
    [100, undefined, undefined], [386.31, undefined, undefined], [701.955, undefined, undefined], [undefined, 7, 4]
  ])
  assert.equal(kbm.keyboardMapping.referenceKey, 69)
  assert.equal(kbm.referenceHz, 442)
  for (const restored of [tuneProject({ ...scl, ...kbm }), tuneProject(parseTun(exportTun(tuning))), deserializeProject(serializeProject(tuning))]) {
    for (let key = 0; key < 128; key++) assertFrequency(keyboardFrequency(key, restored), keyboardFrequency(key, tuning))
  }
})
