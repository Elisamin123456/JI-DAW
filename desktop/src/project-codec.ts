import { DRUM_VOICES, drumKit, drumVoice, midiDrumVoice } from './drums'
import { compressorSettings, delaySettings, driveSettings, drumLevel, eqSettings, masterSettings, reverbSettings } from './mixer'
import { BUILTIN_INSTRUMENTS, makeTrack, MIN_NOTE_DURATION, TRACK_COLORS, uid } from './project-tracks'
import { gcd, parseRatio } from './ratio'
import { buildScaleNodesFromRatios, createScaleDefinition, resolveScaleNodes, sanitizeScaleDefinitions } from './scale-definitions'
import { bundledSoundfontId } from './soundfonts'
import { synthPreset } from './synth'
import { parseSignature, projectBarsForContent } from './timing'
import { generateTwelveToneRatios, JI_PRESET_NAMES, jiPresetIntervals, keyboardScaleDegree, MIN_TUNING_PERIOD, MIN_TUNING_PERIOD_CENTS, PITCH_MODES, tuningIntervalRatio, tuningPeriod } from './tuning'
import { defaultRegularTemperament, REGULAR_TEMPERAMENT_NAMES, WELL_TEMPERAMENT_NAMES } from './temperament'
import type { AudioClip, JiAnnotation, JiNote, JiProject, RatioSpec, Track, RegularTemperament, TuningInterval, TuningSettings, TuningSystem } from './types'

const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value))
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const records = (value: unknown) => Array.isArray(value) ? value.filter(isRecord) : []
const numeric = (value: unknown, fallback: number): number => {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(number) ? number : fallback
}
const positive = (value: unknown, fallback: number): number => {
  const number = numeric(value, fallback)
  return number > 0 ? number : fallback
}
const DRUM_IDS = [...DRUM_VOICES.map(voice => voice.id), ...Array.from({ length: 128 }, (_, midi) => midiDrumVoice(midi).id)]

const SUPPORTED_SNAPS = [0, 1 / 32, 1 / 16, 1 / 12, 1 / 8, 1 / 6, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 1, 2]
function sanitizeSnap(value: unknown): number {
  const candidate = numeric(value, NaN)
  return SUPPORTED_SNAPS.find(option => Math.abs(option - candidate) < 1e-9) ?? 1
}
export interface TuningDefinition extends TuningSettings {
  version: 1
  name?: string
  tonic: number
  system: TuningSystem
  mode: string
  edo: number
  harmonizeRatiosToEdo: boolean
  intervals: TuningInterval[]
  pitchNames?: string[]
  pitchRatios?: [number, number][]
}

export function sanitizePitchNames(raw: unknown): string[] {
  return Array.from({ length: 12 }, (_, index) => Array.isArray(raw) && typeof raw[index] === 'string' ? raw[index].trim().slice(0, 80) : '')
}

function cleanRatio(n: unknown, d: unknown): [number, number] | undefined {
  const numerator = Math.round(numeric(n, NaN)), denominator = Math.round(numeric(d, NaN))
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || denominator <= 0) return
  const divisor = gcd(numerator, denominator)
  return [numerator / divisor, denominator / divisor]
}

const tuningSystems = new Set<TuningSystem>(['preset', 'ratio', 'edo', 'well', 'regular', 'cents'])
const tuningSystemOrPreset = (value: TuningSystem | undefined): TuningSystem => value && tuningSystems.has(value) ? value : 'preset'
const usesTuningIntervals = (system: TuningSystem) => system === 'ratio' || system === 'edo' || system === 'cents'

export function sanitizeRegularTemperament(raw: unknown): RegularTemperament {
  const preset = isRecord(raw) ? raw.preset as RegularTemperament['preset'] : undefined
  if (!preset || !Object.hasOwn(REGULAR_TEMPERAMENT_NAMES, preset) || !isRecord(raw)) return defaultRegularTemperament()
  const defaults = defaultRegularTemperament(preset)
  const generator = (value: unknown, fallback: number) => {
    const cents = numeric(value, NaN)
    return cents > 0 && cents < 1200 ? cents : fallback
  }
  const fifthCents = generator(raw.fifthCents, defaults.fifthCents)
  const steps = clamp(2, Math.round(numeric(raw.steps, defaults.steps)), 128)
  return defaults.preset === 'marvel'
    ? { preset: defaults.preset, fifthCents, steps, thirdCents: generator(raw.thirdCents, defaults.thirdCents) }
    : { preset: defaults.preset, fifthCents, steps }
}

