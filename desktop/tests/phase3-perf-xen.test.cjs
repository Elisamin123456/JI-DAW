const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const { AudioEngine, extractSpectrumPeaks, MAX_RENDER_PREROLL_SECONDS, retainAudioClipSources } = require('../src/audio.ts')
const { TimeIndex, NoteViewportIndex } = require('../src/viewport-index.ts')
const { parseFrequencyInput, parseTuningInterval } = require('../src/xenharmonic.ts')
const { deserializeProject, normalizeTuningDefinition, sanitizeProject, serializeProject } = require('../src/project-codec.ts')
const { spellPrimeExponentsFromPitch, tuningIntervalRatio } = require('../src/tuning.ts')
const { createEffectiveNoteFrequency, indexNoteRelationships, recalculateRatioDescendants, resolveFrequencyEdit } = require('../src/note-relationships.ts')
const { makeTrack } = require('../src/project-tracks.ts')
const { SYNTH_INSTRUMENTS, buildLegatoPhrases, computeNoteArticulations, fmAccumulatedPhaseRad, getHarpsichordWaveguide, getPluckWaveguide, getPolychronopoulosAulosWaveguide, scheduleSynthVoice } = require('../src/synth.ts')
const { createTrackBus, delayTimeSeconds, eqResponseDb, eqSettings, FX_PRESETS, masterSettings, trackTailSeconds, updateTrackBus } = require('../src/mixer.ts')
const {
  BUILTIN_TONNETZ_CHORD_SHAPES, TONNETZ_PRESETS, TONNETZ_RELATION_STYLES, buildChordVoicing, buildTonnetzGrid,
  buildTonnetzNode, directedEdgeTag, matchFrequenciesOnTonnetz, normalizeCustomChordOffsets, parseGeneratorRatio,
  previewCustomChordShape, relationDisplayLabel, relationTooltip, tonnetzChordName, tonnetzStep, tonnetzVoicing
} = require('../src/tonnetz.ts')
const { spectrumRatio, ToolsWindowController } = require('../src/tools-ui.ts')

const note = (beat, duration = .25) => ({ id: 'n' + beat, beat, duration, frequency: 440, velocity: .4 })
const ratio = { numerator: 7, denominator: 4, direction: 'up' }

test('10,000 notes: bounded viewport queries preserve overlaps, order and direct links', t => {
  const notes = Array.from({ length: 10_000 }, (_, beat) => note(beat)).reverse()
  const byBeat = beat => notes[notes.length - 1 - beat]
  byBeat(0).duration = 9_000
  Object.assign(byBeat(5000), { parentId: byBeat(4999).id, ratio })
  Object.assign(byBeat(9000), { parentId: byBeat(5000).id, ratio })
  Object.assign(byBeat(9001), { parentId: byBeat(9000).id, ratio })

  const viewport = new NoteViewportIndex(notes)
  const bruteForce = (left, right) => notes.filter(item => item.beat <= right && item.beat + item.duration >= left)
  const range = viewport.notesInView(5000, 5002)
  assert.deepEqual(range, bruteForce(5000, 5002))
  assert.deepEqual(viewport.connectedChildren(range), [byBeat(9000), byBeat(5000)])
  assert.deepEqual(viewport.notesInView(5002.25, 5002.25), [byBeat(5002), byBeat(0)])
  assert.deepEqual(viewport.notesInView(12_000, 12_001), [])

  const samples = Array.from({ length: 128 }, (_, i) => (i * 193) % 9990 + .125)
  for (const from of samples) assert.deepEqual(viewport.notesInView(from, from + 4), bruteForce(from, from + 4))
  const before = performance.now()
  for (let i = 0; i < 10_000; i++) {
    const from = samples[i % samples.length]
    viewport.notesInView(from, from + 4)
  }
  const elapsed = performance.now() - before
  t.diagnostic('10,000 narrow queries over 10,000 notes: ' + elapsed.toFixed(1) + ' ms')
  assert.ok(elapsed < 1_000, 'narrow viewport queries took ' + elapsed + ' ms')

  const edit = byBeat(6000)
  edit.beat = 5001
  const moving = new Set([edit])
  assert.deepEqual(viewport.notesInView(5000, 5002, moving), bruteForce(5000, 5002))
  assert.deepEqual(viewport.notesInView(6000, 6000, moving), bruteForce(6000, 6000))
})

test('playback schedules sorted starts and initial overlaps, then reuses the event index', () => {
  const engine = new AudioEngine()
  const track = makeTrack(0)
  track.notes = [note(3), note(2), note(0, 5), note(1, .1)]
  const audio = { ...makeTrack(1), type: 'audio' }
  audio.audioClips = [{ id: 'a', beat: .5, offsetSeconds: .5 }]
  engine.audioBuffers.set('a', { duration: 4 })
  const played = []
  engine.noteOn = (_track, item, at, duration) => played.push([item.id, at, duration])
  engine.audioClipOn = (_track, item) => played.push([item.id])
  const project = { bpm: 60, bars: 4, signature: '4/4', tracks: [track, audio], metronome: false }
  engine.scheduleWindow(project, 1.5, 2.5, 10, true)
  assert.deepEqual(played, [['n0', 10, 3.5], ['a'], ['n2', 10.5, .25]])

  const originalIndex = engine.timeline
  track.notes = new Proxy(track.notes, { get() { throw new Error('rescanned track') } })
  engine.scheduleWindow(project, 2.5, 4, 11, false)
  assert.equal(engine.timeline, originalIndex)
  assert.deepEqual(played.at(-1), ['n3', 11.5, .25])

  const index = new TimeIndex([2, 1, 0], n => n, n => n + 4)
  assert.deepEqual([...index.starting(1, 2)], [1])
  assert.deepEqual(index.overlapping(4, 5), [0, 1, 2])
})

test('stop and replacement play cancel pending audio preparation', async t => {
  const originalCancelFrame = global.cancelAnimationFrame
  global.cancelAnimationFrame = () => {}
  t.after(() => {
    if (originalCancelFrame) global.cancelAnimationFrame = originalCancelFrame
    else delete global.cancelAnimationFrame
  })
  for (const stage of ['resume', 'ensureBuiltin']) {
    for (const replace of [false, true]) {
      await t.test(stage + (replace ? ' / replacement play' : ' / stop'), async () => {
        const engine = new AudioEngine()
        const track = makeTrack(0)
        track.instrument.kind = 'builtin'; track.instrument.builtinId = 'salamander-piano'
        const project = { bpm: 60, bars: 4, signature: '4/4', tracks: [track] }
        const nextProject = { ...project, tracks: [] }
        let enter, finish, schedules = 0, oldCallbacks = 0, newCallbacks = 0
        const blocked = new Promise(resolve => { enter = resolve })
        const pending = new Promise(resolve => { finish = resolve })
        engine.resume = async () => {}
        engine[stage] = () => { enter(); return pending }
        engine.getContext = () => ({ currentTime: 0 })
        engine.syncTracks = () => {}
        engine.scheduleAhead = () => { schedules++ }
        engine.updatePosition = () => engine.onPosition(0)
        const oldPlay = engine.play(project, 0, () => { oldCallbacks++ }, () => { oldCallbacks++ })
        await blocked
        if (replace) {
          engine.resume = async () => {}
          await engine.play(nextProject, 0, () => { newCallbacks++ }, () => {})
        } else engine.stop()
        finish(new Map())
        await oldPlay
        assert.equal(schedules, Number(replace))
        assert.equal(engine.playing, replace)
        assert.equal(engine.project, replace ? nextProject : null)
        assert.equal(oldCallbacks, 0)
        assert.equal(newCallbacks, Number(replace))
        engine.stop()
      })
    }
  }
})

test('20-minute held note keeps every offline PCM window bounded', async () => {
  const engine = new AudioEngine()
  const track = makeTrack(0)
  track.instrument = { kind: 'synth', synthId: 'pure-sine', name: 'Sine', programIndex: 0 }
  // 900 beats at this tempo is exactly 1200 seconds before release.
  track.notes = [note(0, 900)]
  const sampleRate = 44_100, sectionLengths = []
  engine.renderSection = async (_tracks, notes, _clips, _banks, start, end, rate) => {
    const length = Math.round((end - start) * rate)
    sectionLengths.push(length)
    assert.equal(notes[0].start, 0)
    return { length, numberOfChannels: 2, getChannelData: () => new Float32Array(0) }
  }
  const project = { bpm: 45, bars: 225, signature: '4/4', tracks: [track] }
  let count = 0, frames = 0, total = 0
  for await (const chunk of engine.renderChunks(project)) {
    assert.equal(chunk.completedFrames, frames)
    assert.ok(chunk.from + chunk.length <= chunk.buffer.length)
    frames += chunk.length
    total = chunk.totalFrames
    count++
  }
  assert.equal(count, 61)
  assert.equal(frames, total)
  assert.ok(frames > 1200 * sampleRate)
  assert.ok(Math.max(...sectionLengths) <= (20 + MAX_RENDER_PREROLL_SECONDS + .012) * sampleRate + 128)
  assert.ok(Math.max(...sectionLengths.slice(1, -1)) - Math.min(...sectionLengths.slice(1, -1)) < 128)
})

test('decoded cache releases unreferenced clips and discards stale asynchronous decodes', async () => {
  const engine = new AudioEngine()
  const pending = []
  engine.getContext = () => ({ decodeAudioData: () => new Promise(resolve => pending.push(resolve)) })
  const clip = id => ({ id, missing: true })
  const load = item => engine.loadAudioClip(item, Uint8Array.of(1))
  const kept = clip('keep'), removed = clip('remove'), stale = clip('same-id'), replacement = clip('same-id')
  const first = load(kept), second = load(removed), third = load(stale)
  pending.shift()({ duration: 9 })
  pending.shift()({ duration: 4 })
  await Promise.all([first, second])
  engine.retainAudioClips([{ audioClips: [kept] }])
  assert.equal(engine.hasAudioClip('keep'), true)
  assert.equal(engine.hasAudioClip('remove'), false)

  const fourth = load(replacement)
  pending.shift()({ duration: 200 })
  await third
  assert.equal(engine.hasAudioClip('same-id'), false)
  assert.equal(stale.missing, true)
  pending.shift()({ duration: 8 })
  await fourth
  assert.equal(replacement.sourceDuration, 8)
  assert.equal(replacement.missing, false)
  engine.retainAudioClips([])
  assert.equal(engine.audioBuffers.size, 0)
})

test('Xenharmonic input preserves ratios, cents, EDO steps and relative frequencies', () => {
  assert.deepEqual(parseTuningInterval(' 7/4 '), { numerator: 7, denominator: 4 })
  assert.deepEqual(parseTuningInterval('386.31c'), { cents: 386.31 })
  assert.deepEqual(parseTuningInterval('386.31', 19), { cents: 386.31 })
  assert.deepEqual(parseTuningInterval('11\\19', 19), { steps: 11 })
  assert.deepEqual(parseTuningInterval('11', 19, 3), { steps: 11 })
  const intervals = ['7/4', '386.31c', '11\\19'].map(input => parseTuningInterval(input))
  const tuning = normalizeTuningDefinition({ system: 'ratio', edo: 12, intervals })
  const edo = tuning.intervals.find(item => item.cents > 600)
  assert.ok(Math.abs(tuningIntervalRatio(edo, 12, 2) - 2 ** (11 / 19)) < 1e-12)

  const hz = input => parseFrequencyInput(input, 440)
  assert.equal(hz('450 Hz'), 450)
  assert.equal(hz('450.125'), 450.125)
  assert.equal(hz('+14c'), 440 * 2 ** (14 / 1200))
  assert.equal(hz('-21.5c'), 440 * 2 ** (-21.5 / 1200))
  assert.equal(hz('*3/2'), 660)
  assert.equal(hz('3/2'), 660)
  assert.equal(hz('2/3'), 440 * 2 / 3)
  assert.equal(hz('+2\\19'), 440 * 2 ** (2 / 19))
  assert.equal(hz('-2\\19'), 440 * 2 ** (-2 / 19))
  for (const invalid of ['', 'NaN', '3/0', '*0/3', '+2\\0', '+5cc', '440Hz xyz']) assert.equal(hz(invalid), undefined)
})

test('playback and the MP3 chunk input include a late note even with stale 256-bar project data', async () => {
  const engine = new AudioEngine()
  const track = makeTrack(0)
  track.instrument = { kind: 'synth', synthId: 'pure-sine', name: 'Sine', programIndex: 0 }
  track.notes = [{ ...note(1025, 5), trackId: track.id }]
  const project = { bpm: 120, bars: 256, signature: '4/4', tracks: [track] }
  const scheduled = []
  engine.stop = () => {}
  engine.resume = async () => {}
  engine.getContext = () => ({ currentTime: 0 })
  engine.syncTracks = () => {}
  engine.updatePosition = () => {}
  engine.noteOn = (_track, item, at, duration) => scheduled.push([item.id, at, duration])
  engine.scheduleAhead = () => engine.scheduleWindow(engine.project, 1024, 1028, 0, true)
  await engine.play(project, 1024, () => {}, () => {})
  assert.equal(engine.project.bars, 258)
  assert.deepEqual(scheduled, [['n1025', .5, 2.5]])

  const rendered = []
  engine.renderSection = async (_tracks, notes, _clips, _banks, start, end, rate) => {
    rendered.push(...notes.map(item => [item.note.id, item.start, item.end]))
    return { length: Math.round((end - start) * rate), numberOfChannels: 0 }
  }
  let frames = 0
  for await (const chunk of engine.renderChunks(project)) frames += chunk.length
  assert.deepEqual(rendered, [['n1025', 512.5, 515]])
  assert.ok(frames >= 515 * 44100)
})

