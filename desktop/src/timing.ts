import type { AudioClip, JiProject } from './types'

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

export function* meterPulses(signature: string, fromBeat: number, untilBeat: number) {
  const { numerator, beatLength } = meter(signature)
  const first = Math.max(0, Math.ceil(fromBeat / beatLength - 1e-8))
  const end = Math.ceil(untilBeat / beatLength - 1e-8)
  for (let pulse = first; pulse < end; pulse++) {
    yield { beat: pulse * beatLength, downbeat: pulse % numerator === 0 }
  }
}

export function projectBarsForContent(
  project: Pick<JiProject, 'signature' | 'bpm' | 'bars' | 'tracks' | 'swingEnabled' | 'swingAmount' | 'swingDivision'>,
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
      end = Math.max(end, clip.beat + Math.max(0, clipDuration(clip) - (clip.offsetSeconds || 0)) * project.bpm / 60)
    }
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
