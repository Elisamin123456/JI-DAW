const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)
const { buildChordHarmonicGraph, CHORD_PRESETS, chordRatios, createChordNotes, inferAdjacentIntervalRatio } = require('../src/chords.ts')
const { tuningPitches, tuningFrequencyName, tuningNoteName, generateTwelveToneRatios, customPitchName,
  fjsIntervalFifths, fjsIntervalQuality, intervalQualityMarker, isOtonalInterval,
  pitchNameForOffset, PITCH_MODES, rationalSpelling, spelledNotePitch, spellingForFifths } = require('../src/tuning.ts')
const { drumVoice } = require('../src/drums.ts')
const { exportMidi } = require('../src/midi-export.ts')
const { sf2PercussionMaps } = require('../src/sf2-percussion.ts')
const { primeLimit, resolveVerticalConnectionOffsets } = require('../src/ratio.ts')
const { barInfoAtBeat, beatToSeconds, bpmAtBeat, projectBarLines, projectMeterPulses, projectTotalBeats, secondsToBeat, swungBeat, swungNoteRange } = require('../src/timing.ts')
const { applyControlBrush, applyControlRamp, controlLaneSpec } = require('../src/control-lanes.ts')
const { sanitizeProject } = require('../src/project-codec.ts')
const { defaultSf2Instrument, bundledSoundfontId } = require('../src/soundfonts.ts')
const tuning = { pitchTonic: 0, pitchMode: 'chromatic', pitchRatios: generateTwelveToneRatios('chromatic'), tuningSystem: 'ratio', tuningEdo: 31, tuningIntervals: [{ numerator: 11, denominator: 9 }, { numerator: 5, denominator: 4, name: '自定三度' }] }
const tonic = 261.625565

test('PC-98 default project retains its six presets and portable bundled source', () => {
  const project = JSON.parse(fs.readFileSync('东方旧作音色预制.jidaw', 'utf8'))
  assert.deepEqual(project.tracks.map(track => track.name), ['鼓组', 'FM钢琴', 'A.钢琴', 'Bass', '吉他', '方波'])
  assert.deepEqual(project.tracks.map(track => track.instrument.programIndex), [143, 5, 0, 36, 27, 80])
  assert.ok(project.tracks.every(track => track.instrument.bundledId === 'pc98' && !track.instrument.path))
  assert.equal(defaultSf2Instrument().programName, 'Acoustic Piano')
  assert.equal(defaultSf2Instrument(true).bank, 128)
  assert.equal(bundledSoundfontId({ name: 'PC-98 Soundfont.sf2' }), 'pc98')
  assert.equal(bundledSoundfontId({ name: 'PC-98 Soundfont.sf2', path: 'custom/PC-98 Soundfont.sf2' }), undefined)
})

test('custom pitch names preserve exact ratios, EDO steps, labels and octaves', () => {
  const pitches = tuningPitches(tuning)
  assert.equal(pitches[1].name, 'E♭')
  assert.equal(pitches[2].name, '自定三度')
  assert.equal(tuningFrequencyName(tonic * 5 / 4, tuning), '自定三度4')
  assert.equal(tuningFrequencyName(tonic * 5 / 8, tuning), '自定三度3')
  assert.equal(customPitchName(2, { steps: 9 }, 'edo', 31), 'F')
  const edo = { ...tuning, tuningSystem: 'edo', tuningIntervals: [{ steps: 9 }] }
  assert.equal(tuningFrequencyName(tonic * 2 ** (9 / 31), edo), 'E♭4')
  assert.equal(tuningFrequencyName(tonic * 2 ** (1 / 31), edo), 'C4')
  assert.equal(tuningFrequencyName(tonic * 2 ** (-1 / 31), edo), 'C4')
  assert.equal(tuningFrequencyName(440, tuning), 'A4')
})

test('preset spelling follows the tuning degree rather than nearest semitone, with correct B-sharp octave', () => {
  const preset = { ...tuning, tuningSystem: 'preset', pitchTonic: 1, pitchMode: 'ionian', pitchRatios: generateTwelveToneRatios('ionian') }
  assert.equal(tuningFrequencyName(tonic * 2 ** (1 / 12) * 15 / 8, preset), 'B♯4⁵')
  assert.equal(tuningPitches(preset).at(-1).name, 'B♯')
})

test('derived pitches show the reduced tonic-relative prime limit on and off grid', () => {
  const preset = { ...tuning, tuningSystem: 'preset', pitchMode: 'ionian', pitchNames: [] }
  const root = { id: 'c', frequency: tonic }
  const child = (id, parent, n, d, direction = 'up') => ({ id, parentId: parent.id, frequency: parent.frequency * (direction === 'up' ? n / d : d / n), ratio: { numerator: n, denominator: d, direction } })
  const gridD = child('d3', root, 9, 8), d5 = child('d5', root, 10, 9), highD = child('high-d', d5, 2, 1)
  const g = child('g', root, 3, 2), chainedD = child('chain-d', g, 27, 20, 'down')
  const e = child('e', root, 5, 4), pythE = child('pyth-e', e, 81, 80)
  const notes = new Map([root, gridD, d5, highD, g, chainedD, e, pythE].map(note => [note.id, note]))
  assert.equal(tuningNoteName(gridD, notes, preset), 'D4')
  assert.equal(tuningNoteName(d5, notes, preset), 'D4⁵')
  assert.equal(tuningNoteName(highD, notes, preset), 'D5⁵')
  assert.equal(tuningNoteName(chainedD, notes, preset), 'D4⁵')
  assert.equal(tuningNoteName(e, notes, preset), 'E4⁵')
  assert.equal(tuningNoteName(pythE, notes, preset), 'E4')
  const custom = { ...tuning, tuningIntervals: [{ numerator: 10, denominator: 9, name: 'D' }] }
  assert.equal(tuningNoteName(d5, notes, custom), 'D4')
  const renamed = { ...preset, pitchNames: ['', '', 'Re'] }
  assert.equal(tuningNoteName(gridD, notes, renamed), 'Re4')
  const transposed = { ...preset, pitchTonic: 2 }
  const transposedRoot = { ...root, frequency: tonic * 2 ** (2 / 12) }, transposedChild = child('off-e', transposedRoot, 10, 9)
  assert.equal(tuningNoteName(transposedChild, new Map([[root.id, transposedRoot]]), transposed), 'E4⁵')
})