test('relative edits use the audible EDO root or child and preserve the exact result after save and reopen', () => {
  for (const [input, multiplier] of [['+10c', 2 ** (10 / 1200)], ['*3/2', 1.5], ['+2\\19', 2 ** (2 / 19)]]) {
    const track = makeTrack(0)
    const root = { ...note(0), frequency: 452, trackId: track.id }
    const child = { ...note(1), frequency: 452 * 7 / 4, trackId: track.id, parentId: root.id, ratio }
    track.notes = [root, child]
    const tuning = { pitchTonic: 9, referenceHz: 440, tuningEdo: 12, tuningSystem: 'edo', harmonizeRatiosToEdo: true }
    const index = indexNoteRelationships(track.notes), before = createEffectiveNoteFrequency(track, tuning)
    assert.equal(before(root), 440)
    const selected = input === '*3/2' ? child : root
    const expected = before(selected) * multiplier

    const edit = resolveFrequencyEdit(selected, track, index, tuning, input)
    assert.equal(edit.root, root)
    assert.equal(edit.exact, true)
    root.frequency = edit.frequency
    root.edoPitchOverride = edit.exact
    recalculateRatioDescendants(index, [root.id])
    const reopened = deserializeProject(serializeProject({ ...tuning, version: 2, tracks: [track] }))
    const [restored] = reopened.tracks
    const hz = createEffectiveNoteFrequency(restored, reopened)(restored.notes.find(item => item.id === selected.id))
    assert.ok(Math.abs(hz - expected) < 1e-9, input)
    if (input === '+10c') assert.equal(hz.toFixed(2), '442.55')
    assert.ok(Math.abs(restored.notes[1].frequency - restored.notes[0].frequency * 7 / 4) < 1e-9)
  }
})

test('relative edits use the audible Well Temperament pitch and persist an exact result across a key boundary', () => {
  for (const [selectChild, cents] of [[false, 10], [true, 10], [true, 100]]) {
    const track = makeTrack(0)
    const tonic = 440 * 2 ** (-9 / 12)
    const root = { ...note(0), frequency: tonic * 2 ** (13 / 1200), trackId: track.id }
    const third = { numerator: 5, denominator: 4, direction: 'up' }
    const child = { ...note(1), frequency: root.frequency * 5 / 4, trackId: track.id, parentId: root.id, ratio: third }
    track.notes = [root, child]
    const tuning = sanitizeProject({
      version: 2, tracks: [track], tuningSystem: 'well', wellPreset: 'werckmeister-iii', harmonizeRatiosToEdo: true
    })
    const selected = selectChild ? child : root
    const index = indexNoteRelationships(track.notes)
    const audible = createEffectiveNoteFrequency(track, tuning)(selected)
    assert.notEqual(audible, selected.frequency)
    assert.ok(Math.abs(audible - (selectChild ? tonic * 2 ** (390.22499567 / 1200) : tonic)) < 1e-8)

    const edit = resolveFrequencyEdit(selected, track, index, tuning, '+' + cents + 'c')
    assert.equal(edit.exact, true)
    assert.equal(edit.root, cents === 100 ? child : root)
    edit.root.frequency = edit.frequency
    edit.root.edoPitchOverride = edit.exact
    recalculateRatioDescendants(index, [edit.root.id])
    const reopened = deserializeProject(serializeProject({ ...tuning, tracks: [track] }))
    const [restored] = reopened.tracks
    const result = createEffectiveNoteFrequency(restored, reopened)(restored.notes.find(item => item.id === selected.id))
    assert.ok(Math.abs(result - audible * 2 ** (cents / 1200)) < 1e-9)
    assert.deepEqual(restored.notes[1].ratio, third)
  }
})

test('same-tab JIDAW reopen keeps the referenced browser File and decoded buffer for playback and export', async () => {
  const engine = new AudioEngine(), track = { ...makeTrack(0), type: 'audio' }
  const kept = { id: 'keep', name: 'keep.wav', trackId: track.id, beat: 1, sourceDuration: 0, missing: true }
  const removed = { ...kept, id: 'remove' }
  track.audioClips = [kept, removed]
  const file = new File([Uint8Array.of(3)], 'keep.wav'), obsolete = new File([Uint8Array.of(5)], 'remove.wav')
  const browserFiles = new Map([[kept.id, file], [removed.id, obsolete]])
  engine.getContext = () => ({ decodeAudioData: async bytes => ({ duration: new Uint8Array(bytes)[0] }) })
  for (const clip of track.audioClips) await engine.loadAudioClip(clip, new Uint8Array(await browserFiles.get(clip.id).arrayBuffer()))
  const buffer = engine.audioBuffers.get(kept.id)
  const saved = serializeProject(sanitizeProject({ version: 2, bpm: 60, tracks: [{ ...track, audioClips: [kept] }] }))
  const reopened = deserializeProject(saved)
  assert.notEqual(reopened.tracks[0].audioClips[0], kept)
  retainAudioClipSources(reopened.tracks, browserFiles)
  engine.retainAudioClips(reopened.tracks)
  assert.equal(browserFiles.get(kept.id), file)
  assert.equal(browserFiles.has(removed.id), false)
  assert.equal(engine.hasAudioClip(removed.id), false)
  assert.equal(engine.audioBuffers.get(kept.id), buffer)

  const played = []
  engine.audioClipOn = (_track, clip) => played.push(clip.id)
  engine.scheduleWindow(reopened, 0, 4, 10, true)
  assert.deepEqual(played, [kept.id])
  let rendered = 0
  engine.renderSection = async (_tracks, _notes, clips, _banks, start, end, rate) => {
    assert.equal(clips[0].buffer, buffer)
    assert.equal(clips[0].end, 4)
    rendered += clips.length
    return { length: Math.round((end - start) * rate), numberOfChannels: 0 }
  }
  for await (const _chunk of engine.renderChunks(reopened)) { /* Consume the export path. */ }
  assert.equal(rendered, 1)
})

test('patched SF2 playback resumes a 12-second sample after 20 seconds of negative pitch modulation', () => {
  const { runInNewContext } = require('node:vm')
  const code = fs.readFileSync(require.resolve('@gwegash/sf2-player'), 'utf8')
  const { startVoice, GEN } = runInNewContext(code.slice(0, code.lastIndexOf('\nexport {')) + '\n;({ startVoice, GEN })')
  const started = [], pitchAutomation = []
  const param = () => ({ value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} })
  const node = () => ({ connect() {}, disconnect() {} })
  const sampleRate = 48000
  const context = {
    sampleRate,
    createGain: () => ({ ...node(), gain: param() }),
    createStereoPanner: () => ({ ...node(), pan: param() }),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param(), detune: param() }),
    createBufferSource: () => ({
      ...node(), playbackRate: param(), start: (...args) => started.push(args), stop() {},
      detune: { ...param(), setValueAtTime: (...args) => pitchAutomation.push(['set', ...args]),
        linearRampToValueAtTime: (...args) => pitchAutomation.push(['ramp', ...args]) }
    }),
    createOscillator: () => ({ ...node(), frequency: param(), setPeriodicWave() {}, start() {}, stop() {} }),
    createPeriodicWave() {}
  }
  const sample = { start: 0, end: 12 * sampleRate, sampleRate, originalPitch: 69, pitchCorrection: 0 }
  const settings = { context, destination: node(), buffer: {}, sample, note: 69, velocity: 127, time: 0, elapsed: 20 }
  const gens = new Map([[GEN.modEnvToPitch, -1200], [GEN.releaseModEnv, 1200], [GEN.releaseVolEnv, 1200]])
  const region = { gens, modulators: [] }
  const continued = startVoice({ ...settings, region, heldSeconds: 30 })
  assert.ok(continued)
  assert.deepEqual(started.shift(), [0, 10, 2])
  continued.release(10)
  assert.deepEqual(pitchAutomation, [['set', -1200, 0], ['set', -1200, 10], ['ramp', 0, 12]])

  assert.ok(startVoice({ ...settings, region, heldSeconds: 19 }))
  const [, releasedOffset] = started.shift()
  const expectedOffset = 9.5 + (Math.SQRT2 - 1) / Math.log(2)
  assert.ok(Math.abs(releasedOffset - expectedOffset) < .001)

  // A slow negative LFO moves the playhead more slowly as well.
  const lfo = new Map([[GEN.modLfoToPitch, -1200], [GEN.freqModLFO, -12000]])
  assert.ok(startVoice({ ...settings, elapsed: 14, region: { gens: lfo, modulators: [] } }))
  const [, lfoOffset] = started.shift()
  assert.ok(lfoOffset < 12 && lfoOffset > 7)
})

test('Web sync fails before creating output when the checkout or either required file is missing', t => {
  const path = require('node:path')
  const os = require('node:os')
  const { spawnSync } = require('node:child_process')
  const prefix = path.join(path.resolve(os.tmpdir()), 'ji-daw-web-sync-')
  const root = fs.mkdtempSync(prefix)
  assert.ok(root.startsWith(prefix))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const scripts = path.join(root, 'scripts'), web = path.join(root, 'JI-DAW web')
  const script = path.join(scripts, 'sync-web-complete.mjs')
  fs.mkdirSync(scripts)
  fs.copyFileSync(path.join(__dirname, '../scripts/sync-web-complete.mjs'), script)
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' })
  const missingDir = run()
  assert.equal(missingDir.status, 1)
  assert.match(missingDir.stderr, /JI-DAW web/)
  assert.equal(fs.existsSync(web), false)

  fs.mkdirSync(web)
  fs.writeFileSync(path.join(web, 'package.json'), '{}')
  const missingConfig = run()
  assert.equal(missingConfig.status, 1)
  assert.match(missingConfig.stderr, /complete\.vite\.config\.ts/)
  assert.deepEqual(fs.readdirSync(web), ['package.json'])

  fs.unlinkSync(path.join(web, 'package.json'))
  fs.writeFileSync(path.join(web, 'complete.vite.config.ts'), '')
  const missingManifest = run()
  assert.equal(missingManifest.status, 1)
  assert.match(missingManifest.stderr, /package\.json/)
  assert.deepEqual(fs.readdirSync(web), ['complete.vite.config.ts'])
})

function mockAudioContext(sampleRate = 48000) {
  const param = () => ({ value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} })
  const node = () => ({ connect() {}, disconnect() {} })
  const created = { oscillators: [], bufferSources: [], buffers: 0 }
  return {
    sampleRate, currentTime: 0, created,
    createGain: () => ({ ...node(), gain: param() }),
    createStereoPanner: () => ({ ...node(), pan: param() }),
    createBiquadFilter: () => ({ ...node(), type: 'lowpass', frequency: param(), Q: param(), gain: param(), detune: param() }),
    createDynamicsCompressor: () => ({ ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), reduction: -3.2 }),
    createWaveShaper: () => ({ ...node(), curve: null, oversample: 'none' }),
    createDelay: () => ({ ...node(), delayTime: param() }),
    createConvolver: () => ({ ...node(), buffer: null, normalize: true }),
    createChannelMerger: () => node(),
    createChannelSplitter: () => node(),
    createPeriodicWave: (real, imag) => ({ real, imag }),
    createBuffer: (channels, length, rate) => {
      created.buffers++
      const data = Array.from({ length: channels }, () => new Float32Array(length))
      return { numberOfChannels: channels, length, sampleRate: rate, getChannelData: ch => data[ch] }
    },
    createBufferSource: () => {
      const src = { ...node(), buffer: null, loop: false, loopStart: 0, loopEnd: 0, playbackRate: param(), start(when, offset) { this.startTime = when; this.offset = offset }, stop(when) { this.stopTime = when } }
      created.bufferSources.push(src)
      return src
    },
    createOscillator: () => {
      const osc = { ...node(), type: 'sine', frequency: param(), detune: param(), setPeriodicWave() {}, start() {}, stop() {} }
      created.oscillators.push(osc)
      return osc
    }
  }
}