export function sanitizeTuningSettings(raw: TuningSettings): TuningSettings {
  const settings: TuningSettings = {}
  if (raw.jiPreset && Object.hasOwn(JI_PRESET_NAMES, raw.jiPreset)) settings.jiPreset = raw.jiPreset
  if (raw.wellPreset && Object.hasOwn(WELL_TEMPERAMENT_NAMES, raw.wellPreset)) settings.wellPreset = raw.wellPreset
  if (raw.regularTemperament !== undefined) settings.regularTemperament = sanitizeRegularTemperament(raw.regularTemperament)
  const periodRatio = Array.isArray(raw.periodRatio) ? cleanRatio(...raw.periodRatio) : undefined
  const periodCents = numeric(raw.periodCents, NaN)
  if (periodRatio && periodRatio[0] / periodRatio[1] >= MIN_TUNING_PERIOD) settings.periodRatio = periodRatio
  if (periodCents >= MIN_TUNING_PERIOD_CENTS && Number.isFinite(2 ** (periodCents / 1200))) settings.periodCents = periodCents
  const referenceHz = positive(raw.referenceHz, 0)
  if (referenceHz) settings.referenceHz = referenceHz
  const mapping = raw.keyboardMapping
  if (mapping && Array.isArray(mapping.degrees) && mapping.degrees.length <= 128) {
    const { firstKey, lastKey, middleKey, referenceKey, periodDegree } = mapping
    const keys = [firstKey, lastKey, middleKey, referenceKey]
    const degrees = mapping.degrees
    const keyFrequencies = mapping.keyFrequencies
    if (keys.every(key => Number.isInteger(key) && key >= 0 && key <= 127) && firstKey <= lastKey
      && Number.isSafeInteger(periodDegree) && Array.from(degrees).every(value => value === null || Number.isSafeInteger(value))
      && (keyFrequencies === undefined || (Array.isArray(keyFrequencies) && keyFrequencies.length === 128
        && Array.from(keyFrequencies).every(hz => hz === null || (Number.isFinite(hz) && hz > 0))))
      && (keyFrequencies ? keyFrequencies[referenceKey] != null : keyboardScaleDegree(mapping, referenceKey, 1) !== undefined)) {
      settings.keyboardMapping = { firstKey, lastKey, middleKey, referenceKey, periodDegree, degrees: [...degrees] }
      if (keyFrequencies) settings.keyboardMapping.keyFrequencies = [...keyFrequencies]
    }
  }
  return settings
}

export function sanitizeTuningIntervals(raw: unknown, system: TuningSystem, edo: number, settings: TuningSettings = {}): TuningInterval[] {
  if (!usesTuningIntervals(system) || !Array.isArray(raw)) return []
  const result: TuningInterval[] = [], keys = new Set<string>()
  const period = tuningPeriod(settings)
  for (const source of records(raw).slice(0, 9998)) {
    const name = typeof source.name === 'string' ? source.name.trim().slice(0, 80) : undefined
    const ratio = cleanRatio(source.numerator, source.denominator)
    const cents = numeric(source.cents, NaN)
    const steps = numeric(source.steps, NaN)
    const degree = numeric(source.scaleDegree, NaN)
    const interval: TuningInterval = { name }
    if (ratio) [interval.numerator, interval.denominator] = ratio
    else if (Number.isFinite(cents)) interval.cents = cents
    else if (Number.isInteger(steps) && steps > 0 && steps < edo) interval.steps = steps
    else continue
    if (Number.isSafeInteger(degree) && degree > 0) interval.scaleDegree = degree
    const value = tuningIntervalRatio(interval, edo, period)
    if (!(value > 0) || !Number.isFinite(value) || (interval.scaleDegree === undefined && (value <= 1 || value >= period))) continue
    const key = interval.scaleDegree === undefined ? String(value) : `degree:${degree}`
    if (keys.has(key)) continue
    keys.add(key)
    result.push(interval)
  }
  return result.sort((left, right) => (left.scaleDegree ?? Infinity) - (right.scaleDegree ?? Infinity)
    || tuningIntervalRatio(left, edo, period) - tuningIntervalRatio(right, edo, period))
}