test('A 19edo uses compact names and preserves the original seventh spelling after harmonization', () => {
  const edo = { ...tuning, pitchTonic: 9, tuningSystem: 'edo', tuningEdo: 19, tuningIntervals: Array.from({ length: 18 }, (_, index) => ({ steps: index + 1 })) }
  const root = { id: 'a', frequency: 440 }
  const seventh = { id: 'g', parentId: root.id, frequency: 770, ratio: { numerator: 7, denominator: 4, direction: 'up' } }
  const projected = 440 * 2 ** (15 / 19)
  const notes = new Map([[root.id, root], [seventh.id, seventh]])
  assert.equal(tuningFrequencyName(440, edo), 'A4')
  assert.equal(tuningFrequencyName(261.625565, edo), 'C4')
  assert.equal(tuningNoteName(seventh, notes, edo, projected), 'G5⁷')
})

test('exact FJS fifths distinguish chromatic alterations and preserve double accidentals', () => {
  for (const [n, d, fromC, fromA] of [
    [16, 15, 'D♭', 'B♭'], [25, 24, 'C♯', 'A♯'], [2187, 2048, 'C♯', 'A♯'],
    [45, 32, 'F♯', 'D♯'], [64, 45, 'G♭', 'E♭'], [7, 5, 'G♭', 'E♭'],
    [7, 4, 'B♭', 'G'], [11, 9, 'E♭', 'C'], [13, 8, 'A♭', 'F'],
    [17, 16, 'D♭', 'B♭'], [19, 16, 'E♭', 'C'], [23, 16, 'F♯', 'D♯'],
    [29, 16, 'B♭', 'G'], [31, 16, 'B', 'G♯'], [59, 32, 'B', 'G♯']
  ]) {
    assert.equal(rationalSpelling(0, n, d), fromC)
    assert.equal(rationalSpelling(9, n, d), fromA)
    assert.equal(customPitchName(0, { numerator: n, denominator: d }, 'ratio'), fromC)
  }
  assert.equal(rationalSpelling(4, 2187, 2048), 'E♯')
  assert.equal(rationalSpelling(4, 256, 243), 'F')
  assert.equal(rationalSpelling(5, 3, 2, 'down'), 'B♭')
  assert.deepEqual([6, -2, 12, -7, 13, -9, 20, -16].map(spellingForFifths),
    ['F♯', 'B♭', 'B♯', 'C♭', 'F♯♯', 'B♭♭', 'F♯♯♯', 'B♭♭♭'])
})

test('modal offsets advance by letter while JI presets always spell the actual ratios', () => {
  for (const [pitchTonic, expected] of [[9, 'B♭'], [4, 'F'], [11, 'C'], [6, 'G'], [1, 'D'], [0, 'D♭']]) {
    assert.equal(pitchNameForOffset(pitchTonic, 1), expected)
    assert.equal(customPitchName(pitchTonic, { cents: 100 }, 'cents'), expected)
    for (const jiPreset of ['duodene', 'septimal-ji']) {
      const pitches = tuningPitches({ ...tuning, pitchTonic, tuningSystem: 'preset', jiPreset })
      assert.equal(pitches.find(p => p.source === '16/15').name, expected)
    }
  }
  const preset = { ...tuning, tuningSystem: 'preset', pitchTonic: 1, pitchMode: 'ionian' }
  assert.deepEqual(tuningPitches(preset).map(p => p.name), ['C♯', 'D♯', 'E♯', 'F♯', 'G♯', 'A♯', 'B♯'])
  for (const [mode, offsets] of Object.entries(PITCH_MODES)) {
    if (offsets.length !== 7) continue
    assert.equal(offsets.map(offset => pitchNameForOffset(1, offset, mode)[0]).join(''), 'CDEFGAB')
    const pythagorean = tuningPitches({ ...preset, pitchMode: mode, jiPreset: 'pythagorean' })
    assert.equal(pythagorean.map(p => p.name[0]).join(''),
      mode === 'locrian' ? 'CCEFFAB' : mode === 'phrygian' ? 'CCEFGAB' : 'CDEFGAB')
  }
  assert.equal(tuningPitches({ ...preset, pitchTonic: 9, pitchMode: 'chromatic' })[1].name, 'A♯')
})

function derive(parent, numerator, denominator, direction = 'up') {
  return {
    id: parent.id + ':child', parentId: parent.id, ratio: { numerator, denominator, direction },
    frequency: parent.frequency * (direction === 'down' ? denominator / numerator : numerator / denominator)
  }
}

test('derived notes use the target scientific octave and the reduced prime limit', () => {
  const a = { ...tuning, pitchTonic: 9, tuningSystem: 'preset', jiPreset: 'duodene' }
  const c = { ...a, pitchTonic: 0 }
  for (const [scale, frequency, n, d, direction, expected] of [
    [a, 352, 3, 2, 'down', 'B♭3⁵'], [{ ...a, jiPreset: 'septimal-ji' }, 352, 3, 2, 'down', 'B♭3⁵'],
    [a, 352, 3, 2, 'up', 'C5⁵'], [a, 440, 5, 4, 'up', 'C♯5⁵'], [a, 440, 7, 4, 'up', 'G5⁷'],
    [a, 440, 16, 15, 'up', 'B♭4⁵'], [a, 440, 25, 24, 'up', 'A♯4⁵'],
    [{ ...c, jiPreset: 'pythagorean' }, tonic * 81 / 64, 9, 8, 'down', 'D4'],
    [c, tonic * 3 / 2, 3, 2, 'down', 'C4'],
    [c, tonic, 13, 8, 'up', 'A♭4¹³'], [c, tonic * 2, 13, 8, 'up', 'A♭5¹³'], [a, 440, 13, 8, 'up', 'F5¹³'],
    [c, tonic, 17, 16, 'up', 'D♭4¹⁷'], [a, 440, 17, 16, 'up', 'B♭4¹⁷'],
    [c, tonic, 19, 16, 'up', 'E♭4¹⁹'], [a, 440, 19, 16, 'up', 'C5¹⁹'],
    [c, tonic * 4 / 3, 7, 5, 'up', 'C♭5⁷'], [tuning, tonic, 5, 4, 'up', '自定三度4']
  ]) {
    const root = { id: 'root', frequency }
    assert.equal(tuningNoteName(derive(root, n, d, direction), new Map([[root.id, root]]), scale), expected)
  }
})

