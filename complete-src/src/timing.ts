import type { AudioClip, JiProject, ScaleDefinition } from './types'

export function parseSignature(value: unknown): { numerator: number; denominator: number } | undefined {
  const match = typeof value === 'string' && /^\s*([1-9]\d{0,2})\s*\/\s*([1-9]\d{0,2})\s*$/.exec(value)
  if (!match) return
  const numerator = Number(match[1]), denominator = Number(match[2])
  if (numerator <= 255 && denominator <= 128) return { numerator, denominator }
}

export function meter(signature: string) {
  const { numerator, denominator } = parseSignature(signature) ?? { numerator: 4, denominator: 4 }
  return { numerator, denominator, beatLength: 4 / denominator, barLength: numerator * 4 / denominator }
}

export interface ProjectBarInfo {
  bar: number
  startBeat: number
  endBeat: number
  signature: string
  numerator: number
  denominator: number
  beatLength: number
  barLength: number
}

export interface MeterChangePoint {
  beat: number
  signature: string
  definition: ScaleDefinition
}

export interface TempoChangePoint {
  beat: number
  bpm: number
  definition: ScaleDefinition
}

export function tempoChangesForProject(
  project: Pick<JiProject, 'signature' | 'scaleDefinitions'>
): TempoChangePoint[] {
  const baseBarLength = meter(project.signature).barLength
  const byBeat = new Map<number, TempoChangePoint>()
  for (const definition of project.scaleDefinitions ?? []) {
    if (definition.kind !== 'tempo') continue
    const bpm = Number(definition.bpm)
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) continue
    const beat = typeof definition.beat === 'number' && Number.isFinite(definition.beat) && definition.beat >= 0
      ? definition.beat
      : Math.max(0, (definition.bar - 1) * baseBarLength)
    const key = Math.round(beat * 1e6) / 1e6
    byBeat.set(key, { beat: key, bpm, definition })
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat)
}

export function bpmAtBeat(
  project: Pick<JiProject, 'bpm' | 'signature' | 'scaleDefinitions'>,
  beat: number
): number {
  let current = project.bpm
  for (const change of tempoChangesForProject(project)) {
    if (change.beat <= beat + 1e-6) current = change.bpm
    else break
  }
  return current
}

/** 分段阶跃 BPM 积分：将四分音符拍位精确换算为秒。 */
export function beatToSeconds(
  project: Pick<JiProject, 'bpm' | 'signature' | 'scaleDefinitions'>,
  beat: number
): number {
  if (!Number.isFinite(beat)) return 0
  const changes = tempoChangesForProject(project)
  if (!changes.length || beat <= 0) return beat * 60 / project.bpm
  let cursorBeat = 0
  let cursorSeconds = 0
  let currentBpm = project.bpm
  for (const change of changes) {
    if (change.beat <= 1e-6) {
      currentBpm = change.bpm
      continue
    }
    if (change.beat >= beat) break
    cursorSeconds += (change.beat - cursorBeat) * 60 / currentBpm
    cursorBeat = change.beat
    currentBpm = change.bpm
  }
  return cursorSeconds + (beat - cursorBeat) * 60 / currentBpm
}

/** 分段阶跃 BPM 反解：将秒精确换算为四分音符拍位。 */
export function secondsToBeat(
  project: Pick<JiProject, 'bpm' | 'signature' | 'scaleDefinitions'>,
  seconds: number
): number {
  if (!Number.isFinite(seconds)) return 0
  const changes = tempoChangesForProject(project)
  if (!changes.length || seconds <= 0) return seconds * project.bpm / 60
  let cursorBeat = 0
  let cursorSeconds = 0
  let currentBpm = project.bpm
  for (const change of changes) {
    if (change.beat <= 1e-6) {
      currentBpm = change.bpm
      continue
    }
    const segSec = (change.beat - cursorBeat) * 60 / currentBpm
    if (cursorSeconds + segSec >= seconds) {
      return cursorBeat + (seconds - cursorSeconds) * currentBpm / 60
    }
    cursorSeconds += segSec
    cursorBeat = change.beat
    currentBpm = change.bpm
  }
  return cursorBeat + (seconds - cursorSeconds) * currentBpm / 60
}