export function normalizeTuningDefinition(raw: unknown): TuningDefinition {
  if (!isRecord(raw)) throw new Error('调律表格式无效')
  const source = raw as Partial<TuningDefinition>
  if (source.version !== undefined && source.version !== 1) throw new Error('不支持的调律表版本')
  const system: TuningSystem = tuningSystemOrPreset(source.system)
  const mode = typeof source.mode === 'string' && Object.hasOwn(PITCH_MODES, source.mode) ? source.mode : 'chromatic'
  const edo = clamp(2, Math.round(numeric(source.edo, 12) || 12), 9999)
  if (usesTuningIntervals(system) && !Array.isArray(source.intervals)) throw new Error('自由调律缺少音程列表')
  const settings = sanitizeTuningSettings(source)
  const intervals = sanitizeTuningIntervals(source.intervals, system, edo, settings)
  const ratios = Array.isArray(source.pitchRatios) && source.pitchRatios.length === 12
    ? source.pitchRatios.map(pair => Array.isArray(pair) ? cleanRatio(pair[0], pair[1]) : undefined) : []
  if (source.periodRatio !== undefined && !settings.periodRatio || source.periodCents !== undefined && settings.periodCents === undefined
    || source.referenceHz !== undefined && settings.referenceHz === undefined) throw new Error('调律表周期或参考频率无效')
  if (source.keyboardMapping !== undefined && !settings.keyboardMapping) throw new Error('调律表键位映射无效')
  if (usesTuningIntervals(system) && intervals.length !== source.intervals!.length) throw new Error('调律表包含无效或重复音程')
  return {
    version: 1, name: typeof source.name === 'string' ? source.name.slice(0, 80) : undefined,
    tonic: clamp(0, Math.round(numeric(source.tonic, 0)), 11), system, mode, edo,
    harmonizeRatiosToEdo: Boolean(source.harmonizeRatiosToEdo),
    intervals, pitchNames: sanitizePitchNames(source.pitchNames), ...settings,
    ...(ratios.length && ratios.every(pair => pair !== undefined) ? { pitchRatios: ratios } : {})
  }
}

export function sanitizeSignature(value: unknown): string {
  const signature = parseSignature(value)
  return signature ? `${signature.numerator}/${signature.denominator}` : '4/4'
}

function migratePresetScale(project: JiProject) {
  // Legacy presets override pitchRatios and may omit degrees (e.g. Ptolemy).
  // Match the actual intervals before assigning a named harmonic tree.
  const intervals = jiPresetIntervals(project)
  const id = 'legacy-scale'
  if (!project.jiPreset || project.jiPreset === 'duodene' || project.jiPreset === 'ptolemy') {
    const preset = createScaleDefinition({ id, bar: 1, presetId: project.pitchMode })
    const pitches = resolveScaleNodes(preset.nodes, 1).map(node => node.octaveRatio).sort((a, b) => a - b)
    if (intervals.length === pitches.length && intervals.every(({ numerator, denominator }, i) =>
      numerator / denominator === pitches[i])) return preset
  }
  // tuningScaleIntervals skips the first entry because the tonic is always 1/1.
  const nodes = buildScaleNodesFromRatios(intervals.slice(1).map(({ numerator, denominator }) => [numerator, denominator]))
  return createScaleDefinition({ id, bar: 1, nodes })
}