test('exact 25/24 keeps its spelling on a cents grid, including detached and cyclic notes', () => {
  const root = { id: 'c', frequency: tonic }
  const sharp = derive(root, 25, 24)
  const notes = new Map([[root.id, root]])
  const grid = { ...tuning, tuningSystem: 'cents', tuningIntervals: [{ cents: 1200 * Math.log2(25 / 24) }] }
  assert.equal(tuningFrequencyName(sharp.frequency, grid), 'C♯4⁵')
  assert.equal(tuningNoteName(sharp, notes, grid), 'C♯4⁵')
  assert.deepEqual(spelledNotePitch(sharp, notes, grid), { step: 'C', accidental: 1, octave: 4 })
  assert.equal(tuningNoteName(sharp, new Map(), grid), 'C♯4⁵')
  const cycle = new Map([[root.id, { ...root, parentId: sharp.id, ratio: sharp.ratio }], [sharp.id, sharp]])
  assert.equal(tuningNoteName(sharp, cycle, grid), 'C♯4⁵')
  const renamed = { ...grid, tuningIntervals: [{ ...grid.tuningIntervals[0], name: ' Re ' }] }
  assert.equal(tuningNoteName(sharp, notes, renamed), 'Re4')
  assert.deepEqual(spelledNotePitch(sharp, notes, renamed), { step: 'C', accidental: 1, octave: 4 })
})

test('long chains retain every accidental and the algebraic octave', () => {
  const scale = { ...tuning, tuningIntervals: [] }
  for (const direction of ['up', 'down']) {
    let parent = { id: 'c', frequency: tonic }
    const notes = new Map()
    for (let i = 1; i <= 36; i++) {
      notes.set(parent.id, parent)
      const next = derive(parent, 3, 2, direction)
      parent = next.frequency >= 2 * tonic || next.frequency < tonic ? derive(parent, 3, 4, direction) : next
      if (direction === 'up' && i === 19) assert.equal(tuningNoteName(parent, notes, scale), 'B♯♯3')
      if (direction === 'down' && i === 14) assert.equal(tuningNoteName(parent, notes, scale), 'C♭♭5')
    }
    assert.equal(tuningNoteName(parent, notes, scale), direction === 'up' ? 'G♯♯♯♯♯3' : 'F♭♭♭♭♭5')
  }
})