test('Marxophone PCM preserves pitch, hammer contrast and free decay at both sample rates', () => {
  const preset = SYNTH_INSTRUMENTS.find(item => item.id === 'xen-marxophone')
  for (const sr of [44100, 48000]) {
    for (const hz of [55, 110, 261.63, 440, 770, 880, 2093]) {
      for (const velocity of [.35, .699, .82, 1.0]) {
        const { pcm, nominalHz } = getPluckWaveguide(sr, hz, velocity, preset.pluckModel)
        let peak = 0
        for (const x of pcm) peak = Math.max(peak, Math.abs(x))
        assert.ok(peak > .3 && peak <= .88)
        assert.equal(Math.abs(pcm[0]) + Math.abs(pcm[pcm.length - 1]), 0)

        // Phase drift of the actual fundamental after the hammer train, using a squared Hann window.
        const phase = t => {
          let re = 0, im = 0
          for (let j = 0; j < sr; j++) {
            const i = Math.round(t * sr) + j
            const x = pcm[i] * (.5 - .5 * Math.cos(2 * Math.PI * j / sr)) ** 2
            const a = 2 * Math.PI * nominalHz * i / sr
            re += x * Math.cos(a)
            im -= x * Math.sin(a)
          }
          assert.ok(Math.hypot(re, im) > .00001 * sr)
          return Math.atan2(im, re)
        }
        const t0Phase = velocity < .70 ? .9 : velocity < .995 ? 1.2 : 2.1
        const driftHz = (phase(t0Phase + 1.0) - phase(t0Phase)) / (2 * Math.PI * 1.0)
        assert.ok(Math.abs(1200 * Math.log2(1 + driftHz / nominalHz)) < .0005)

        const window = (t, seconds, diff = false) => {
          let power = 0
          const n = Math.round(sr * seconds)
          for (let j = 0; j < n; j++) {
            const i = Math.round(t * sr) + j
            power += (pcm[i] - (diff ? pcm[i - 1] : 0)) ** 2
          }
          return Math.sqrt(power / n)
        }
        assert.ok(window(0, .005) > .12)
        assert.ok(window(2.0, .15) > .0004)
        assert.ok(window(3.0, .1) > .00005)
        if (velocity < .70) {
          const drop = (a, b) => 20 * Math.log10(window(a, .05) / window(b, .05))
          assert.ok(drop(.02, .30) >= 9 && drop(.02, .30) <= 18, `early decay at ${hz} Hz (${drop(.02, .30).toFixed(1)} dB)`)
          assert.ok(drop(.6, 2.6) >= 16 && drop(.6, 2.6) <= 32, `late exponential decay at ${hz} Hz (${drop(.6, 2.6).toFixed(1)} dB)`)
        }
        if (hz === 261.63) {
          const brightness = t => window(t, .04, true) / window(t, .04)
          assert.ok(brightness(.0001) > brightness(.35) && brightness(.35) > brightness(3.8))
          const hits = []
          for (let j = 10; j < 189; j++) {
            const t = j * .005
            if (t - (hits.at(-1) ?? 0) > .055 && window(t, .005, true) > 1.35 * window(t - .01, .005, true)) hits.push(t)
          }
          if (velocity < .70) assert.equal(hits.length, 0)
          else if (velocity < .995) {
            assert.ok(hits.length >= 4, `70–99% velocity must produce diminishing rebounds (got ${hits.length})`)
            // Later diminishing roll energy must drop substantially compared to early roll energy
            assert.ok(window(1.2, .12) < window(.2, .12) * .45, '70–99% Marxophone roll must exponentially decay')
          } else {
            assert.ok(hits.length >= 10)
            const rate = (hits.length - 1) / (hits.at(-1) - hits[0])
            assert.ok(rate >= 11 && rate <= 14)
          }
        }
      }
    }
  }
})

// Hann-windowed projection isolates a string mode from the short broadband contact.
function marxMode(pcm, sr, hz, t, seconds = .03) {
  const start = Math.round(t * sr), n = Math.round(seconds * sr)
  let re = 0, im = 0
  for (let j = 0; j < n; j++) {
    const x = pcm[start + j] * (1 - Math.cos(2 * Math.PI * j / n))
    const angle = 2 * Math.PI * hz * j / sr
    re += x * Math.cos(angle)
    im -= x * Math.sin(angle)
  }
  return 2 * Math.hypot(re, im) / n
}

test('Marxophone sustains dispersive treble and slow upper-partial beats', () => {
  const spec = SYNTH_INSTRUMENTS.find(item => item.id === 'xen-marxophone').pluckModel
  for (const sr of [44100, 48000]) {
    const { pcm, nominalHz: f } = getPluckWaveguide(sr, 440, .55, spec)
    // Stiffness raises H10 above 4400 Hz. A pure harmonic or a short hammer tick cannot pass.
    for (const t of [1.5, 4.5]) {
      const wire = marxMode(pcm, sr, 4412.5, t, .15)
      assert.ok(wire > .06 * marxMode(pcm, sr, f, t, .15))
      assert.ok(wire > 10 * marxMode(pcm, sr, 10 * f, t, .15))
    }
    const ratios = Array.from({ length: 32 }, (_, i) => {
      const t = 2 + .1 * i
      return marxMode(pcm, sr, 2 * f, t) / marxMode(pcm, sr, f, t)
    })
    const peaks = ratios.filter((x, i) => x > ratios[i - 1] && x > ratios[i + 1])
    assert.ok(peaks.length >= 2 && Math.max(...ratios) > 1.25 * Math.min(...ratios))
  }
})

test('Marxophone key-up skips later hammer strikes and resumes the same tail mid-export', () => {
  for (const sr of [44100, 48000]) {
    const ctx = mockAudioContext(sr)
    const hz = 261.63
    const voice = (duration, elapsed = 0) => {
      const { sources } = scheduleSynthVoice(ctx, {}, hz, 1.0, 0, duration, 'xen-marxophone', elapsed)
      assert.equal(sources.length, 1)
      return sources[0]
    }
    const short = voice(.12), long = voice(2.5)
    const rate = short.playbackRate.value, f = hz / rate
    const tail = short.buffer.getChannelData(0), roll = long.buffer.getChannelData(0)
    assert.ok(short.stopTime > 6 && short.offset === 0)
    // Compare every sample up to the first omitted strike, including the second hit.
    const firstDifference = tail.findIndex((x, i) => x !== roll[i]) / sr
    assert.ok(firstDifference > .15 && firstDifference < .16)
    assert.equal(voice(.10).buffer, short.buffer)
    for (const elapsed of [.04, .12, .14, 1.4, 5.9]) {
      const resumed = voice(.12, elapsed)
      assert.equal(resumed.buffer, short.buffer)
      assert.equal(resumed.startTime, 0)
      assert.ok(Math.abs(resumed.offset - elapsed * rate) < 1e-9)
      assert.ok(Math.abs((resumed.offset / rate - elapsed) * hz) < 1e-8)
    }
    // The released string continues to lose energy while every held rebound
    // restores H1 and H2, even after the old fixed 24-hit buffer would run out.
    let t = 0
    for (let k = 1; k <= 28; k++) {
      t += .076 + .008 * (1 - Math.exp(-k / 9)) + .0012 * Math.sin(k * 1.73)
      for (const h of [1, 2]) {
        const change = pcm => marxMode(pcm, sr, f * h, t + .003) / marxMode(pcm, sr, f * h, t - .032)
        assert.ok(change(roll) > 1.05, `missing H${h} energy on rebound ${k}`)
        if (k === 1) assert.ok(change(tail) > 1.05)
        else assert.ok(change(tail) < 1.04, `extra H${h} excitation after key-up`)
      }
    }
  }
})

test('Marxophone offline roll reconstructs identical samples across a late key-up without allocating the whole note', () => {
  for (const sr of [44100, 48000]) {
    const section = elapsed => {
      const ctx = { ...mockAudioContext(sr), length: 2 * sr }
      const [src] = scheduleSynthVoice(ctx, {}, 261.63, 1.0, 0, 1200, 'xen-marxophone', elapsed).sources
      assert.ok(src.buffer.length < 10 * sr)
      return src
    }
    const a = section(1198.5), b = section(1199.55)
    const startA = Math.round((a.offset + 1.05 * a.playbackRate.value) * sr)
    const startB = Math.round(b.offset * sr)
    const count = Math.floor(.9 * sr * b.playbackRate.value)
    const overlap = src => src.buffer.getChannelData(0)
    const before = overlap(a).subarray(startA, startA + count)
    const after = overlap(b).subarray(startB, startB + count)
    assert.equal(before.length, count)
    assert.ok(before.some(x => Math.abs(x) > .1))
    assert.deepEqual(before, after)
  }
})

test('Xenharmonic solo, pluck and pad synths schedule cleanly at onset and mid-note without pitch detuning', () => {
  const solos = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-solo')
  const plucks = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-pluck')
  const pads = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-pad')
  const classics = SYNTH_INSTRUMENTS.filter(item => item.category === 'classic')
  assert.equal(solos.length, 3)
  assert.equal(plucks.length, 5)
  assert.equal(pads.length, 4)
  assert.equal(classics.length, 13)

  const ctx = mockAudioContext()
  const dest = { connect() {}, disconnect() {} }
  const targetHz = 440 * 7 / 4
  for (const preset of [...solos, ...plucks, ...pads]) {
    for (const elapsed of [0, .5]) {
      const beforeOsc = ctx.created.oscillators.length
      const beforeBuf = ctx.created.bufferSources.length
      const voice = scheduleSynthVoice(ctx, dest, targetHz, .8, 0, 2, preset.id, elapsed)
      assert.ok(voice.sources.length >= 1, `${preset.id} (elapsed=${elapsed}) should create audio sources`)
      assert.ok(voice.nodes.length >= 1)
      if (preset.harpsichordModel) {
        const sample = getHarpsichordWaveguide(ctx.sampleRate, targetHz, .8, preset.harpsichordModel)
        const spawnedBufs = ctx.created.bufferSources.slice(beforeBuf)
        assert.ok(spawnedBufs.some(src => Math.abs(src.playbackRate.value * sample.nominalHz - targetHz) < 1e-6),
          `${preset.id} waveguide must preserve exact 0.000-cent Xenharmonic Hz`)
      } else if (preset.pluckModel) {
        const sample = getPluckWaveguide(ctx.sampleRate, targetHz, .8, preset.pluckModel)
        const spawnedBufs = ctx.created.bufferSources.slice(beforeBuf)
        assert.ok(spawnedBufs.some(src => Math.abs(src.playbackRate.value * sample.nominalHz - targetHz) < 1e-6),
          `${preset.id} waveguide must preserve exact 0.000-cent Xenharmonic Hz`)
      } else {
        const spawned = ctx.created.oscillators.slice(beforeOsc)
        assert.ok(spawned.some(osc => Math.abs(osc.frequency.value - targetHz) < 1e-6), `${preset.id} must preserve exact Xenharmonic Hz`)
      }
    }
  }

  // Marxophone high-velocity spring-hammer rebound tremolo vs low-velocity clean single metallic strike
  const marx = plucks.find(item => item.id === 'xen-marxophone')
  const marxSoft = getPluckWaveguide(48000, 261.63, .55, marx.pluckModel)
  const marxMid = getPluckWaveguide(48000, 261.63, .82, marx.pluckModel)
  const marxHard = getPluckWaveguide(48000, 261.63, 1.0, marx.pluckModel)
  const rmsWindow = (pcm, t0, dur) => {
    const a = Math.floor(t0 * 48000), b = Math.min(pcm.length, Math.floor((t0 + dur) * 48000))
    let sum = 0
    for (let i = a; i < b; i++) sum += pcm[i] * pcm[i]
    return Math.sqrt(sum / Math.max(1, b - a))
  }
  const hfWindow = (pcm, t0, dur) => {
    const a = Math.max(1, Math.floor(t0 * 48000)), b = Math.min(pcm.length, Math.floor((t0 + dur) * 48000))
    let sum = 0
    for (let i = a; i < b; i++) { const d = pcm[i] - pcm[i - 1]; sum += d * d }
    return Math.sqrt(sum / Math.max(1, b - a))
  }
  let hardBounces = 0, softBounces = 0
  const envH = [], envS = []
  for (let t = .045; t < .95; t += .015) { envH.push(hfWindow(marxHard.pcm, t, .015)); envS.push(hfWindow(marxSoft.pcm, t, .015)) }
  for (let i = 3; i < envH.length - 1; i++) {
    const troughH = Math.min(envH[i - 1], envH[i - 2], envH[i - 3])
    const troughS = Math.min(envS[i - 1], envS[i - 2], envS[i - 3])
    if (envH[i] > troughH * 1.20 && envH[i] > envH[i - 1] && envH[i] >= envH[i + 1]) hardBounces++
    if (envS[i] > troughS * 1.20 && envS[i] > envS[i - 1] && envS[i] >= envS[i + 1]) softBounces++
  }
  assert.equal(softBounces, 0, 'Soft Marxophone strike should decay with dispersive metallic sustain without hammer rebounds')
  assert.ok(hardBounces >= 5, `High-velocity Marxophone must produce signature bare-metal spring-hammer rebound tremolo (got ${hardBounces} bounces)`)
  assert.ok(rmsWindow(marxSoft.pcm, 1.5, .2) > .006 && rmsWindow(marxSoft.pcm, 1.5, .2) < .025, 'Marxophone single strike must decay briskly into a resonant box tail')
  assert.ok(rmsWindow(marxMid.pcm, 1.5, .2) < rmsWindow(marxHard.pcm, 1.5, .2) * .55, '70–99% Marxophone diminishing roll must decay substantially below 100% continuous roll')
  assert.ok(rmsWindow(marxHard.pcm, 1.5, .2) > .04, '100% Marxophone rebound strike must maintain continuous lively metallic sustain')

  // Verify struck-string fundamental fullness (H1 must not be starved below H2/H6 like an unintegrated impulse train)
  const marxHMag = (pcm, k) => {
    const start = Math.floor(.15 * 48000), win = Math.floor(.35 * 48000)
    let best = 0
    for (let dc = -12; dc <= 24; dc += 3) {
      const hz = marxSoft.nominalHz * k * 2 ** (dc / 1200)
      let re = 0, im = 0
      for (let i = 0; i < win; i++) { const ph = 2 * Math.PI * hz * i / 48000; re += pcm[start + i] * Math.cos(ph); im -= pcm[start + i] * Math.sin(ph) }
      const m = 2 * Math.hypot(re, im) / win
      if (m > best) best = m
    }
    return best
  }
  const mH1 = marxHMag(marxSoft.pcm, 1), mH2 = marxHMag(marxSoft.pcm, 2), mH6 = marxHMag(marxSoft.pcm, 6)
  assert.ok(mH1 >= mH2 * .60 && mH1 > mH6 * 1.25, `Struck-steel Marxophone must have full fundamental H1 (${mH1.toFixed(3)}) dominating H6 (${mH6.toFixed(3)})`)

  // Sitar Jawari harmonic richness + living continuous Drone capability on held notes
  const sitar = plucks.find(item => item.id === 'xen-sitar')
  const sitarWg = getPluckWaveguide(48000, 146.83, .85, sitar.pluckModel)
  const hMag = (pcm, sr, hz, t0, dur) => {
    const a = Math.floor(t0 * sr), n = Math.floor(dur * sr)
    let re = 0, im = 0
    for (let i = 0; i < n; i++) { const ph = 2 * Math.PI * hz * i / sr; re += pcm[a + i] * Math.cos(ph); im -= pcm[a + i] * Math.sin(ph) }
    return (2 * Math.hypot(re, im)) / n
  }
  const f1 = hMag(sitarWg.pcm, 48000, sitarWg.nominalHz, .20, .25)
  let richOvertones = 0
  for (let k = 2; k <= 18; k++) if (hMag(sitarWg.pcm, 48000, sitarWg.nominalHz * k, .20, .25) > f1 * .06) richOvertones++
  assert.ok(richOvertones >= 10, `Sitar Jawari must produce dense overtone cascade (got ${richOvertones}/17)`)
  const sitarBeforeOsc = ctx.created.oscillators.length
  const sitarDroneVoice = scheduleSynthVoice(ctx, dest, 146.83, .85, 0, 8, 'xen-sitar', 0)
  const sitarSpawnedOsc = ctx.created.oscillators.slice(sitarBeforeOsc)
  assert.ok(sitarSpawnedOsc.some(osc => Math.abs(osc.frequency.value - 146.83) < 1e-6), 'Held Sitar note must spawn 0-cent locked Jawari Drone bed')
  assert.ok(sitarDroneVoice.sources.length >= 4, 'Held Sitar Drone should include pluck waveguide + living drone oscillator + breath LFOs')
})