export function sanitizeProject(raw: unknown): JiProject {
  if (!isRecord(raw)) throw new Error('工程文件格式无效')
  const input = raw as Partial<JiProject>
  if (input.version !== 2 || !Array.isArray(input.tracks)) throw new Error('仅支持第 2 版工程')
  const pitchMode = typeof input.pitchMode === 'string' && Object.hasOwn(PITCH_MODES, input.pitchMode) ? input.pitchMode : 'chromatic'
  const generatedRatios = generateTwelveToneRatios(pitchMode)
  const pitchRatios = Array.isArray(input.pitchRatios) && input.pitchRatios.length === 12
    ? input.pitchRatios.map((rawRatio, index) => {
      const n = Math.max(1, Math.round(positive(rawRatio?.[0], generatedRatios[index][0])))
      const d = Math.max(1, Math.round(positive(rawRatio?.[1], generatedRatios[index][1])))
      return [n, d] as [number, number]
    })
    : generatedRatios
  const tuningSystem: TuningSystem = tuningSystemOrPreset(input.tuningSystem)
  const tuningEdo = clamp(2, Math.round(numeric(input.tuningEdo, 12) || 12), 9999)
  const settings = sanitizeTuningSettings(input)
  const tuningIntervals = sanitizeTuningIntervals(input.tuningIntervals, tuningSystem, tuningEdo, settings)
  const project: JiProject = {
    version: 2, name: typeof input.name === 'string' ? input.name.slice(0, 120) : '未命名工程',
    bpm: clamp(20, numeric(input.bpm, 120) || 120, 400), signature: sanitizeSignature(input.signature),
    snap: sanitizeSnap(input.snap),
    bars: Math.max(4, Math.round(numeric(input.bars, 16) || 16)), loop: input.loop !== false, metronome: Boolean(input.metronome),
    swingEnabled: Boolean(input.swingEnabled), swingAmount: clamp(0, numeric(input.swingAmount, 50), 100),
    ...(input.swingDivision === 'sixteenth' ? { swingDivision: 'sixteenth' as const } : {}),
    pitchRatios, pitchMode, pitchNames: sanitizePitchNames(input.pitchNames),
    scaleDefinitions: sanitizeScaleDefinitions(input.scaleDefinitions),
    pitchTonic: clamp(0, Math.round(numeric(input.pitchTonic, 0)), 11), tuningSystem, tuningEdo,
    harmonizeRatiosToEdo: Boolean(input.harmonizeRatiosToEdo), tuningIntervals, ...settings,
    ...(input.master ? { master: masterSettings(input as Pick<JiProject, 'master'>) } : {}),
    tracks: []
  }
  if (input.scaleDefinitions === undefined && tuningSystem === 'preset') {
    project.scaleDefinitions = [migratePresetScale(project)]
  }
  if (typeof input.tuningName === 'string') project.tuningName = input.tuningName.slice(0, 80)
  project.tracks = records(input.tracks).map((rawTrack, index) => {
    const source = rawTrack as unknown as Track
    const builtinId = source.instrument?.builtinId || 'salamander-piano'
    const builtin = BUILTIN_INSTRUMENTS.find(item => item.id === builtinId) || BUILTIN_INSTRUMENTS[0]
    const sf2Path = typeof source.instrument?.path === 'string' ? source.instrument.path : undefined
    const track: Track = {
      id: typeof source.id === 'string' ? source.id : uid('track'), name: typeof source.name === 'string' ? source.name.slice(0, 80) : `轨道 ${index + 1}`,
      type: source.type === 'audio' ? 'audio' : source.type === 'drum' || source.instrument?.bank === 128 ? 'drum' : 'instrument',
      color: /^#[0-9a-f]{6}$/i.test(source.color ?? '') ? source.color : TRACK_COLORS[index % TRACK_COLORS.length],
      volume: clamp(0, numeric(source.volume, 0), 1.25), pan: clamp(-1, numeric(source.pan, 0), 1), muted: Boolean(source.muted), solo: Boolean(source.solo), height: clamp(56, numeric(source.height, 78) || 78, 280),
      eq: eqSettings(source), reverb: reverbSettings(source),
      ...(source.compressor ? { compressor: compressorSettings(source) } : {}),
      ...(source.drive ? { drive: driveSettings(source) } : {}),
      ...(source.delay ? { delay: delaySettings(source) } : {}),
      drumVolumes: Object.fromEntries(DRUM_IDS.filter(id => source.drumVolumes?.[id] !== undefined).map(id => [id, drumLevel(source, id)])),
      instrument: source.type === 'drum' && source.instrument?.kind !== 'sf2'
        ? { kind: 'synth', synthId: drumKit(source.instrument?.synthId).id, name: drumKit(source.instrument?.synthId).name, programIndex: 0 }
        : source.instrument?.kind === 'sf2'
          ? { kind: 'sf2', name: String(source.instrument.name || 'SoundFont'), path: sf2Path, bundledId: bundledSoundfontId({ ...source.instrument, path: sf2Path }), programIndex: Math.max(0, Math.round(numeric(source.instrument.programIndex, 0))), programName: typeof source.instrument.programName === 'string' ? source.instrument.programName : undefined, bank: typeof source.instrument.bank === 'number' && Number.isFinite(source.instrument.bank) ? source.instrument.bank : undefined, missing: source.instrument.missing !== false }
          : source.instrument?.kind === 'synth'
            ? { kind: 'synth', synthId: synthPreset(source.instrument.synthId).id, name: synthPreset(source.instrument.synthId).name, programIndex: 0 }
            : { kind: 'builtin', builtinId: builtin.id, name: builtin.name, programIndex: 0 }, notes: [], annotations: [], audioClips: []
    }
    const { midiProgram, midiBank } = source.instrument ?? {}
    if (Number.isInteger(midiProgram) && midiProgram! >= 0 && midiProgram! <= 127) track.instrument.midiProgram = midiProgram
    if (Number.isInteger(midiBank) && midiBank! >= 0 && midiBank! <= 16383) track.instrument.midiBank = midiBank
    track.notes = records(source.notes).map(rawNote => {
      const note = rawNote as unknown as JiNote
      const duration = numeric(note.duration, 1) || 1
      let ratio: RatioSpec | undefined
      if (isRecord(note.ratio)) {
        const { numerator, denominator, direction } = note.ratio
        try { ratio = parseRatio(numeric(numerator, NaN), numeric(denominator, NaN), direction === 'down' ? 'down' : 'up') } catch { /* Invalid ratio. */ }
      }
      const drumId = typeof note.drumId === 'string' ? drumVoice(note.drumId).id : undefined
      return {
        id: typeof note.id === 'string' ? note.id : uid('note'), trackId: track.id,
        beat: Math.max(0, numeric(note.beat, 0)), duration: duration < 0 ? MIN_NOTE_DURATION : duration,
        frequency: positive(note.frequency, 440), velocity: clamp(0, numeric(note.velocity, .8), 1),
        muted: Boolean(note.muted), ghost: note.ghost === undefined ? undefined : Boolean(note.ghost), parentId: typeof note.parentId === 'string' ? note.parentId : undefined, ratio,
        color: /^#[0-9a-f]{6}$/i.test(note.color ?? '') ? note.color : undefined, drumId,
        ...(note.edoPitchOverride === true ? { edoPitchOverride: true } : {})
      }
    })
    track.annotations = records(source.annotations).map(rawAnnotation => {
      const annotation = rawAnnotation as unknown as JiAnnotation
      return {
        id: typeof annotation.id === 'string' ? annotation.id : uid('annotation'), trackId: track.id,
        beat: Math.max(0, numeric(annotation.beat, 0)), frequency: clamp(8, numeric(annotation.frequency, 440) || 440, 24000),
        html: typeof annotation.html === 'string' ? annotation.html : ''
      }
    }).filter(annotation => annotation.html)
    track.audioClips = records(source.audioClips).map(rawClip => {
      const clip = rawClip as unknown as AudioClip
      return {
        id: typeof clip.id === 'string' ? clip.id : uid('audio'), trackId: track.id,
        name: typeof clip.name === 'string' ? clip.name.slice(0, 240) : '音频片段', path: typeof clip.path === 'string' ? clip.path : undefined,
        beat: Math.max(0, numeric(clip.beat, 0)), sourceDuration: Math.max(0, numeric(clip.sourceDuration, 0)),
        offsetSeconds: Math.max(0, numeric(clip.offsetSeconds, 0)), gain: clamp(0, numeric(clip.gain, 1), 2), missing: clip.missing !== false
      }
    })
    return track
  })
  if (!project.tracks.length) project.tracks.push(makeTrack(0))
  project.bars = projectBarsForContent(project)
  return project
}

export function deserializeProject(text: string): JiProject {
  return sanitizeProject(JSON.parse(text))
}

export function serializeProject(project: JiProject, pretty = true): string {
  const output = project.scaleDefinitions === undefined ? project
    : { ...project, scaleDefinitions: sanitizeScaleDefinitions(project.scaleDefinitions) }
  return JSON.stringify(output, null, pretty ? 2 : undefined)
}