describe('FJS rank-2 spelling', () => {
  const c = { ...tuning, referenceHz: 256, tuningIntervals: [] }
  const root = { id: 'c', frequency: 256 }
  const byRoot = new Map([[root.id, root]])

  // Recover (a, g) independently from the same public spelling consumed by MusicXML.
  function vector(note, notes = byRoot, scale = c) {
    const { step, accidental, octave } = spelledNotePitch(note, notes, scale)
    const i = 'CDEFGAB'.indexOf(step)
    return [octave + [0, -3, -6, 2, -1, -4, -7][i] - 11 * accidental,
      [0, 2, 4, -1, 1, 3, 5][i] + 7 * accidental]
  }
  const delta = ([a, g], [b, h]) => [a - b, g - h]
  const phi = (n, d) => delta(vector(derive(root, n, d)), vector(root))

  test('master algorithm picks the first admissible fifth, including primes beyond the table', () => {
    const tolerance = Math.log2(65 / 63)
    for (const [p, a, g] of [
      [2, 1, 0], [3, 0, 1], [5, -4, 4], [7, 6, -2], [11, 5, -1], [13, 10, -4],
      [17, 12, -5], [19, 9, -3], [23, -5, 6], [29, 8, -2], [31, -3, 5],
      [37, 2, 2], [41, -1, 4], [157, 20, -8]
    ]) {
      assert.deepEqual(phi(p, 1), [a, g], String(p))
      assert.ok(Math.abs(Math.log2(p / (2 ** a * 3 ** g))) < tolerance)
      for (let k = -Math.abs(g); k <= Math.abs(g); k++) {
        if (k === g || (k === -g && g > 0)) continue
        const position = Math.log2(p / 3 ** k)
        assert.ok(Math.abs(position - Math.round(position)) >= tolerance)
      }
    }
  })

  test('formal commas vanish in both coordinates through 20 successive applications', () => {
    for (const [n, d] of [[81, 80], [64, 63], [33, 32], [1053, 1024], [4131, 4096], [513, 512]]) {
      assert.deepEqual(phi(n, d), [0, 0])
      const notes = new Map(byRoot)
      let current = root
      for (let i = 1; i <= 20; i++) {
        current = derive(current, n, d)
        notes.set(current.id, current)
        assert.deepEqual(spelledNotePitch(current, notes, c), { step: 'C', accidental: 0, octave: 4 })
        assert.equal(current.frequency, notes.get(current.parentId).frequency * (n / d))
      }
    }
  })

  test('independent rounded notes recover the same interval and prime cancellation as a connected chain', () => {
    const a = { ...c, pitchTonic: 9, referenceHz: 440 }
    const f = { id: 'f', frequency: 352 }, flat = { id: 'flat', frequency: 234.667 }
    const notes = new Map([[f.id, f], [flat.id, flat]])
    assert.equal(tuningNoteName(f, notes, a), 'F4⁵')
    assert.equal(tuningNoteName(flat, notes, a), 'B♭3⁵')
    assert.deepEqual(delta(vector(flat, notes, a), vector(f, notes, a)), phi(2, 3))
    assert.deepEqual(vector(flat, notes, a), vector(derive(f, 3, 2, 'down'), notes, a))
    assert.equal(tuningNoteName(derive(f, 5, 4), notes, a), 'A4')
    assert.equal(tuningNoteName(derive(flat, 15, 8), notes, a), 'A4')
  })

  test('all pairwise intervals agree across independent roots, separate chains and transpositions', () => {
    const ratios = [[1, 1], [5, 4], [7, 4], [17, 16], [19, 16], [3125, 2048], [2048, 3125]]
    const notes = new Map()
    const chord = ratios.map(([n, d], i) => {
      const base = { id: String(i), frequency: root.frequency * n / d }
      const note = i < 5 ? base : derive({ ...root, id: base.id }, n, d)
      if (note.parentId) notes.set(note.parentId, { ...root, id: base.id })
      notes.set(note.id, note)
      return note
    })
    const before = chord.map(note => vector(note, notes))
    for (const [n, d] of [[3, 2], [5, 4], [7, 4], [17, 16]]) {
      const after = chord.map(note => vector(derive(note, n, d), notes))
      for (const [i, [x, y]] of ratios.entries()) {
        assert.deepEqual(delta(after[i], before[i]), phi(n, d))
        for (const [j, [u, v]] of ratios.entries()) {
          const interval = phi(x * v, y * u)
          assert.deepEqual(delta(before[i], before[j]), interval)
          assert.deepEqual(delta(after[i], after[j]), interval)
        }
      }
    }
  })

  test('grid, detached and linked pitches use the reduced prime limit relative to the tonic', () => {
    const grid = { ...c, tuningSystem: 'preset', jiPreset: 'duodene' }
    for (const [n, d, expected] of [
      [1, 1, 'C4'], [2, 1, 'C5'], [81, 64, 'E4'], [5, 4, 'E4⁵'], [7, 4, 'B♭4⁷'],
      [16, 15, 'D♭4⁵'], [11, 8, 'F4¹¹'], [13, 8, 'A♭4¹³'], [17, 16, 'D♭4¹⁷'], [19, 16, 'E♭4¹⁹']
    ]) {
      const linked = derive(root, n, d)
      assert.equal(tuningNoteName(linked, byRoot, grid), expected)
      assert.equal(tuningNoteName({ id: 'free', frequency: linked.frequency }, byRoot, grid), expected)
      assert.equal(tuningFrequencyName(linked.frequency, c), expected)
    }
    const named = { ...grid, pitchNames: ['', '', '', '', '自定三度'] }
    assert.equal(tuningNoteName(derive(root, 5, 4), byRoot, named), '自定三度4')
  })

  test('smooth recovery respects the cents, size and prime bounds and leaves irrational roots alone', () => {
    const name = ratio => tuningFrequencyName(root.frequency * ratio, c)
    assert.equal(name(5 / 4 * 2 ** (.019 / 1200)), 'E4⁵')
    assert.equal(name(5 / 4 * 2 ** (.021 / 1200)), 'E4')
    assert.equal(name(37 / 32), 'E♭4')
    assert.equal(name(275 / 256), 'D♭4')
    assert.equal(name(256 / 225), 'E♭♭4⁵')
    for (const edo of [12, 19]) {
      const scale = { ...c, tuningSystem: 'edo', tuningEdo: edo }
      for (let i = 1; i < edo; i++) {
        const frequency = root.frequency * 2 ** (i / edo)
        assert.doesNotMatch(tuningFrequencyName(frequency, scale), /[⁰¹²³⁴⁵⁶⁷⁸⁹]/)
      }
    }
    const irrational = { id: 'free', frequency: root.frequency * 2 ** (4 / 12) }
    const third = derive(irrational, 5, 4)
    const notes = new Map([[irrational.id, irrational], [third.id, third]])
    assert.equal(tuningNoteName(irrational, notes, c), 'E4')
    assert.equal(tuningNoteName(third, notes, c), 'G♯4⁵')
    assert.equal(tuningNoteName(derive(third, 81, 80), notes, c), 'G♯4')
  })
})

test('all sourced chords have correct prime limit and exact atomic voices', () => {
  const root = { id: 'root', trackId: 'track', frequency: 220, beat: 3, duration: 2, velocity: .65 }
  for (const chord of CHORD_PRESETS) {
    assert.equal(Math.max(...chordRatios(chord).map(primeLimit)), chord.limit)
    const track = { id: 'track', type: 'instrument', notes: [root] }
    let serial = 0
    const voices = createChordNotes(root, track, chord, () => `new-${++serial}`)
    assert.equal(voices.length, chord.harmonics.length - 1)
    assert.equal(track.notes.length, 1)
    voices.forEach((note, index) => {
      assert.equal(note.frequency, 220 * chord.harmonics[index + 1] / chord.harmonics[0])
      assert.equal(note.parentId, root.id); assert.equal(note.beat, 3); assert.equal(note.duration, 2); assert.equal(note.velocity, .65)
    })
    track.notes.push(...voices)
    assert.equal(createChordNotes(root, track, chord, () => 'duplicate').length, 0)
    assert.throws(() => createChordNotes({ ...root, frequency: 23000 }, track, chord, () => 'bad'), /24000/)
  }
})

test('actual Touhou percussion zones expose names and keys outside the built-in ten', () => {
  const maps = sf2PercussionMaps(fs.readFileSync('sound/Touhou.sf2'))
  const kits = [...maps].filter(([key]) => key.startsWith('128:'))
  assert.ok(kits.length)
  const voices = kits[0][1]
  assert.ok(voices.length > 10)
  assert.ok(voices.every(voice => voice.name && drumVoice(voice.id).midi === voice.midi))
  assert.ok(voices.some(voice => voice.midi === 51))
  console.log(JSON.stringify({ kit: kits[0][0], keys: voices.length, ride: voices.find(voice => voice.midi === 51) }))
})

test('MIDI export preserves SF2 percussion keys on channel 10', () => {
  const project = { name: 'test', bpm: 120, signature: '4/4', tracks: [{ type: 'drum', instrument: {}, notes: [{ drumId: 'midi-81', beat: 0, duration: 1, velocity: .8, frequency: 440 }] }] }
  const bytes = exportMidi(project)
  assert.ok(bytes.some((value, index) => value === 0x99 && bytes[index + 1] === 81))
})