test('4-band parametric EQ analytical response matches low-cut, shelves, mid peak and bypass', () => {
  const flat = eqSettings({})
  assert.ok(Math.abs(eqResponseDb(flat, 1000)) < 1e-6)

  const shaped = eqSettings({ eq: { enabled: true, lowCut: 160, highCut: 4000, low: 6, lowFreq: 160, mid: -6, midFreq: 1000, midQ: 2, high: 4, highFreq: 6000 } })
  assert.ok(eqResponseDb(shaped, 30) < -18, 'HPF at 160 Hz must attenuate 30 Hz strongly')
  assert.ok(Math.abs(eqResponseDb(shaped, 1000) - (-6)) < 1.2, 'Mid peaking cut at 1 kHz should be near -6 dB')
  assert.ok(eqResponseDb(shaped, 16000) < -15, 'LPF at 4 kHz must attenuate 16 kHz strongly')

  const shelfOnly = eqSettings({ eq: { enabled: true, lowCut: 20, highCut: 20000, low: 0, lowFreq: 160, mid: 0, midFreq: 1000, midQ: 1, high: 4, highFreq: 6000 } })
  assert.ok(eqResponseDb(shelfOnly, 14000) > 2.5, 'High shelf boost should raise 14 kHz when LPF is off')

  const bypassed = { ...shaped, enabled: false }
  assert.equal(eqResponseDb(bypassed, 30), 0)
  assert.equal(eqResponseDb(bypassed, 1000), 0)
  assert.equal(eqResponseDb(bypassed, 16000), 0)
})

test('Studio FX rack, BPM-synced delay, multi-space reverb and master bus round-trip and build Web Audio graph', () => {
  const track = makeTrack(0)
  FX_PRESETS.find(preset => preset.id === 'air-shimmer').apply(track)
  const raw = {
    version: 2, bpm: 150, signature: '4/4', snap: .25, bars: 8,
    master: { volume: .92, limiterEnabled: true, limiterThreshold: -8 },
    tracks: [track]
  }
  const restored = deserializeProject(serializeProject(sanitizeProject(raw)))
  const [rTrack] = restored.tracks
  assert.equal(rTrack.eq.lowCut, 110)
  assert.equal(rTrack.eq.high, 4)
  assert.equal(rTrack.delay.enabled, true)
  assert.equal(rTrack.delay.division, '1/4')
  assert.equal(rTrack.reverb.space, 'air')
  assert.equal(rTrack.reverb.decay, 4.5)
  assert.deepEqual(masterSettings(restored), { volume: .92, limiterEnabled: true, limiterThreshold: -8 })

  // At 150 BPM, 1/4 beat = 0.4s; at 40 BPM, 1/2 beat = 3.0s
  assert.ok(Math.abs(delayTimeSeconds(rTrack.delay, 150) - .4) < 1e-6)
  assert.ok(Math.abs(delayTimeSeconds({ ...rTrack.delay, division: '1/2' }, 40) - 3.0) < 1e-6)
  assert.ok(trackTailSeconds(rTrack, 150) >= 4.5)

  // High-feedback slow-BPM delay keeps full audible tail beyond 8s
  const longDelayTrack = {
    delay: { enabled: true, sync: true, division: '1/2', timeMs: 1000, feedback: .82, damping: 6000, pingPong: false, mix: .75 },
    reverb: { enabled: false, space: 'chamber', preDelay: 0, damping: 5600, mix: 0, decay: 1.6 }
  }
  assert.ok(trackTailSeconds(longDelayTrack, 60) > 10, 'High-feedback 60 BPM 1/2 delay must keep tail past 10s')

  const ctx = mockAudioContext()
  const dest = { connect() {}, disconnect() {} }
  const bus = createTrackBus(ctx, dest, rTrack, 150)
  assert.ok(bus.nodes.length >= 20)
  assert.ok(bus.convolver.buffer, 'Active reverb must generate space impulse')
  // Non-ping-pong stereo delay must feed both L and R delay lines
  updateTrackBus(ctx, bus, { ...rTrack, delay: { ...rTrack.delay, pingPong: false } }, false, 150)
  assert.equal(bus.delayRightIn.gain.value, 1)
  updateTrackBus(ctx, bus, { ...rTrack, delay: { ...rTrack.delay, pingPong: true } }, false, 150)
  assert.equal(bus.delayRightIn.gain.value, 0)
  assert.ok(FX_PRESETS.length >= 16, 'Mixer should offer a rich curated preset library')
  for (const preset of FX_PRESETS) {
    preset.apply(rTrack)
    assert.ok(rTrack.eq.highCut >= 1200 && rTrack.eq.highCut <= 20000, `${preset.id} highCut in valid range`)
    updateTrackBus(ctx, bus, rTrack, false, 150)
  }

  // FM phase accumulation matches high-resolution numerical integration to < 0.01 deg
  const fmPreset = SYNTH_INSTRUMENTS.find(item => item.id === 'xen-fm-solo')
  for (const preset of SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-solo' || item.category === 'xen-pad')) {
    assert.ok(preset.attack <= .025, `${preset.id} attack should stay fast (<= 25ms), got ${preset.attack}s`)
  }
  const f0 = 73.251, dur = 30, elapsed = 10
  const analytic = fmAccumulatedPhaseRad(f0, fmPreset.fm, dur, elapsed)
  const tA = Math.min(fmPreset.fm.attack, dur), tD = fmPreset.fm.decay
  const peakDev = f0 * fmPreset.fm.indexPeak, susDev = f0 * fmPreset.fm.indexSustain
  const k = Math.log(peakDev / susDev) / tD
  const integrate = (a, b, n, devFn) => {
    const h = (b - a) / n
    let sum = 0
    for (let i = 0; i < n; i++) {
      const t = a + (i + .5) * h
      sum += devFn(t) * Math.sin(2 * Math.PI * f0 * fmPreset.fm.ratio * t) * h
    }
    return sum
  }
  const num = integrate(0, tA, 2000, t => .001 + (peakDev - .001) * (t / tA))
    + integrate(tA, tA + tD, 10000, t => peakDev * Math.exp(-k * (t - tA)))
    + integrate(tA + tD, elapsed, 120000, () => susDev)
  const errRad = Math.abs(analytic - 2 * Math.PI * num)
  assert.ok(errRad < 5e-4, `FM analytic phase error too large: ${errRad} rad`)
})

test('Xenharmonic wind synths (including Aulos) keep exact pitch with formant/amplitude vibrato, empty-sampler is silent, and FFT peaks resolve accurately', () => {
  const winds = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-wind')
  assert.equal(winds.length, 5)
  const aulos = winds.find(item => item.id === 'xen-aulos')
  assert.ok(aulos, 'xen-aulos preset must exist')
  assert.ok(aulos.aulosWaveguide && aulos.aulosWaveguide.venturiAlpha > 0 && aulos.aulosWaveguide.woodBodyWet > 0)
  assert.ok(aulos.aulosWaveguide.breathVibrato.delay > 0 && aulos.aulosWaveguide.breathVibrato.ampDepth > 0)

  const ctx = mockAudioContext()
  const dest = { connect() {}, disconnect() {} }
  const lowHz = 110 * 5 / 4 // Low register test for Aulos Polychronopoulos (2021) waveguide
  const wgSample = getPolychronopoulosAulosWaveguide(ctx.sampleRate, lowHz, .85, aulos.aulosWaveguide)
  assert.ok(wgSample.loopEndSec > wgSample.loopStartSec + .1)
  assert.ok(wgSample.exactLoopHz > 100 && wgSample.exactLoopHz < 200)

  for (const preset of winds) {
    for (const elapsed of [0, .5]) {
      const beforeOsc = ctx.created.oscillators.length
      const beforeBuf = ctx.created.bufferSources.length
      const voice = scheduleSynthVoice(ctx, dest, lowHz, .85, 0, 2.5, preset.id, elapsed)
      assert.ok(voice.sources.length >= 2, `${preset.id} (elapsed=${elapsed}) should synthesize wind sources + modulation`)
      if (preset.aulosWaveguide) {
        const spawnedBufs = ctx.created.bufferSources.slice(beforeBuf)
        assert.ok(spawnedBufs.some(src => src.loop && Math.abs(src.playbackRate.value * wgSample.exactLoopHz - lowHz) < 1e-6),
          `${preset.id} waveguide must calibrate playbackRate to 0.000-cent pure intonation`)
      } else {
        const spawned = ctx.created.oscillators.slice(beforeOsc)
        assert.ok(spawned.some(osc => Math.abs(osc.frequency.value - lowHz) < 1e-6), `${preset.id} must lock exact Hz with 0-cent pitch drift`)
      }
    }
  }

  // Empty sampler reference track is strictly silent
  const silentVoice = scheduleSynthVoice(ctx, dest, 440, .85, 0, 1, 'empty-sampler', 0)
  assert.equal(silentVoice.sources.length, 0)
  assert.equal(silentVoice.nodes.length, 0)

  // Headless FFT spectrum peak extractor
  const fftSize = 2048, sampleRate = 48000, binHz = sampleRate / fftSize
  const bins = new Float32Array(fftSize / 2).fill(-96)
  const targetBin = Math.round(440 / binHz)
  bins[targetBin - 1] = -24
  bins[targetBin] = -6
  bins[targetBin + 1] = -22
  const peaks = extractSpectrumPeaks(bins, sampleRate, fftSize, 4)
  assert.equal(peaks.length, 1)
  assert.ok(Math.abs(peaks[0].frequency - 440) < binHz, `expected peak near 440 Hz, got ${peaks[0].frequency}`)
  assert.equal(peaks[0].db, -6)
})

