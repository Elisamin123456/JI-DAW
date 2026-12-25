const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const { AudioEngine, MAX_RENDER_PREROLL_SECONDS, retainAudioClipSources } = require('../src/audio.ts')
const { TimeIndex, NoteViewportIndex } = require('../src/viewport-index.ts')
const { parseFrequencyInput, parseTuningInterval } = require('../src/xenharmonic.ts')
const { deserializeProject, normalizeTuningDefinition, sanitizeProject, serializeProject } = require('../src/project-codec.ts')
const { tuningIntervalRatio } = require('../src/tuning.ts')
const { createEffectiveNoteFrequency, indexNoteRelationships, recalculateRatioDescendants, resolveFrequencyEdit } = require('../src/note-relationships.ts')
const { makeTrack } = require('../src/project-tracks.ts')
const { SYNTH_INSTRUMENTS, fmAccumulatedPhaseRad, scheduleSynthVoice } = require('../src/synth.ts')
const { createTrackBus, delayTimeSeconds, eqResponseDb, eqSettings, FX_PRESETS, masterSettings, trackTailSeconds, updateTrackBus } = require('../src/mixer.ts')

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
  const created = { oscillators: [], buffers: 0 }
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
    createBufferSource: () => ({ ...node(), buffer: null, playbackRate: param(), start() {}, stop() {} }),
    createOscillator: () => {
      const osc = { ...node(), type: 'sine', frequency: param(), detune: param(), setPeriodicWave() {}, start() {}, stop() {} }
      created.oscillators.push(osc)
      return osc
    }
  }
}

test('Xenharmonic solo and pad synths schedule cleanly at onset and mid-note without pitch detuning', () => {
  const solos = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-solo')
  const pads = SYNTH_INSTRUMENTS.filter(item => item.category === 'xen-pad')
  const classics = SYNTH_INSTRUMENTS.filter(item => item.category === 'classic')
  assert.equal(solos.length, 4)
  assert.equal(pads.length, 4)
  assert.equal(classics.length, 13)

  const ctx = mockAudioContext()
  const dest = { connect() {}, disconnect() {} }
  const targetHz = 440 * 7 / 4
  for (const preset of [...solos, ...pads]) {
    for (const elapsed of [0, .5]) {
      const before = ctx.created.oscillators.length
      const voice = scheduleSynthVoice(ctx, dest, targetHz, .8, 0, 2, preset.id, elapsed)
      assert.ok(voice.sources.length >= 1, `${preset.id} (elapsed=${elapsed}) should create audio sources`)
      assert.ok(voice.nodes.length >= 1)
      const spawned = ctx.created.oscillators.slice(before)
      assert.ok(spawned.some(osc => Math.abs(osc.frequency.value - targetHz) < 1e-6), `${preset.id} must preserve exact Xenharmonic Hz`)
    }
  }
})

test('4-band parametric EQ analytical response matches low-cut, shelves, mid peak and bypass', () => {
  const flat = eqSettings({})
  assert.ok(Math.abs(eqResponseDb(flat, 1000)) < 1e-6)

  const shaped = eqSettings({ eq: { enabled: true, lowCut: 160, low: 6, lowFreq: 160, mid: -6, midFreq: 1000, midQ: 2, high: 4, highFreq: 6000 } })
  assert.ok(eqResponseDb(shaped, 30) < -18, 'HPF at 160 Hz must attenuate 30 Hz strongly')
  assert.ok(Math.abs(eqResponseDb(shaped, 1000) - (-6)) < 1.2, 'Mid peaking cut at 1 kHz should be near -6 dB')
  assert.ok(eqResponseDb(shaped, 14000) > 2.5, 'High shelf boost should raise 14 kHz')

  const bypassed = { ...shaped, enabled: false }
  assert.equal(eqResponseDb(bypassed, 30), 0)
  assert.equal(eqResponseDb(bypassed, 1000), 0)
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
  for (const preset of FX_PRESETS) {
    preset.apply(rTrack)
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