test('interval quality markers follow highest-prime numerator/denominator rules and map perfect to major', () => {
  // Unison 1/1 has no prime factors and is always omitted.
  assert.equal(fjsIntervalQuality({ numerator: 1, denominator: 1 }), 'perfect')
  assert.equal(intervalQualityMarker({ numerator: 1, denominator: 1 }), null)

  // Highest prime in numerator with perfect / major / minor quality -> omit marker.
  for (const [numerator, denominator] of [
    [2, 1], [3, 2], [9, 8], [81, 64], [5, 4], [5, 3], [10, 9], [15, 8],
    [7, 4], [7, 6], [11, 8], [11, 9], [13, 8], [17, 16], [19, 16], [10, 8]
  ]) {
    assert.equal(isOtonalInterval({ numerator, denominator }), true, `${numerator}/${denominator} should be otonal`)
    assert.equal(intervalQualityMarker({ numerator, denominator }), null, `${numerator}/${denominator} should omit marker`)
  }

  // Highest prime in numerator with augmented / diminished quality -> mark as augmented / diminished.
  for (const [numerator, denominator, expectedFifths, expectedQuality] of [
    [25, 24, 7, 'augmented'],
    [45, 32, 6, 'augmented'],
    [25, 16, 8, 'augmented'],
    [729, 512, 6, 'augmented'],
    [7, 5, -6, 'diminished'],
    [22, 15, -6, 'diminished']
  ]) {
    assert.equal(isOtonalInterval({ numerator, denominator }), true, `${numerator}/${denominator} should be otonal`)
    assert.equal(fjsIntervalFifths({ numerator, denominator }), expectedFifths, `${numerator}/${denominator} fifths`)
    assert.equal(fjsIntervalQuality({ numerator, denominator }), expectedQuality, `${numerator}/${denominator} quality`)
    assert.equal(intervalQualityMarker({ numerator, denominator }), expectedQuality, `${numerator}/${denominator} marker`)
    assert.equal(intervalQualityMarker({ numerator: denominator, denominator: numerator }), expectedQuality, `${denominator}/${numerator} inverted`)
  }

  // Highest prime in denominator with perfect quality -> marked as major.
  for (const [numerator, denominator] of [[4, 3], [16, 11], [14, 11], [27, 20], [32, 21], [81, 80], [64, 63]]) {
    assert.equal(isOtonalInterval({ numerator, denominator }), false, `${numerator}/${denominator} should have highest prime in denominator`)
    assert.equal(fjsIntervalQuality({ numerator, denominator }), 'perfect', `${numerator}/${denominator} should be perfect`)
    assert.equal(intervalQualityMarker({ numerator, denominator }), 'major', `${numerator}/${denominator} should mark perfect as major`)
    assert.equal(intervalQualityMarker({ numerator: denominator, denominator: numerator }), 'major', `${denominator}/${numerator} inverted`)
  }

  // Highest prime in denominator with major / minor / augmented / diminished qualities -> matching marker.
  for (const [numerator, denominator, expectedFifths, expectedQuality] of [
    [6, 5, -3, 'minor'],
    [8, 5, -4, 'minor'],
    [9, 5, -2, 'minor'],
    [16, 15, -5, 'minor'],
    [32, 27, -3, 'minor'],
    [16, 9, -2, 'minor'],
    [256, 243, -5, 'minor'],
    [9, 7, 4, 'major'],
    [8, 7, 2, 'major'],
    [12, 7, 3, 'major'],
    [12, 11, 2, 'major'],
    [27, 22, 4, 'major'],
    [16, 13, 4, 'major'],
    [32, 17, 5, 'major'],
    [32, 19, 3, 'major'],
    [10, 7, 6, 'augmented'],
    [15, 11, 6, 'augmented'],
    [18, 13, 6, 'augmented'],
    [20, 13, 8, 'augmented'],
    [64, 45, -6, 'diminished'],
    [36, 25, -6, 'diminished'],
    [32, 25, -8, 'diminished'],
    [48, 25, -7, 'diminished'],
    [128, 125, -12, 'diminished'],
    [1024, 729, -6, 'diminished']
  ]) {
    assert.equal(isOtonalInterval({ numerator, denominator }), false, `${numerator}/${denominator} should be non-otonal`)
    assert.equal(fjsIntervalFifths({ numerator, denominator }), expectedFifths, `${numerator}/${denominator} fifths`)
    assert.equal(fjsIntervalQuality({ numerator, denominator }), expectedQuality, `${numerator}/${denominator} quality`)
    assert.equal(intervalQualityMarker({ numerator, denominator }), expectedQuality, `${numerator}/${denominator} marker`)
    // Direction-independent / inverted ratio representation produces the same interval marker.
    assert.equal(intervalQualityMarker({ numerator: denominator, denominator: numerator }), expectedQuality, `${denominator}/${numerator} inverted`)
  }
})

test('swing warps eighth and sixteenth subdivisions monotonically without legato overlap', () => {
  const off = { swingEnabled: false, swingAmount: 67 }
  assert.equal(swungBeat(0.5, off), 0.5)

  // Default 1/8 swing: downbeats fixed, off-beat eighths delayed (50% -> 0.625, 100% -> 0.75)
  const eighth50 = { swingEnabled: true, swingAmount: 50 }
  assert.equal(swungBeat(0, eighth50), 0)
  assert.equal(swungBeat(0.5, eighth50), 0.625)
  assert.equal(swungBeat(1, eighth50), 1)
  assert.equal(swungBeat(1.5, eighth50), 1.625)

  const eighth100 = { swingEnabled: true, swingAmount: 100 }
  assert.equal(swungBeat(0.5, eighth100), 0.75)
  const first = swungNoteRange(0, 0.5, eighth100)
  const second = swungNoteRange(0.5, 0.5, eighth100)
  assert.deepEqual(first, { start: 0, end: 0.75 })
  assert.deepEqual(second, { start: 0.75, end: 1 })

  // 1/16 swing: eighth grid stays fixed, odd sixteenths delayed
  const sixteenth100 = { swingEnabled: true, swingAmount: 100, swingDivision: 'sixteenth' }
  assert.equal(swungBeat(0, sixteenth100), 0)
  assert.equal(swungBeat(0.25, sixteenth100), 0.375)
  assert.equal(swungBeat(0.5, sixteenth100), 0.5)
  assert.equal(swungBeat(0.75, sixteenth100), 0.875)
  assert.deepEqual(swungNoteRange(0, 0.25, sixteenth100), { start: 0, end: 0.375 })
  assert.deepEqual(swungNoteRange(0.25, 0.25, sixteenth100), { start: 0.375, end: 0.5 })

  // Strictly monotonic across arbitrary sub-beat offsets
  let prev = -1
  for (let i = 0; i <= 40; i++) {
    const next = swungBeat(i * 0.05, eighth100)
    assert.ok(next > prev, `expected monotonic increase at step ${i}`)
    prev = next
  }

  // Project codec preserves swingDivision
  const saved = sanitizeProject({ version: 2, tracks: [], swingEnabled: true, swingAmount: 67, swingDivision: 'sixteenth' })
  assert.equal(saved.swingDivision, 'sixteenth')
})