test('Polychronopoulos Aulos waveguide locks onto fundamental without overblowing or popping across C4, F4, all registers and sample rates', () => {
  const aulos = SYNTH_INSTRUMENTS.find(item => item.id === 'xen-aulos')
  const testNotes = [
    ['A1', 55],
    ['A2', 110],
    ['C4', 261.625565],
    ['D4', 293.664768],
    ['F4', 349.228231],
    ['G4', 391.995436],
    ['A4', 440],
    ['C5', 523.251131],
    ['F5', 698.456463],
    ['A5', 880],
    ['E6', 1318.510228]
  ]
  const harmonicMag = (pcm, start, end, sr, hz) => {
    const n = end - start
    let re = 0, im = 0
    for (let i = 0; i < n; i++) {
      const ph = (2 * Math.PI * hz * i) / sr
      re += pcm[start + i] * Math.cos(ph)
      im -= pcm[start + i] * Math.sin(ph)
    }
    return (2 * Math.hypot(re, im)) / Math.max(1, n)
  }

  for (const sr of [44100, 48000]) {
    for (const [label, freq] of testNotes) {
      for (const vel of [.35, .68, .95]) {
        const zoneIdx = Math.round(6 * Math.log2(Math.max(52, Math.min(1660, freq)) / 55))
        const nominalHz = 55 * 2 ** (zoneIdx / 6)
        const sample = getPolychronopoulosAulosWaveguide(sr, freq, vel, aulos.aulosWaveguide)
        const { pcm, exactLoopHz, loopStartSec, loopEndSec } = sample
        const loopStart = Math.round(loopStartSec * sr)
        const loopEnd = Math.round(loopEndSec * sr)
        const tag = `${label} (${freq.toFixed(1)}Hz @ ${sr}Hz, vel=${vel})`

        // 1) Loop pitch stays strictly near fundamental nominalHz (never 0.74x subharmonic or 3x twelfth overblow)
        const ratio = exactLoopHz / nominalHz
        assert.ok(ratio > .90 && ratio < 1.12, `${tag}: exactLoopHz/nominalHz out of fundamental bounds (${ratio.toFixed(4)})`)

        // 2) Fundamental H1 is strong and dominates 3rd harmonic H3 (no 12th overblowing)
        const h1 = harmonicMag(pcm, loopStart, loopEnd, sr, exactLoopHz)
        const h3 = harmonicMag(pcm, loopStart, loopEnd, sr, exactLoopHz * 3)
        assert.ok(h1 > .18, `${tag}: weak fundamental H1=${h1.toFixed(3)}`)
        assert.ok(h3 / h1 < 1.05, `${tag}: 3rd harmonic overblow detected (H3/H1=${(h3 / h1).toFixed(3)})`)

        // 3) No clipping or transient attack bifurcation pop
        let attackPeak = 0, steadyPeak = 0, maxStep = 0
        for (let i = 0; i < pcm.length; i++) {
          const a = Math.abs(pcm[i])
          if (i < loopStart) { if (a > attackPeak) attackPeak = a }
          else if (a > steadyPeak) steadyPeak = a
          if (i > 0) {
            const d = Math.abs(pcm[i] - pcm[i - 1])
            if (d > maxStep) maxStep = d
          }
        }
        assert.ok(Math.max(attackPeak, steadyPeak) <= .91, `${tag}: PCM peak exceeded ceiling (${Math.max(attackPeak, steadyPeak).toFixed(3)})`)
        assert.ok(attackPeak <= steadyPeak * 1.18, `${tag}: attack transient pop spike (${attackPeak.toFixed(3)} vs steady ${steadyPeak.toFixed(3)})`)

        // 4) Loop wrap seam is smooth (no click/pop on loop repeat)
        const seamStep = Math.abs(pcm[loopEnd - 1] - pcm[loopStart])
        assert.ok(seamStep <= Math.max(.02, maxStep * 1.15), `${tag}: loop seam click (${seamStep.toFixed(4)} vs maxStep ${maxStep.toFixed(4)})`)
      }
    }
  }
})

test('consecutive touching notes play legato without any gap while written gaps play detached', () => {
  // 1) Articulation graph: touching melodic notes, tied same-pitch notes, gapped staccato notes, and drone counterpoint
  const phrase = computeNoteArticulations([
    { frequency: 261.6256, startSec: 0, endSec: .5 },     // 0: C4 -> D4 (touching, different pitch)
    { frequency: 293.6648, startSec: .5, endSec: 1.0 },   // 1: D4 -> D4 (touching, same pitch)
    { frequency: 293.6648, startSec: 1.0, endSec: 1.35 }, // 2: D4 -> gap (.15s) -> E4
    { frequency: 329.6276, startSec: 1.5, endSec: 2.0 }   // 3: E4 after written gap
  ])
  assert.equal(Boolean(phrase[0].legatoIn), false)
  assert.equal(phrase[0].legatoOut, true)
  assert.equal(phrase[0].samePitchOut, false)

  assert.equal(phrase[1].legatoIn, true)
  assert.equal(phrase[1].legatoOut, true)
  assert.equal(phrase[1].samePitchOut, true)
  assert.equal(phrase[1].samePitchElapsedSec, undefined)
  assert.ok(Math.abs(phrase[1].slurElapsedSec - .5) < 1e-6)

  assert.equal(phrase[2].legatoIn, true)
  assert.equal(Boolean(phrase[2].legatoOut), false)
  assert.ok(Math.abs(phrase[2].samePitchElapsedSec - .5) < 1e-6)
  assert.equal(phrase[2].samePitchFromAttack, false)
  assert.ok(Math.abs(phrase[2].slurElapsedSec - 1.0) < 1e-6)
  assert.ok(Math.abs(phrase[2].gapAfterSec - .15) < 1e-6)

  assert.equal(Boolean(phrase[3].legatoIn), false, 'Note after written 150ms gap must re-tongue (not legatoIn)')
  assert.equal(Boolean(phrase[3].legatoOut), false)

  // Held bass drone C2 (0..2.0s) must NOT falsely trigger legatoIn on gapped upper melody notes
  const poly = computeNoteArticulations([
    { frequency: 65.4064, startSec: 0, endSec: 2.0 },
    { frequency: 391.9954, startSec: 0, endSec: .4 },
    { frequency: 440, startSec: .6, endSec: 1.0 }
  ])
  assert.equal(Boolean(poly[0].legatoOut), false)
  assert.equal(Boolean(poly[1].legatoOut), false)
  assert.ok(Math.abs(poly[1].gapAfterSec - .2) < 1e-6)
  assert.equal(Boolean(poly[2].legatoIn), false, 'Long drone must not suppress attack after upper-voice rest')

  // 2) Aulos waveguide & flute synthesis verification: legato skips 30ms startup silence and suppresses breath spit transient
  const recordingContext = (sampleRate = 48000) => {
    const bufferStarts = []
    const gainEvents = []
    const mkParam = (events) => ({
      value: 0,
      cancelScheduledValues() {},
      setValueAtTime: (v, t) => events.push(['set', v, t]),
      linearRampToValueAtTime: (v, t) => events.push(['lin', v, t]),
      exponentialRampToValueAtTime: (v, t) => events.push(['exp', v, t]),
      setTargetAtTime() {}
    })
    const node = () => ({ connect() {}, disconnect() {} })
    return {
      sampleRate, currentTime: 0, bufferStarts, gainEvents,
      createGain: () => {
        const events = []
        gainEvents.push(events)
        return { ...node(), gain: mkParam(events) }
      },
      createStereoPanner: () => ({ ...node(), pan: mkParam([]) }),
      createBiquadFilter: () => ({ ...node(), type: 'lowpass', frequency: mkParam([]), Q: mkParam([]), gain: mkParam([]), detune: mkParam([]) }),
      createConvolver: () => ({ ...node(), buffer: null, normalize: true }),
      createChannelMerger: () => node(),
      createDelay: () => ({ ...node(), delayTime: mkParam([]) }),
      createPeriodicWave: (real, imag) => ({ real, imag }),
      createBuffer: (channels, length, rate) => {
        const data = Array.from({ length: channels }, () => new Float32Array(length))
        return { numberOfChannels: channels, length, sampleRate: rate, duration: length / rate, getChannelData: ch => data[ch] }
      },
      createBufferSource: () => ({
        ...node(), buffer: null, loop: false, loopStart: 0, loopEnd: 0, playbackRate: mkParam([]),
        start(when, offset = 0, dur) { bufferStarts.push({ when, offset, dur, loop: this.loop, loopStart: this.loopStart, loopEnd: this.loopEnd, buffer: this.buffer, rate: this.playbackRate.value }) },
        stop() {}
      }),
      createOscillator: () => ({ ...node(), type: 'sine', frequency: mkParam([]), detune: mkParam([]), setPeriodicWave() {}, start() {}, stop() {} })
    }
  }

  const evalEnvelope = (events, t) => {
    if (!events.length) return 0
    if (t <= events[0][2]) return events[0][1]
    let val = events[0][1], prevT = events[0][2]
    for (let i = 1; i < events.length; i++) {
      const [kind, target, time] = events[i]
      if (t < time) {
        const u = time > prevT ? (t - prevT) / (time - prevT) : 1
        if (kind === 'lin') return val + (target - val) * u
        if (kind === 'exp') return val * (target / Math.max(1e-6, val)) ** u
        return val
      }
      val = target
      prevT = time
    }
    return val
  }

  // Compare consecutive Aulos notes (0..0.5s, 0.5..1.0s) vs gapped Aulos notes (0..0.42s, 0.5..1.0s)
  const ctxLegato = recordingContext()
  const dest = { connect() {}, disconnect() {} }
  scheduleSynthVoice(ctxLegato, dest, 261.6256, .85, 0, .5, 'xen-aulos', 0, phrase[0])
  const env1 = ctxLegato.gainEvents[0]
  const src1 = ctxLegato.bufferStarts[0]
  const gBefore2 = ctxLegato.gainEvents.length, bBefore2 = ctxLegato.bufferStarts.length
  scheduleSynthVoice(ctxLegato, dest, 293.6648, .85, .5, .5, 'xen-aulos', 0, phrase[1])
  const env2 = ctxLegato.gainEvents[gBefore2]
  const src2 = ctxLegato.bufferStarts[bBefore2]

  assert.equal(src1.offset, 0, 'First note must start at offset 0 for natural breath attack')
  assert.ok(src2.offset >= src2.loopStart - 1e-6 && src2.offset < src2.loopEnd,
    `Consecutive legato Aulos note must jump directly into steady-state pressurized loop (${src2.offset} vs [${src2.loopStart}, ${src2.loopEnd}))`)

  // Verify summed short-time acoustic RMS across the t=0.50s legato transition has ZERO dropout gap
  const sr = 48000
  const sampleBuf = (src, tRel) => {
    if (tRel < 0) return 0
    const ch = src.buffer.getChannelData(0)
    let posSec = src.offset + tRel * src.rate
    if (posSec >= src.loopEnd) {
      const span = src.loopEnd - src.loopStart
      posSec = src.loopStart + ((posSec - src.loopStart) % span)
    }
    const idx = Math.min(ch.length - 1, Math.max(0, Math.floor(posSec * sr)))
    return ch[idx]
  }
  const windowRms = (tCenter, winSec = .012) => {
    const n = Math.floor(winSec * sr)
    let sumSq = 0
    for (let i = 0; i < n; i++) {
      const t = tCenter - .5 * winSec + (i / sr)
      const y1 = evalEnvelope(env1, t) * sampleBuf(src1, t)
      const y2 = t >= .5 ? evalEnvelope(env2, t) * sampleBuf(src2, t - .5) : 0
      const y = y1 + y2
      sumSq += y * y
    }
    return Math.sqrt(sumSq / n)
  }
  const steadyRms = windowRms(.38)
  for (let t = .48; t <= .54; t += .004) {
    const r = windowRms(t)
    assert.ok(r >= steadyRms * .72, `Consecutive legato transition dipped at t=${t.toFixed(3)}s (rms=${r.toFixed(4)} vs steady=${steadyRms.toFixed(4)})`)
  }

  // Verify written 80ms gap (0..0.42s, rest 0.42..0.50s, 0.50..1.0s) genuinely drops to silence inside the gap!
  const gappedArt = computeNoteArticulations([
    { frequency: 261.6256, startSec: 0, endSec: .42 },
    { frequency: 293.6648, startSec: .50, endSec: 1.0 }
  ])
  const ctxStaccato = recordingContext()
  scheduleSynthVoice(ctxStaccato, dest, 261.6256, .85, 0, .42, 'xen-aulos', 0, gappedArt[0])
  const stacEnv1 = ctxStaccato.gainEvents[0]
  const sgBefore2 = ctxStaccato.gainEvents.length, sbBefore2 = ctxStaccato.bufferStarts.length
  scheduleSynthVoice(ctxStaccato, dest, 293.6648, .85, .50, .5, 'xen-aulos', 0, gappedArt[1])
  const stacEnv2 = ctxStaccato.gainEvents[sgBefore2]
  const stacSrc2 = ctxStaccato.bufferStarts[sbBefore2]
  assert.equal(stacSrc2.offset, 0, 'Note after written gap must re-tongue from offset 0')
  const gapGainAt49 = evalEnvelope(stacEnv1, .49) + evalEnvelope(stacEnv2, .49)
  assert.ok(gapGainAt49 < steadyRms * .02, `Written gap must decay cleanly into silence before next note (gain=${gapGainAt49})`)

  // Flute transient breath puff is triggered on detached attack, suppressed on legato slur
  const ctxFluteAttack = recordingContext()
  scheduleSynthVoice(ctxFluteAttack, dest, 440, .8, 0, .5, 'xen-flute', 0, gappedArt[1])
  assert.equal(ctxFluteAttack.bufferStarts.length, 1, 'Detached flute note should include transient breath noise')
  const ctxFluteSlur = recordingContext()
  scheduleSynthVoice(ctxFluteSlur, dest, 495, .8, .5, .5, 'xen-flute', 0, phrase[1])
  assert.equal(ctxFluteSlur.bufferStarts.length, 0, 'Legato slurred flute note must suppress re-tonguing transient')

  // AudioEngine.scheduleWindow merges touching notes into ONE continuous legato phrase voice, and breaks only at written gaps
  const engine = new AudioEngine()
  const track = makeTrack(0)
  track.instrument = { kind: 'synth', synthId: 'xen-aulos', name: 'Aulos', programIndex: 0 }
  track.notes = [
    { ...note(0, 1), trackId: track.id, frequency: 261.6256, velocity: .8 },
    { ...note(1, 1), trackId: track.id, frequency: 293.6648, velocity: .8 },
    { ...note(2.5, 1), trackId: track.id, frequency: 329.6276, velocity: .8 }
  ]
  const seen = []
  engine.noteOn = (_t, item, at, dur, art) => seen.push([item.id, at, dur, art?.phraseSteps?.length ?? 1, art?.gapAfterSec])
  const project = { bpm: 120, bars: 4, signature: '4/4', tracks: [track], metronome: false }
  engine.scheduleWindow(project, 0, 4, 0, true)
  assert.deepEqual(seen, [
    ['n0', 0, 1, 2, .25],
    ['n2.5', 1.25, .5, 1, undefined]
  ])

  // Full 7-note Maqam Bayati consecutive melody merges into ONE unbroken single-pipe Aulos voice with zero envelope dip
  const bayati = buildLegatoPhrases([
    { frequency: 293.66, startSec: 0, endSec: .25, velocity: .8 },
    { frequency: 261.63, startSec: .25, endSec: .50, velocity: .8 },
    { frequency: 293.66, startSec: .50, endSec: .75, velocity: .8 },
    { frequency: 392.00, startSec: .75, endSec: 1.25, velocity: .8 },
    { frequency: 349.23, startSec: 1.25, endSec: 1.75, velocity: .8 },
    { frequency: 320.00, startSec: 1.75, endSec: 2.00, velocity: .8 },
    { frequency: 293.66, startSec: 2.00, endSec: 4.00, velocity: .8 }
  ], 2 ** (7 / 12))
  assert.equal(bayati.length, 1, '7 consecutive notes within 7 semitones must play as ONE continuous unbroken Aulos pipe')
  assert.equal(bayati[0].articulation.phraseSteps.length, 7)
  const ctxBayati = recordingContext()
  scheduleSynthVoice(ctxBayati, dest, 293.66, .8, 0, 4.0, 'xen-aulos', 0, bayati[0].articulation)
  assert.equal(ctxBayati.bufferStarts.length, 1, 'Single continuous Aulos voice must create only ONE waveguide source')
  const bayatiEnv = ctxBayati.gainEvents[0]
  const refGain = evalEnvelope(bayatiEnv, .20)
  for (const t of [.25, .255, .50, .505, .75, .755, 1.25, 1.75, 2.00]) {
    assert.ok(evalEnvelope(bayatiEnv, t) >= refGain * .90, `Single-pipe legato must have zero envelope dip at t=${t}s`)
  }
})