export function meterChangesForProject(
  project: Pick<JiProject, 'signature' | 'scaleDefinitions'>
): MeterChangePoint[] {
  const baseBarLength = meter(project.signature).barLength
  const byBeat = new Map<number, MeterChangePoint>()
  for (const definition of project.scaleDefinitions ?? []) {
    if (definition.kind !== 'meter') continue
    const parsed = parseSignature(definition.signature)
    if (!parsed) continue
    const beat = typeof definition.beat === 'number' && Number.isFinite(definition.beat) && definition.beat >= 0
      ? definition.beat
      : Math.max(0, (definition.bar - 1) * baseBarLength)
    const key = Math.round(beat * 1e6) / 1e6
    byBeat.set(key, { beat: key, signature: `${parsed.numerator}/${parsed.denominator}`, definition })
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat)
}

export function projectBarLines(
  project: Pick<JiProject, 'signature' | 'bars' | 'scaleDefinitions'>,
  untilBeat?: number
): ProjectBarInfo[] {
  const changes = meterChangesForProject(project)
  const bars: ProjectBarInfo[] = []
  let currentSig = project.signature
  let changeIndex = 0
  if (changes.length && changes[0].beat <= 1e-6) {
    currentSig = changes[0].signature
    changeIndex = 1
  }
  const maxBars = Math.max(1, project.bars)
  let barNumber = 1
  let cursor = 0
  const limitBeat = untilBeat !== undefined ? untilBeat : Infinity
  const hardCap = untilBeat !== undefined ? Math.max(maxBars + 64, 4096) : maxBars
  while (barNumber <= hardCap && (untilBeat === undefined ? barNumber <= maxBars : cursor < limitBeat - 1e-7)) {
    while (changeIndex < changes.length && changes[changeIndex].beat <= cursor + 1e-6) {
      currentSig = changes[changeIndex].signature
      changeIndex++
    }
    const info = meter(currentSig)
    let endBeat = cursor + info.barLength
    if (changeIndex < changes.length && changes[changeIndex].beat < endBeat - 1e-6) {
      endBeat = changes[changeIndex].beat
    }
    bars.push({
      bar: barNumber,
      startBeat: cursor,
      endBeat,
      signature: currentSig,
      numerator: info.numerator,
      denominator: info.denominator,
      beatLength: info.beatLength,
      barLength: endBeat - cursor
    })
    cursor = endBeat
    barNumber++
  }
  return bars
}

export function projectTotalBeats(project: Pick<JiProject, 'signature' | 'bars' | 'scaleDefinitions'>): number {
  const changes = meterChangesForProject(project)
  if (!changes.length) return project.bars * meter(project.signature).barLength
  const bars = projectBarLines(project)
  return bars.length ? bars[bars.length - 1].endBeat : project.bars * meter(project.signature).barLength
}

export function barInfoAtBeat(
  project: Pick<JiProject, 'signature' | 'bars' | 'scaleDefinitions'>,
  beat: number
): ProjectBarInfo {
  const safeBeat = Math.max(0, Number.isFinite(beat) ? beat : 0)
  const changes = meterChangesForProject(project)
  if (!changes.length) {
    const info = meter(project.signature)
    const index = Math.floor(safeBeat / info.barLength + 1e-8)
    return {
      bar: index + 1,
      startBeat: index * info.barLength,
      endBeat: (index + 1) * info.barLength,
      signature: project.signature,
      ...info
    }
  }
  const bars = projectBarLines(project, safeBeat + 32)
  for (const bar of bars) {
    if (safeBeat < bar.endBeat - 1e-7) return bar
  }
  return bars[bars.length - 1]
}

export function* meterPulses(signature: string, fromBeat: number, untilBeat: number) {
  const { numerator, beatLength } = meter(signature)
  const first = Math.max(0, Math.ceil(fromBeat / beatLength - 1e-8))
  const end = Math.ceil(untilBeat / beatLength - 1e-8)
  for (let pulse = first; pulse < end; pulse++) {
    yield { beat: pulse * beatLength, downbeat: pulse % numerator === 0 }
  }
}