test('chord harmonic graph macro builds optimal minimum-complexity spanning trees from the lowest root', () => {
  const c4 = 261.625565
  const tet = semitones => c4 * (2 ** (semitones / 12))
  const makeNote = (id, beat, frequency, extra = {}) => ({
    id, trackId: 't1', beat, duration: 1, frequency, velocity: 0.8, ...extra
  })

  // 12-TET C major triad -> C root, G = C * 3/2 (no circle), E = C * 5/4 (no circle)
  const cmajTrack = {
    id: 't1', type: 'instrument',
    notes: [makeNote('g', 0, tet(7)), makeNote('c', 0, tet(0)), makeNote('e', 0, tet(4))]
  }
  const cmajRes = buildChordHarmonicGraph(cmajTrack, new Set(['c', 'e', 'g']))
  assert.deepEqual(cmajRes, { chordCount: 1, linkedCount: 2, rootIds: ['c'] })
  const byId = Object.fromEntries(cmajTrack.notes.map(note => [note.id, note]))
  assert.equal(byId.c.parentId, undefined)
  assert.equal(byId.c.ratio, undefined)
  assert.equal(byId.g.parentId, 'c')
  assert.deepEqual(byId.g.ratio, { numerator: 3, denominator: 2, direction: 'up' })
  assert.equal(byId.e.parentId, 'c')
  assert.deepEqual(byId.e.ratio, { numerator: 5, denominator: 4, direction: 'up' })
  assert.ok(Math.abs(byId.e.frequency - c4 * 5 / 4) < 1e-6)
  assert.ok(Math.abs(byId.g.frequency - c4 * 3 / 2) < 1e-6)

  // 12-TET C minor 7th -> zero-circle 10:12:15:18 (C -> 3/2 -> G -> ↓5/4 -> Eb -> 3/2 -> Bb)
  const cmin7Track = {
    id: 't1', type: 'instrument',
    notes: [makeNote('c', 0, tet(0)), makeNote('eb', 0, tet(3)), makeNote('g', 0, tet(7)), makeNote('bb', 0, tet(10))]
  }
  buildChordHarmonicGraph(cmin7Track, new Set(['c', 'eb', 'g', 'bb']))
  const m7 = Object.fromEntries(cmin7Track.notes.map(note => [note.id, note]))
  assert.deepEqual(m7.g.ratio, { numerator: 3, denominator: 2, direction: 'up' })
  assert.equal(m7.eb.parentId, 'g')
  assert.deepEqual(m7.eb.ratio, { numerator: 5, denominator: 4, direction: 'down' })
  assert.equal(m7.bb.parentId, 'eb')
  assert.deepEqual(m7.bb.ratio, { numerator: 3, denominator: 2, direction: 'up' })
  assert.ok(Math.abs(m7.eb.frequency - c4 * 6 / 5) < 1e-6)
  assert.ok(Math.abs(m7.bb.frequency - c4 * 9 / 5) < 1e-6)

  // Dense harmonic / altered chord (16:19:22:24:26:28:32:34): connects cleanly to root with zero markers instead of ugly adjacent compound ratios
  const altHarmonics = [16, 19, 22, 24, 26, 28, 32, 34]
  const altTrack = {
    id: 't1', type: 'instrument',
    notes: altHarmonics.map(h => makeNote(`h${h}`, 0, c4 * h / 16))
  }
  const altRes = buildChordHarmonicGraph(altTrack, new Set(altTrack.notes.map(n => n.id)))
  assert.deepEqual(altRes, { chordCount: 1, linkedCount: 7, rootIds: ['h16'] })
  const alt = Object.fromEntries(altTrack.notes.map(note => [note.id, note]))
  for (const h of altHarmonics.slice(1)) {
    assert.equal(alt[`h${h}`].parentId, 'h16', `h${h} should link directly to root h16`)
    assert.equal(intervalQualityMarker(alt[`h${h}`].ratio), null, `h${h} edge should have no hollow-circle marker`)
  }
  assert.deepEqual(alt.h32.ratio, { numerator: 2, denominator: 1, direction: 'up' })
  assert.deepEqual(alt.h24.ratio, { numerator: 3, denominator: 2, direction: 'up' })
  assert.deepEqual(alt.h28.ratio, { numerator: 7, denominator: 4, direction: 'up' })
  assert.deepEqual(alt.h22.ratio, { numerator: 11, denominator: 8, direction: 'up' })
  assert.deepEqual(alt.h26.ratio, { numerator: 13, denominator: 8, direction: 'up' })
  assert.deepEqual(alt.h34.ratio, { numerator: 17, denominator: 8, direction: 'up' })
  assert.deepEqual(alt.h19.ratio, { numerator: 19, denominator: 16, direction: 'up' })

  // Exact JI ratios preserve 7-limit / 11-limit / Pythagorean ratios
  assert.deepEqual(inferAdjacentIntervalRatio(c4, c4 * 7 / 6), { numerator: 7, denominator: 6, direction: 'up' })
  assert.deepEqual(inferAdjacentIntervalRatio(c4 * 7 / 6, c4 * 3 / 2), { numerator: 9, denominator: 7, direction: 'up' })
  assert.deepEqual(inferAdjacentIntervalRatio(c4 * 9 / 8, c4 * 4 / 3), { numerator: 32, denominator: 27, direction: 'up' })
  assert.deepEqual(inferAdjacentIntervalRatio(c4 * 11 / 8, c4 * 7 / 4), { numerator: 14, denominator: 11, direction: 'up' })

  // Multiple non-overlapping chords selected together group separately; existing reversed links break cleanly and update external descendants
  const multiTrack = {
    id: 't1', type: 'instrument',
    notes: [
      makeNote('c1', 0, tet(0), { parentId: 'g1', ratio: { numerator: 3, denominator: 2, direction: 'down' } }),
      makeNote('e1', 0, tet(4), { parentId: 'g1', ratio: { numerator: 6, denominator: 5, direction: 'down' } }),
      makeNote('g1', 0, tet(7)),
      makeNote('ext', 0, tet(11), { parentId: 'g1', ratio: { numerator: 5, denominator: 4, direction: 'up' } }),
      makeNote('f2', 2, tet(5)),
      makeNote('a2', 2, tet(9)),
      makeNote('c3', 2, tet(12))
    ]
  }
  const multiRes = buildChordHarmonicGraph(multiTrack, new Set(['c1', 'e1', 'g1', 'f2', 'a2', 'c3']))
  assert.deepEqual(multiRes, { chordCount: 2, linkedCount: 4, rootIds: ['c1', 'f2'] })
  const multi = Object.fromEntries(multiTrack.notes.map(note => [note.id, note]))
  assert.equal(multi.c1.parentId, undefined)
  assert.equal(multi.e1.parentId, 'c1')
  assert.equal(multi.g1.parentId, 'c1')
  assert.ok(Math.abs(multi.ext.frequency - c4 * 15 / 8) < 1e-6)
  assert.equal(multi.f2.parentId, undefined)
  assert.equal(multi.a2.parentId, 'f2')
  assert.equal(multi.c3.parentId, 'f2')
  assert.deepEqual(multi.c3.ratio, { numerator: 3, denominator: 2, direction: 'up' })

  // Arpeggiated / non-overlapping chord falls back to building a tree over all selected notes
  const arpTrack = {
    id: 't1', type: 'instrument',
    notes: [makeNote('a', 0, tet(0)), makeNote('b', 1, tet(4)), makeNote('c', 2, tet(7))]
  }
  const arpRes = buildChordHarmonicGraph(arpTrack, new Set(['a', 'b', 'c']))
  assert.deepEqual(arpRes, { chordCount: 1, linkedCount: 2, rootIds: ['a'] })
  assert.equal(arpTrack.notes[1].parentId, 'a')
  assert.equal(arpTrack.notes[2].parentId, 'a')
})