test('Tonnetz dual chord-centroid lattice spells FJS nodes, maps P/L/R/rootX/rootY edges, supports custom generators and matches live frequencies', () => {
  const genX = parseGeneratorRatio('3/2')
  const genY = parseGeneratorRatio('5/4')
  assert.ok(genX && genY)
  assert.deepEqual(parseGeneratorRatio('2/1'), { numerator: 2, denominator: 1, label: '2/1' })
  assert.equal(parseGeneratorRatio('1/1'), null, 'Unison must be rejected as a lattice generator')

  const tonicHz = 261.625565
  const grid = buildTonnetzGrid({ iMin: -3, iMax: 3, jMin: -2, jMax: 2, tonicPitchClass: 0, tonicHz, genX, genY })

  // Verify FJS pitch spelling matches hand-drawn 3/2 (right) x 5/4 (up) lattice
  assert.equal(grid.nodeMap.get('0,0').displayName, 'C4')
  assert.equal(grid.nodeMap.get('1,0').displayName, 'G4')
  assert.equal(grid.nodeMap.get('-1,0').displayName, 'F3')
  assert.equal(grid.nodeMap.get('0,1').displayName, 'E4⁵')
  assert.equal(grid.nodeMap.get('-1,1').displayName, 'A3⁵')
  assert.equal(grid.nodeMap.get('1,1').displayName, 'B4⁵')
  assert.equal(grid.nodeMap.get('0,-1').displayName, 'A♭3⁵')
  assert.equal(grid.nodeMap.get('0,2').displayName, 'G♯4⁵')

  // Verify otonal (lower-left) and utonal (upper-right) triad centroids and labels
  const cMaj = grid.triadMap.get('O:0,0')
  const eMin = grid.triadMap.get('U:0,0')
  const aMin = grid.triadMap.get('U:-1,0')
  const cMin = grid.triadMap.get('U:0,-1')
  const gMaj = grid.triadMap.get('O:1,0')
  const eMaj = grid.triadMap.get('O:0,1')
  assert.equal(cMaj.label, 'C')
  assert.equal(eMin.label, 'em')
  assert.equal(aMin.label, 'am')
  assert.equal(cMin.label, 'cm')
  assert.equal(gMaj.label, 'G')
  assert.equal(eMaj.label, 'E')
  assert.ok(Math.abs(cMaj.cx - 1 / 3) < 1e-9 && Math.abs(cMaj.cy - 1 / 3) < 1e-9)
  assert.ok(Math.abs(eMin.cx - 2 / 3) < 1e-9 && Math.abs(eMin.cy - 2 / 3) < 1e-9)

  // Verify all 5 transformation edges radiating from C major and multiplicative × / ÷ direction tags
  const edgesFromC = grid.edges.filter(e => e.fromId === 'O:0,0')
  const byKind = Object.fromEntries(edgesFromC.map(e => [e.kind, grid.triadMap.get(e.toId).label]))
  assert.deepEqual(byKind, { P: 'cm', L: 'em', R: 'am', rootX: 'G', rootY: 'E' })
  const edgeToG = grid.edges.find(e => e.kind === 'rootX' && e.fromId === 'O:0,0' && e.toId === 'O:1,0')
  const edgeFromF = grid.edges.find(e => e.kind === 'rootX' && e.fromId === 'O:-1,0' && e.toId === 'O:0,0')
  const edgeToE = grid.edges.find(e => e.kind === 'rootY' && e.fromId === 'O:0,0' && e.toId === 'O:0,1')
  const edgeFromAb = grid.edges.find(e => e.kind === 'rootY' && e.fromId === 'O:0,-1' && e.toId === 'O:0,0')
  assert.equal(directedEdgeTag(edgeToG, 'O:0,0', genX, genY), '×3/2')
  assert.equal(directedEdgeTag(edgeFromF, 'O:0,0', genX, genY), '÷3/2')
  assert.equal(directedEdgeTag(edgeToE, 'O:0,0', genX, genY), '×5/4')
  assert.equal(directedEdgeTag(edgeFromAb, 'O:0,0', genX, genY), '÷5/4')

  // Verify swapped (5/4 x 3/2) and inverted (3/2 x 6/5) 5-limit orientations preserve true major/minor roots
  const swapped = buildTonnetzGrid({ iMin: -1, iMax: 2, jMin: -1, jMax: 2, tonicPitchClass: 0, tonicHz, genX: genY, genY: genX })
  assert.equal(swapped.triadMap.get('O:0,0').label, 'C')
  assert.equal(swapped.triadMap.get('U:0,0').label, 'em')
  const minorY = buildTonnetzGrid({ iMin: -1, iMax: 2, jMin: -1, jMax: 2, tonicPitchClass: 0, tonicHz, genX, genY: parseGeneratorRatio('6/5') })
  assert.equal(minorY.triadMap.get('O:0,0').label, 'cm')
  assert.equal(minorY.triadMap.get('U:0,0').label, 'E♭')

  // Generalized labels identify the generating pole.
  const sevenLimit = TONNETZ_PRESETS.find(p => p.id === '3x7')
  assert.ok(sevenLimit)
  const grid7 = buildTonnetzGrid({ iMin: -2, iMax: 2, jMin: -2, jMax: 2, tonicPitchClass: 0, tonicHz, genX: sevenLimit.x, genY: sevenLimit.y })
  assert.equal(grid7.nodeMap.get('0,1').displayName, 'B♭4⁷')
  assert.equal(grid7.triadMap.get('O:0,0').label, 'O·C')
  assert.equal(grid7.triadMap.get('U:0,0').label, 'U·F⁷')
  assert.equal(grid7.triadMap.get('O:0,0').harmonicRatio, '4:6:7')
  assert.equal(relationDisplayLabel('rootX', sevenLimit.x, sevenLimit.y), '×/÷ 3/2')
  assert.equal(relationDisplayLabel('rootY', sevenLimit.x, sevenLimit.y), '×/÷ 7/4')
  assert.equal(grid7.edges.filter(e => e.fromId === 'O:0,0').length, 5)

  // Verify live frequency matching highlights exact nodes and triads
  const hitMajor = matchFrequenciesOnTonnetz([tonicHz, tonicHz * 5 / 4, tonicHz * 3 / 2], tonicHz, grid.nodes, grid.triads)
  assert.ok(hitMajor.activeNodeKeys.has('0,0') && hitMajor.activeNodeKeys.has('0,1') && hitMajor.activeNodeKeys.has('1,0'))
  assert.ok(hitMajor.activeTriadIds.has('O:0,0'))
  const hitMinor = matchFrequenciesOnTonnetz([tonicHz * 5 / 4, tonicHz * 3 / 2, tonicHz * 15 / 8], tonicHz, grid.nodes, grid.triads)
  assert.ok(hitMinor.activeTriadIds.has('U:0,0'))
})

function lattice(x, y) {
  const genX = parseGeneratorRatio(x), genY = parseGeneratorRatio(y)
  const grid = buildTonnetzGrid({ iMin: -3, iMax: 4, jMin: -2, jMax: 3, tonicPitchClass: 0, tonicHz: 256, genX, genY })
  const step = (from, to) => tonnetzStep(grid.edges, from, to, genX, genY)
  return { ...grid, genX, genY, step, o: grid.triadMap.get('O:0,0'), u: grid.triadMap.get('U:0,0') }
}

test('Tonnetz five-limit roots, common intervals and transformations follow the pitches under axis permutations', () => {
  const normal = lattice('3/2', '5/4')
  assert.equal(normal.nodeMap.get('4,0').displayName, 'E6')
  assert.equal(normal.nodeMap.get('4,0').ratioText, '81/16')
  assert.equal(tonnetzChordName(normal.triadMap.get('O:0,1')), 'E⁵')
  assert.equal(tonnetzChordName(normal.u), 'e⁵m')
  assert.equal(tonnetzChordName(lattice('3/2', '7/4').triadMap.get('O:0,1')), 'O·B♭⁷')
  assert.equal(normal.nodeMap.get('0,1').ratioText, '5/4')
  assert.equal(normal.nodeMap.get('-2,0').displayName, 'B♭2')
  assert.equal(normal.nodeMap.get('-2,0').ratioText, '4/9')
  assert.equal(normal.triadMap.get('O:-1,0').label, 'F')
  assert.equal(normal.triadMap.get('O:0,-1').label, 'A♭')
  assert.equal(normal.step('O:0,0', 'U:-1,0'), 'R')
  assert.equal(normal.step('U:-1,0', 'O:-1,0'), 'L')
  assert.equal(normal.step('O:0,0', 'O:2,0'), null)
  for (const [x, y, o, u, roots, transforms] of [
    ['3/2', '5/4', 'C', 'em', ['0,0', '0,1'], ['cm', 'em', 'am']],
    ['5/4', '3/2', 'C', 'em', ['0,0', '1,0'], ['cm', 'em', 'am']],
    ['3/2', '6/5', 'cm', 'E♭', ['0,0', '0,1'], ['C', 'A♭', 'E♭']],
    ['6/5', '3/2', 'cm', 'E♭', ['0,0', '1,0'], ['C', 'A♭', 'E♭']],
    ['4/3', '5/3', 'F', 'dm', ['1,0', '1,1'], ['fm', 'am', 'dm']]
  ]) {
    const grid = lattice(x, y)
    assert.deepEqual([grid.o.label, grid.u.label], [o, u])
    assert.deepEqual([grid.o.rootKey, grid.u.rootKey], roots)
    for (const t of [grid.o, grid.u]) {
      const minor = t.label.endsWith('m')
      const inverted = x === '4/3'
      assert.equal(t.harmonicRatio, inverted ? (minor ? '12:15:20' : '3:4:5') : (minor ? '10:12:15' : '4:5:6'))
      assert.equal(t.kind, minor ? 'utonal' : 'otonal')
      assert.deepEqual(t.frequencies, t.vertices.map(v => v.frequency).sort((a, b) => a - b))
      const voicing = tonnetzVoicing(t)
      assert.equal(voicing.root, grid.nodeMap.get(t.rootKey).frequency)
      assert.deepEqual(voicing.children.map(c => c.ratio.direction),
        inverted ? (minor ? ['down', 'down'] : ['down', 'up']) : ['up', 'up'])
    }
    for (const [index, kind] of ['P', 'L', 'R'].entries()) {
      const edge = grid.edges.find(e => e.fromId === grid.o.id && e.kind === kind)
      assert.equal(grid.triadMap.get(edge.toId).label, transforms[index])
      assert.equal(grid.step(edge.toId, grid.o.id), kind)
    }
  }
})