export function* projectMeterPulses(
  project: Pick<JiProject, 'signature' | 'bars' | 'scaleDefinitions'>,
  fromBeat: number,
  untilBeat: number
): IterableIterator<{ beat: number; downbeat: boolean }> {
  const changes = meterChangesForProject(project)
  if (!changes.length) {
    yield* meterPulses(project.signature, fromBeat, untilBeat)
    return
  }
  const bars = projectBarLines(project, Math.max(0, untilBeat) + 4)
  for (const bar of bars) {
    if (bar.endBeat <= fromBeat - 1e-8) continue
    if (bar.startBeat >= untilBeat - 1e-8) break
    for (let index = 0; ; index++) {
      const beat = bar.startBeat + index * bar.beatLength
      if (beat >= bar.endBeat - 1e-7) break
      if (beat >= fromBeat - 1e-8 && beat < untilBeat - 1e-8) {
        yield { beat, downbeat: index === 0 }
      }
    }
  }
}

export function projectBarsForContent(
  project: Pick<JiProject, 'signature' | 'bpm' | 'bars' | 'tracks' | 'swingEnabled' | 'swingAmount' | 'swingDivision' | 'scaleDefinitions'>,
  minimum = project.bars,
  clipDuration: (clip: AudioClip) => number = clip => clip.sourceDuration
): number {
  const { barLength } = meter(project.signature)
  let end = 0
  for (const track of project.tracks) {
    for (const note of track.notes) {
      end = Math.max(end, swungNoteRange(note.beat, note.duration, project).end)
    }
    for (const clip of track.audioClips ?? []) {
      const clipSeconds = Math.max(0, clipDuration(clip) - (clip.offsetSeconds || 0))
      const clipEnd = secondsToBeat(project, beatToSeconds(project, clip.beat) + clipSeconds)
      end = Math.max(end, clipEnd)
    }
  }
  const changes = meterChangesForProject(project)
  if (changes.length) {
    for (const change of changes) end = Math.max(end, change.beat + 1e-6)
    const info = barInfoAtBeat({ ...project, bars: Math.max(4, minimum) }, Math.max(0, end - 1e-7))
    const bars = Math.max(4, minimum, end > 1e-9 ? info.bar : 4)
    if (!Number.isSafeInteger(bars)) throw new Error('工程小节数超出可表示范围')
    return bars
  }
  const bars = Math.max(4, minimum, Math.ceil(end / barLength - 1e-9))
  if (!Number.isSafeInteger(bars)) throw new Error('工程小节数超出可表示范围')
  return bars
}

/** 分段线性单调 Swing 映射：默认作用于八分音符（1 拍周期），可选十六分音符（0.5 拍周期）。 */
export function swungBeat(
  beat: number,
  project: Pick<JiProject, 'swingEnabled' | 'swingAmount' | 'swingDivision'>
): number {
  if (!project.swingEnabled || project.swingAmount <= 0 || !Number.isFinite(beat)) return beat
  const amount = Math.min(100, Math.max(0, project.swingAmount)) / 100
  const period = project.swingDivision === 'sixteenth' ? 0.5 : 1
  const half = period / 2
  const shiftedHalf = half + amount * (half / 2)
  const cycle = Math.floor(beat / period + 1e-9)
  const offset = Math.max(0, beat - cycle * period)
  if (offset <= half) return cycle * period + (offset / half) * shiftedHalf
  return cycle * period + shiftedHalf + ((offset - half) / half) * (period - shiftedHalf)
}

export function swungNoteRange(
  beat: number,
  duration: number,
  project: Pick<JiProject, 'swingEnabled' | 'swingAmount' | 'swingDivision'>
): { start: number; end: number } {
  const start = swungBeat(beat, project)
  if (!(duration > 0)) return { start, end: start }
  const end = Math.max(start, swungBeat(beat + duration, project))
  return { start, end }
}
