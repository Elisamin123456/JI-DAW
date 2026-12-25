import type { JiProject } from './types'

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