test('O and reciprocal U use exact integers and opposite poles for both generator orders', () => {
  for (const [x, y, o, u, pole] of [
    ['3/2', '7/4', '4:6:7', '12:14:21', 'F⁷'],
    ['5/4', '7/4', '4:5:7', '20:28:35', 'D⁷'],
    ['3/2', '11/8', '8:11:12', '22:24:33', 'C¹¹'],
    ['5/4', '11/8', '8:10:11', '40:44:55', 'A¹¹'],
    ['7/4', '11/8', '8:11:14', '44:56:77', 'E♭¹¹'],
    ['3/2', '13/8', '8:12:13', '24:26:39', 'E♭¹³'],
    ['3/2', '11/4', '4:6:11', '12:22:33', 'C¹¹'],
    ['9/16', '14/6', '27:48:112', '27:63:112', 'F⁷']
  ]) {
    for (const grid of [lattice(x, y), lattice(y, x)]) {
      assert.equal(grid.o.label, 'O·C')
      assert.equal(grid.u.label, 'U·' + pole)
      for (const t of grid.triads) {
        const down = t.id.startsWith('U:')
        assert.equal(t.kind, down ? 'utonal' : 'otonal')
        assert.equal(t.rootKey, t.vertices[down ? 2 : 0].key)
        assert.equal(t.label, (down ? 'U·' : 'O·') + grid.nodeMap.get(t.rootKey).pitchClassName)
        assert.equal(t.harmonicRatio, down ? u : o)
        assert.ok(t.ratioSummary.startsWith(t.harmonicRatio))
      }
    }
  }
  assert.equal(lattice('3/2', '7/4').u.ratioSummary, '12:14:21  (4/7 : 2/3 : 1)')
  assert.equal(parseGeneratorRatio(' 18：24 ').label, '3/4')
  assert.equal(parseGeneratorRatio('20÷4').label, '5/1')
  for (const raw of ['0/2', '1/0', '3/-2', '2.5/4', '8/8', 'abc', '9007199254740992/1']) assert.equal(parseGeneratorRatio(raw), null)
  const large = lattice('100000003/100000000', '100000001/100000000')
  assert.equal(large.u.harmonicRatio, '10000000100000000:10000000300000000:10000000400000003')
})

test('All Tonnetz edges join exact centroids and describe their actual shared interval or directed translation', () => {
  assert.equal(new Set(TONNETZ_RELATION_STYLES.map(s => s.color)).size, 5)
  assert.equal(new Set(TONNETZ_RELATION_STYLES.map(s => s.dash.join(','))).size, 5)
  for (const { x, y } of [...TONNETZ_PRESETS, { x: { label: '9/8' }, y: { label: '7/6' } }]) {
    const grid = lattice(x.label, y.label)
    for (const edge of grid.edges) {
      const from = grid.triadMap.get(edge.fromId), to = grid.triadMap.get(edge.toId)
      const centroid = (t, axis) => t.vertices.reduce((sum, v) => sum + v[axis], 0) / 3
      assert.deepEqual([edge.x1, edge.y1, edge.x2, edge.y2], [centroid(from, 'i'), centroid(from, 'j'), centroid(to, 'i'), centroid(to, 'j')])
      const tip = relationTooltip(edge.kind, grid.genX, grid.genY)
      assert.ok(!tip.includes('+'))
      if (edge.kind.startsWith('root')) {
        const horizontal = edge.kind === 'rootX'
        const gen = horizontal ? x : y
        assert.deepEqual([to.i - from.i, to.j - from.j], horizontal ? [1, 0] : [0, 1])
        assert.equal(grid.step(from.id, to.id), '×' + gen.label)
        assert.equal(grid.step(to.id, from.id), '÷' + gen.label)
        assert.ok(tip.includes(horizontal ? '向右 ×' : '向上 ×'))
        assert.ok(tip.includes(horizontal ? '向左 ÷' : '向下 ÷'))
      } else {
        const shared = from.vertices.filter(v => to.vertices.includes(v))
        assert.equal(shared.length, 2)
        const [a, b] = shared
        const direction = a.j === b.j ? '水平' : a.i === b.i ? '竖直' : '对角'
        assert.ok(tip.includes(direction))
        const [n, d] = tip.match(/(\d+)\/(\d+)$/).slice(1).map(Number)
        const value = g => g.numerator / g.denominator
        const ratio = value(grid.genX) ** (a.i - b.i) * value(grid.genY) ** (a.j - b.j)
        assert.ok(Math.abs(n / d - Math.max(ratio, 1 / ratio)) < 1e-10)
        assert.equal(grid.step(from.id, to.id), edge.kind)
        assert.equal(grid.step(to.id, from.id), edge.kind)
      }
    }
    for (const t of grid.triads) {
      const [a, b, c] = t.harmonicRatio.split(':').map(Number)
      const [lo, mid, hi] = t.frequencies
      assert.ok(lo < mid && mid < hi)
      assert.ok(Math.abs(mid / lo - b / a) < 1e-10 && Math.abs(hi / lo - c / a) < 1e-10)
      const voicing = buildChordVoicing(t, grid.genX, grid.genY)
      assert.ok(voicing)
      assert.equal(voicing.rootNode.frequency, grid.nodeMap.get(t.rootKey).frequency)
      for (const { node, ratio } of voicing.links) {
        const mult = ratio.numerator / ratio.denominator
        assert.ok(Math.abs(node.frequency / voicing.rootNode.frequency - (ratio.direction === 'up' ? mult : 1 / mult)) < 1e-10)
      }
    }
  }
})

test('Tonnetz generators only cancel common factors, including inputs above the safe range', () => {
  for (const [numerator, denominator] of [[11, 4], [5, 2], [3, 1], [2, 1], [2, 3], [1, 8], [8, 1]]) {
    const label = numerator + '/' + denominator
    assert.deepEqual(parseGeneratorRatio(label), { numerator, denominator, label })
  }
  assert.equal(parseGeneratorRatio('11000000000000000000/4000000000000000000').label, '11/4')
})

const genX = parseGeneratorRatio('3/2'), genY = parseGeneratorRatio('5/4')
const c4 = { frequency: 256, step: 'C', accidental: 0, octave: 4 }
const gridOptions = { iMin: -2, iMax: 3, jMin: -2, jMax: 3, tonicPitchClass: 0, tonicHz: 256, genX, genY }

test('Tonnetz preserves absolute FJS octaves, signed cents, anchor labels and exact intervals', () => {
  const eleven = parseGeneratorRatio('11/4')
  assert.deepEqual(spellPrimeExponentsFromPitch(c4, new Map([[2, -2], [11, 1]])),
    { spelling: 'F', octave: 5, primeLimit: 11 })
  for (const [anchor, names] of [
    [c4, ['C4', 'G4', 'D5', 'F3', 'F5¹¹']],
    [{ ...c4, step: 'D', frequency: 293.664768 }, ['D4', 'A4', 'E5', 'G3', 'G5¹¹']],
    [{ ...c4, step: 'E', frequency: 320, label: 'E4⁵' }, ['E4⁵', 'B4', 'F♯5', 'A3', 'A5¹¹']]
  ]) {
    const grid = buildTonnetzGrid({ ...gridOptions, anchor, genY: eleven })
    const points = [['0,0', 1, 1], ['1,0', 3, 2], ['2,0', 9, 4], ['-1,0', 2, 3], ['0,1', 11, 4]]
    points.forEach(([key, n, d], k) => {
      const node = grid.nodeMap.get(key)
      assert.equal(node.displayName, names[k])
      assert.equal(node.spelling, names[k].split(/\d/)[0])
      assert.equal(node.octave, Number(names[k].match(/\d/)[0]))
      assert.equal(node.pitchClassName, names[k].replace(/\d/, ''))
      assert.equal(node.ratioText, n + '/' + d)
      assert.equal(node.exactRatio, n / d)
      assert.equal(node.reducedRatio, node.exactRatio)
      assert.equal(node.cents, 1200 * Math.log2(n / d))
      assert.equal(node.frequency, anchor.frequency * (n / d))
      assert.ok(node.audible)
      assert.deepEqual(node.ratioFromAnchor, n === d ? undefined : {
        numerator: Math.max(n, d), denominator: Math.min(n, d), direction: n > d ? 'up' : 'down'
      })
    })
    assert.equal(grid.triadMap.get('O:0,0').harmonicRatio, '4:6:11')
    assert.equal(grid.triadMap.get('U:0,0').harmonicRatio, '12:22:33')
    for (const t of grid.triads) checkVoicing(t, genX, eleven)
  }
  assert.equal(buildTonnetzNode(0, 0, 10, 116.54, genX, genY).displayName, 'B♭2')
  assert.equal(buildTonnetzNode(0, 0, 0, 256, genX, genY, { ...c4, step: 'B', accidental: -2 }).displayName, 'B♭♭4')
  assert.equal(buildTonnetzNode(0, -1, 0, 256, genX, parseGeneratorRatio('11/16')).ratioText, '16/11')
})

test('Tonnetz distinguishes display, safe-integer and audible bounds without moving voices', () => {
  const oct = parseGeneratorRatio('2/1')
  for (const [i, hz, audible] of [[-5, 256, true], [-6, 256, false], [1, 12000, true], [1, 12001, false], [1024, 256, false]]) {
    const node = buildTonnetzNode(i, 0, 0, hz, oct, genY)
    assert.equal(node.frequency, hz * 2 ** i)
    assert.equal(node.audible, audible)
  }
  const large = buildTonnetzNode(20, 0, 0, 256, genX, genY)
  assert.equal(large.ratioText, '2^-20·3^20')
  assert.deepEqual(large.ratioFromAnchor, { numerator: 3 ** 20, denominator: 2 ** 20, direction: 'up' })
  const far = previewCustomChordShape([[0, 0], [53, 0]], c4, oct, genY)
  assert.equal(far.harmonicRatio, '1:9007199254740992')
  assert.equal(far.audible, false)
  assert.equal(far.vertices[1].ratioFromAnchor, undefined)
  assert.equal(buildChordVoicing(far, oct, genY), null)
  const near = buildTonnetzNode(1024, 0, 0, 256, parseGeneratorRatio('1025/1024'), genY)
  assert.ok(Math.abs(near.exactRatio - (1025 / 1024) ** 1024) < 1e-14)
  assert.equal(buildTonnetzNode(1024, -1, 0, 256, oct, genX).exactRatio, (2 / 3) * 2 ** 1023 * 2)
  assert.equal(buildTonnetzNode(-1074, 0, 0, 256, oct, genX).exactRatio, Number.MIN_VALUE)
  const cancelled = buildTonnetzNode(100, 100, 0, 256, genX, parseGeneratorRatio('2/3'))
  assert.equal(cancelled.ratioText, '1/1')
  assert.equal(cancelled.ratioFromAnchor, undefined)
})

function checkVoicing(chord, x, y, parentKey) {
  const { rootNode, links } = buildChordVoicing(chord, x, y, parentKey)
  assert.equal(rootNode.key, parentKey ?? chord.rootKey)
  assert.equal(links.length, chord.vertices.length - 1)
  assert.deepEqual(new Set([rootNode, ...links.map(link => link.node)]), new Set(chord.vertices))
  for (const { node, fromKey, ratio } of links) {
    assert.equal(fromKey, rootNode.key)
    assert.notEqual(node.key, rootNode.key)
    const value = ratio.numerator / ratio.denominator
    assert.ok(value >= 1)
    assert.ok(Math.abs(rootNode.frequency * (ratio.direction === 'up' ? value : 1 / value) - node.frequency) < 1e-9)
  }
}