test('same-prime vertical connections stagger upper overlapping lines and hollow circles toward center', () => {
  // Right-anchored (5-limit) bottom-to-middle and bottom-to-top lines: lower stays at right edge, upper shifts left toward center
  const rightStagger = resolveVerticalConnectionOffsets([
    { limit: 5, baseX: 95.5, noteLeft: 0, noteRight: 100, topY: 100, bottomY: 300, lineWidth: 9 },
    { limit: 5, baseX: 95.5, noteLeft: 0, noteRight: 100, topY: 200, bottomY: 300, lineWidth: 9 }
  ])
  assert.equal(rightStagger[1], 95.5, 'lower segment stays at right anchor')
  assert.ok(rightStagger[0] <= 95.5 - 11, `upper segment shifts left toward center, got ${rightStagger[0]}`)

  // Left-anchored (3-limit): lower stays at left edge, upper shifts right toward center
  const leftStagger = resolveVerticalConnectionOffsets([
    { limit: 3, baseX: 4.5, noteLeft: 0, noteRight: 100, topY: 100, bottomY: 300, lineWidth: 9 },
    { limit: 3, baseX: 4.5, noteLeft: 0, noteRight: 100, topY: 200, bottomY: 300, lineWidth: 9 }
  ])
  assert.equal(leftStagger[1], 4.5, 'lower 3-limit stays at left anchor')
  assert.ok(leftStagger[0] >= 4.5 + 11, `upper 3-limit shifts right toward center, got ${leftStagger[0]}`)

  // Touching vertical segments whose hollow circles would collide also stagger so circles never overlap
  const circleStagger = resolveVerticalConnectionOffsets([
    { limit: 5, baseX: 95.5, noteLeft: 0, noteRight: 100, topY: 190, bottomY: 200, lineWidth: 9, markerY: 195, markerOuterRadius: 7 },
    { limit: 5, baseX: 95.5, noteLeft: 0, noteRight: 100, topY: 200, bottomY: 210, lineWidth: 9, markerY: 205, markerOuterRadius: 7 }
  ])
  assert.equal(circleStagger[1], 95.5)
  assert.ok(Math.hypot(circleStagger[0] - circleStagger[1], 10) >= 15.5, 'hollow circles remain separated')

  // Different prime limits do not push each other
  const diffPrime = resolveVerticalConnectionOffsets([
    { limit: 5, baseX: 50, noteLeft: 0, noteRight: 100, topY: 100, bottomY: 300, lineWidth: 9 },
    { limit: 3, baseX: 50, noteLeft: 0, noteRight: 100, topY: 100, bottomY: 300, lineWidth: 9 }
  ])
  assert.deepEqual(diffPrime, [50, 50])
})

