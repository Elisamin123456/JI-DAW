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
  project: Pick<JiProject, 'signature' | 'bpm' | 'bars' | 'tracks' | 'swingEnabled' | 'swingAmount'>,
  minimum = project.bars,
  clipDuration: (clip: AudioClip) => number = clip => clip.sourceDuration
): number {
  const { barLength } = meter(project.signature)
  let end = 0
  for (const track of project.tracks) {
    for (const note of track.notes) {
      end = Math.max(end, swungBeat(note.beat, project) + note.duration)
    }
    for (const clip of track.audioClips ?? []) {
      end = Math.max(end, clip.beat + Math.max(0, clipDuration(clip) - (clip.offsetSeconds || 0)) * project.bpm / 60)
    }
  }
  const bars = Math.max(4, minimum, Math.ceil(end / barLength - 1e-9))
  if (!Number.isSafeInteger(bars)) throw new Error('工程小节数超出可表示范围')
  return bars
}

/** FL Studio 式十六分 Swing：只延迟每两个十六分中的第二个触发点。 */
export function swungBeat(beat: number, project: Pick<JiProject, 'swingEnabled' | 'swingAmount'>): number {
  if (!project.swingEnabled || project.swingAmount <= 0 || !Number.isFinite(beat)) return beat
  const sixteenth = Math.round(beat * 4)
  if (Math.abs(beat - sixteenth / 4) > 1e-6 || Math.abs(sixteenth % 2) !== 1) return beat
  return beat + Math.min(100, Math.max(0, project.swingAmount)) / 1200
}