test('Tonnetz builtins use actual member frequencies, arithmetic centroids and counterclockwise hulls', () => {
  const defaults = buildTonnetzGrid(gridOptions)
  assert.deepEqual(defaults.chords, defaults.triads)
  assert.deepEqual([...new Set(defaults.chords.map(c => c.shapeId))], ['triad-o', 'triad-u'])
  const grid = buildTonnetzGrid({ ...gridOptions, shapes: BUILTIN_TONNETZ_CHORD_SHAPES })
  assert.equal(grid.chordMap.size, grid.chords.length)
  assert.deepEqual(grid.edges, defaults.edges)
  for (const [id, ratio, cx, cy, hull] of [
    ['O', '4:5:6', 1/3, 1/3, ['0,0', '1,0', '0,1']],
    ['U', '10:12:15', 2/3, 2/3, ['0,1', '1,0', '1,1']],
    ['maj7', '8:10:12:15', .5, .5, ['0,0', '1,0', '1,1', '0,1']],
    ['m7', '10:12:15:18', 1, .5, ['0,1', '1,0', '2,0', '1,1']],
    ['dom7', '20:25:30:36', .75, 0, ['0,0', '2,-1', '0,1']],
    ['mMaj7', '40:48:60:75', .75, 1, ['0,1', '1,0', '1,2']],
    ['add9', '4:5:6:9', .75, .25, ['0,0', '2,0', '0,1']]
  ]) {
    const chord = grid.chordMap.get(id + ':0,0')
    assert.equal(chord.harmonicRatio, ratio)
    assert.deepEqual([chord.cx, chord.cy], [cx, cy])
    assert.deepEqual(chord.polygonVertices.map(v => v.key), hull)
    assert.ok(chord.audible)
    const hit = matchFrequenciesOnTonnetz(chord.frequencies, 256, grid.nodes, grid.chords)
    assert.ok(hit.activeChordIds.has(chord.id))
  }
  for (const chord of grid.chords) {
    assert.deepEqual(chord.frequencies, chord.vertices.map(v => v.frequency).sort((a, b) => a - b))
    assert.equal(chord.audible, chord.vertices.every(v => v.audible))
    checkVoicing(chord, genX, genY)
    if (chord.vertices.includes(grid.nodeMap.get('0,0'))) checkVoicing(chord, genX, genY, '0,0')
  }
  const anchored = buildChordVoicing(grid.chordMap.get('maj7:-1,-1'), genX, genY, '0,0')
  assert.deepEqual(anchored.links.map(l => l.ratio.direction), ['down', 'down', 'down'])
})

test('Tonnetz custom shapes normalize translations, keep interior voices and support dyads', () => {
  const points = [[4, 5], [3, 4], [5, 6], [3, 6], [5, 4], [4, 4], [3, 4]]
  const offsets = normalizeCustomChordOffsets(points)
  assert.deepEqual(offsets, [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2], [2, 2]])
  assert.deepEqual(normalizeCustomChordOffsets([[0, 1], [1, 0]]), [[0, 0], [-1, 1]])
  assert.deepEqual(normalizeCustomChordOffsets([[2, 2], [2, 2]]), [])
  assert.equal(previewCustomChordShape([[2, 2]], c4, genX, genY), null)
  const preview = previewCustomChordShape(points, c4, genX, genY)
  const shapes = [
    { id: 'six', name: '六音', suffix: 'X', offsets, color: '#aaa', defaultVisible: false },
    { id: 'two', name: '双音', suffix: '', offsets: [[0, 0], [2, 0]], color: '#bbb', defaultVisible: true }
  ]
  const grid = buildTonnetzGrid({ ...gridOptions, shapes })
  assert.equal(grid.triads.length, 0)
  assert.equal(grid.edges.length, 0)
  for (const chord of [preview, grid.chordMap.get('six:0,0')]) {
    assert.equal(chord.harmonicRatio, '64:96:100:120:144:225')
    assert.deepEqual([chord.cx, chord.cy], [1, 5/6])
    assert.deepEqual(chord.polygonVertices.map(v => v.key), ['0,0', '2,0', '2,2', '0,2'])
    checkVoicing(chord, genX, genY, '1,1')
  }
  const dyad = grid.chordMap.get('two:-1,0')
  assert.equal(dyad.harmonicRatio, '4:9')
  assert.deepEqual(dyad.polygonVertices.map(v => v.key), ['-1,0', '1,0'])
  const hit = matchFrequenciesOnTonnetz(dyad.frequencies, 256, grid.nodes, grid.triads, 8, grid.chords)
  assert.deepEqual([...hit.activeChordIds], [dyad.id])
  assert.equal(hit.activeTriadIds.size, 0)
})

test('Tonnetz signed cents match only the sounding octave of a selected anchor', () => {
  const grid = buildTonnetzGrid({ ...gridOptions, genX: parseGeneratorRatio('2/1'), anchor: { ...c4, frequency: 261.625565 } })
  const match = values => matchFrequenciesOnTonnetz(values, 261.625565, grid.nodes, grid.chords)
  for (const i of [-1, 0, 1]) {
    const hit = match([261.625565 * 2 ** i, NaN, 0, Infinity])
    assert.deepEqual([...hit.activeNodeKeys], [i + ',0'])
    assert.equal(hit.activeChordIds.size, 0)
  }
  const hit = match(grid.triadMap.get('O:0,0').frequencies)
  assert.deepEqual([...hit.activeChordIds], ['O:0,0'])
  assert.deepEqual([...hit.activeTriadIds], ['O:0,0'])
})

test('Spectrum shows simple ratios within five cents, including octave boundaries', () => {
  for (const [n, d] of [[3, 2], [5, 4], [7, 4], [11, 8], [13, 8], [1, 1]]) {
    for (const cents of [-5, 0, 5]) {
      assert.equal(spectrumRatio(128 * n / d * 2 ** (cents / 1200), 256).label, n + '/' + d)
    }
    assert.equal(spectrumRatio(512 * n / d * 2 ** (5.01 / 1200), 256), undefined)
  }
})

test('Tools canvas follows select-then-write, selected-note 1/1 anchor, custom chord shapes, playback, scale changes and frozen analyser frames', t => {
  const labels = [], draws = [], elements = new Map()
  const ctx = new Proxy({
    measureText: text => ({ width: text.length * 8 }),
    fillText: text => labels.push(text),
    stroke() { draws.push(this.strokeStyle) },
    createLinearGradient: () => ({ addColorStop() {} })
  }, { get: (obj, key) => obj[key] ?? (() => {}) })
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      classList: { toggle() {}, add() {}, remove() {} }, style: {}, dataset: {}, value: '', disabled: false,
      setAttribute() {}, setPointerCapture() {},
      addEventListener(name, handler) { this[name] = handler },
      querySelector: element, querySelectorAll: () => [],
      getContext: () => ctx, getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 })
    })
    return elements.get(id)
  }
  const oldDocument = global.document, oldWindow = global.window
  const oldRaf = global.requestAnimationFrame, oldCancelRaf = global.cancelAnimationFrame
  t.after(() => {
    global.document = oldDocument
    global.window = oldWindow
    global.requestAnimationFrame = oldRaf
    global.cancelAnimationFrame = oldCancelRaf
  })
  global.document = { getElementById: element, querySelectorAll: () => [] }
  global.window = Object.assign(element('window'), { innerWidth: 1280, innerHeight: 800 })
  global.requestAnimationFrame = () => 1
  global.cancelAnimationFrame = () => {}
  const project = {
    pitchTonic: 0, referenceHz: 256, pitchMode: 'ionian', jiPreset: 'ptolemy', signature: '4/4',
    scaleDefinitions: [{ kind: 'scale', bar: 2, nodes: [{ id: 'root' }] }],
    tracks: []
  }
  const bins = new Float32Array(1024).fill(-60)
  let reads = 0, sounding = [], played, writtenNote, writtenChord
  let selectedAnchor = null
  const audio = { playing: false, readMasterSpectrum() {
    reads++
    return { bins, sampleRate: 48000, fftSize: 2048, peaks: [{ frequency: 320, db: -24 }] }
  } }
  const ui = new ToolsWindowController({
    getProject: () => project, getAudio: () => audio, getActiveTrackId: () => '',
    getSoundingFrequencies: () => sounding,
    getSelectedAnchor: () => selectedAnchor,
    auditionFrequencies: values => { played = values },
    writeChordFromTonnetz: (chord, gx, gy, anchor) => { writtenChord = { chord, gx, gy, anchor } },
    writeNoteFromTonnetz: (node, anchor) => { writtenNote = { node, anchor } },
    onToast() {}
  })
  const click = (x, y) => {
    const event = { clientX: 400 + x * 118, clientY: 200 - y * 118, button: 0 }
    element('tonnetz-canvas').pointerdown(event)
    element('tonnetz-canvas').pointerup(event)
  }

  // 1) Initial draw & select-then-write (clicking alone must NOT write until clicking write button)
  ui.drawTonnetz()
  assert.ok(labels.includes('e⁵m'))
  assert.equal(ui.scaleNodes.size, 0)
  assert.equal(element('tonnetz-write-btn').disabled, true)
  click(0, 0)
  assert.deepEqual(played, [256])
  assert.equal(writtenNote, undefined, 'Clicking a node must only select and audition, not write immediately')
  assert.equal(element('tonnetz-write-btn').disabled, false)
  element('tonnetz-write-btn').click()
  assert.equal(writtenNote.node.frequency, 256)
  assert.equal(writtenNote.node.ratioText, '1/1')

  // 2) Trail + harmonic ratio display + chord selection & write
  ui.setPosition(4)
  element('tonnetz-mode').click()
  element('tonnetz-trail').click()
  click(1 / 3, 1 / 3)
  assert.deepEqual(played.map(Math.round), [256, 320, 384])
  assert.equal(writtenChord, undefined)
  element('tonnetz-write-btn').click()
  assert.equal(writtenChord.chord.harmonicRatio, '4:5:6')
  click(-1 / 3, 2 / 3)
  click(-2 / 3, 1 / 3)
  assert.equal(element('tonnetz-path').textContent, 'C —[R]→ am —[L]→ F')
  ui.drawTonnetz()
  assert.deepEqual([...ui.scaleNodes], ['0,0'])
  assert.ok(labels.includes('4:5:6') && labels.includes('10:12:15'))

  // 3) Live playback trail & clear
  audio.playing = true
  sounding = [256, 320, 384]
  ui.drawTonnetz()
  ui.drawTonnetz()
  assert.equal(ui.trail.length, 4)
  assert.equal(ui.trail.at(-1).step, '×3/2')
  for (let i = 0; i < 10; i++) click(i % 2 ? 1 / 3 : 2 / 3, i % 2 ? 1 / 3 : 2 / 3)
  assert.equal(ui.trail.length, 8)
  element('tonnetz-clear').click()
  ui.drawTonnetz()
  assert.equal(ui.trail.length, 0)

  // 4) Selected-note 1/1 anchor + unreduced 11/4 generator + custom chord shape creation
  selectedAnchor = { noteId: 'n1', trackId: 't1', beat: 2, duration: 1, frequency: 320, step: 'E', accidental: 0, octave: 4, label: 'E4⁵' }
  ui.open('tonnetz')
  element('tonnetz-gen-y').value = '11/4'
  element('tonnetz-gen-y').change()
  ui.drawTonnetz()
  assert.equal(element('tonnetz-gen-y').value, '11/4', '11/4 must never be octave-reduced to 11/8')
  click(0, 1)
  assert.equal(Math.round(played[0]), 880, '320 Hz * 11/4 = 880 Hz without octave reduction')
  element('tonnetz-write-btn').click()
  assert.equal(writtenNote.anchor.noteId, 'n1')
  assert.equal(writtenNote.node.ratioText, '11/4')

  // Custom chord shape picked on canvas (4-note square)
  element('tonnetz-add-custom').click()
  assert.equal(ui.isCustomizingShape(), true)
  click(0, 0); click(1, 0); click(0, 1); click(1, 1)
  element('tonnetz-custom-name').value = 'my4'
  element('tonnetz-custom-save').click()
  assert.equal(ui.isCustomizingShape(), false)
  ui.drawTonnetz()
  click(.5, .5)
  assert.equal(played.length, 4)
  element('tonnetz-write-btn').click()
  assert.equal(writtenChord.chord.vertices.length, 4)

  // 5) Spectrum freeze + guides + simple ratio readout
  element('spectrum-guides').click()
  ui.drawSpectrum()
  assert.ok(draws.includes('rgba(156,187,240,.10)') && draws.includes('rgba(255,211,132,.32)'))
  element('spectrum-freeze').click()
  const frozen = [ui.smoothBins[10], ui.peakHoldBins[10]]
  bins.fill(-90)
  element('spectrum-canvas').pointermove({ clientX: 42 + 744 * Math.log10(16) / 3, clientY: 18 + 356 * 24 / 90 })
  ui.drawSpectrum()
  assert.equal(reads, 1)
  assert.deepEqual([ui.smoothBins[10], ui.peakHoldBins[10]], frozen)
  assert.match(element('spectrum-readout').textContent, /E4⁵ · 320.00 Hz · 386.3¢ · -24.0 dB · ≈5\/4/)
  element('spectrum-freeze').click()
  ui.drawSpectrum()
  assert.equal(reads, 2)
  assert.ok(ui.smoothBins[10] < frozen[0])
})