test('Define time signature definitions segment bar lines, pulses, positions and MIDI meta events', () => {
  const proj = sanitizeProject({
    version: 2, name: 'meter-test', bpm: 120, signature: '4/4', bars: 4, tracks: [{ id: 't1', name: 'P', color: '#fff', volume: 0.8, pan: 0, muted: false, solo: false, height: 78, instrument: { kind: 'synth', name: 's', programIndex: 0 }, notes: [{ id: 'n1', trackId: 't1', beat: 0, duration: 1, frequency: 440, velocity: 0.8 }], annotations: [], audioClips: [] }],
    scaleDefinitions: [
      { id: 'm1', kind: 'meter', bar: 3, beat: 8, signature: '3/4', labelOffsetY: 24, nodes: [] },
      { id: 's1', kind: 'scale', bar: 1, beat: 1.5, labelOffsetY: -18, presetId: 'aeolian', nodes: [{ id: 'tonic' }] }
    ]
  })
  assert.equal(proj.scaleDefinitions.length, 2)
  assert.equal(proj.scaleDefinitions[0].beat, 1.5)
  assert.equal(proj.scaleDefinitions[0].labelOffsetY, -18)
  assert.equal(proj.scaleDefinitions[1].kind, 'meter')
  assert.equal(proj.scaleDefinitions[1].signature, '3/4')
  assert.equal(proj.scaleDefinitions[1].labelOffsetY, 24)

  const bars = projectBarLines(proj)
  assert.deepEqual(bars.map(b => [b.bar, b.startBeat, b.endBeat, b.signature]), [
    [1, 0, 4, '4/4'],
    [2, 4, 8, '4/4'],
    [3, 8, 11, '3/4'],
    [4, 11, 14, '3/4']
  ])
  assert.equal(projectTotalBeats(proj), 14)
  assert.equal(barInfoAtBeat(proj, 11.5).bar, 4)
  assert.equal(barInfoAtBeat(proj, 11.5).signature, '3/4')

  const downbeats = [...projectMeterPulses(proj, 0, 14)].filter(p => p.downbeat).map(p => p.beat)
  assert.deepEqual(downbeats, [0, 4, 8, 11])

  // MIDI export emits both 4/4 (0xff 0x58 0x04 0x04) and 3/4 (0xff 0x58 0x04 0x03) time signature meta events
  const midi = exportMidi(proj)
  let foundFourFour = false, foundThreeFour = false
  for (let i = 0; i + 4 < midi.length; i++) {
    if (midi[i] === 0xff && midi[i + 1] === 0x58 && midi[i + 2] === 4) {
      if (midi[i + 3] === 4 && midi[i + 4] === 2) foundFourFour = true
      if (midi[i + 3] === 3 && midi[i + 4] === 2) foundThreeFour = true
    }
  }
  assert.ok(foundFourFour && foundThreeFour, 'MIDI export should include both 4/4 and 3/4 time signatures')
})

test('Define BPM step tempo definitions integrate beat<->seconds accurately and emit MIDI 0xFF 0x51 meta events', () => {
  const proj = sanitizeProject({
    version: 2, name: 'tempo-test', bpm: 120, signature: '4/4', bars: 4,
    tracks: [{
      id: 't1', name: 'Lead', color: '#12ab34', volume: 0.8, pan: 0, muted: false, solo: false, height: 78,
      instrument: { kind: 'synth', synthId: 'xen-aulos', name: 'Aulos', programIndex: 0 },
      notes: [
        { id: 'n1', trackId: 't1', beat: 0, duration: 2, frequency: 220, velocity: 0.8 },
        { id: 'n2', trackId: 't1', beat: 4, duration: 2, frequency: 330, velocity: 0.7 }
      ],
      annotations: [], audioClips: []
    }],
    scaleDefinitions: [
      { id: 'tmp1', kind: 'tempo', bar: 2, beat: 4, bpm: 60, nodes: [] },
      { id: 'tmp2', kind: 'tempo', bar: 3, beat: 8, bpm: 240, nodes: [] }
    ]
  })
  assert.equal(proj.tracks[0].color, '#12ab34')
  assert.equal(bpmAtBeat(proj, 0), 120)
  assert.equal(bpmAtBeat(proj, 3.99), 120)
  assert.equal(bpmAtBeat(proj, 4), 60)
  assert.equal(bpmAtBeat(proj, 8), 240)
  // Beats 0..4 at 120 BPM = 2.0s; beats 4..8 at 60 BPM = 4.0s (total 6.0s); beats 8..12 at 240 BPM = 1.0s (total 7.0s)
  assert.ok(Math.abs(beatToSeconds(proj, 0) - 0) < 1e-9)
  assert.ok(Math.abs(beatToSeconds(proj, 4) - 2) < 1e-9)
  assert.ok(Math.abs(beatToSeconds(proj, 8) - 6) < 1e-9)
  assert.ok(Math.abs(beatToSeconds(proj, 12) - 7) < 1e-9)
  for (const beat of [0, 1.5, 4, 5.25, 8, 10.75, 12]) {
    assert.ok(Math.abs(secondsToBeat(proj, beatToSeconds(proj, beat)) - beat) < 1e-6, `round-trip beat ${beat}`)
  }

  const midi = exportMidi(proj)
  const tempos = []
  for (let i = 0; i + 5 < midi.length; i++) {
    if (midi[i] === 0xff && midi[i + 1] === 0x51 && midi[i + 2] === 3) {
      const uspb = (midi[i + 3] << 16) | (midi[i + 4] << 8) | midi[i + 5]
      tempos.push(Math.round(60_000_000 / uspb))
    }
  }
  assert.deepEqual(tempos, [120, 60, 240])
})

test('control lanes brush and linear ramp respect selection filter and clamp values', () => {
  const lane = controlLaneSpec('velocity')
  const notes = [
    { id: 'a', beat: 0, velocity: 0.5 },
    { id: 'b', beat: 1, velocity: 0.5 },
    { id: 'c', beat: 2, velocity: 0.5 },
    { id: 'g', beat: 1, velocity: 0.5, ghost: true }
  ]
  const touched = applyControlBrush(notes, lane, 0, 1.1, 0.9, 0.1)
  assert.equal(touched, 2)
  assert.equal(notes[0].velocity, 0.9)
  assert.equal(notes[1].velocity, 0.9)
  assert.equal(notes[2].velocity, 0.5)
  assert.equal(notes[3].velocity, 0.5, 'ghost notes must be ignored')

  // Selection-scoped linear crescendo ramp
  const baseline = new Map(notes.map(n => [n.id, n.velocity]))
  applyControlRamp(notes, lane, 0, 0.2, 2, 1.0, 0.1, new Set(['a', 'c']), baseline)
  assert.ok(Math.abs(notes[0].velocity - 0.2) < 1e-6)
  assert.equal(notes[1].velocity, 0.9, 'unselected note stays unchanged')
  assert.ok(Math.abs(notes[2].velocity - 1.0) < 1e-6)
})
