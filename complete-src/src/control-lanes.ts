import type { JiNote } from './types'

export type ControlLaneKind = 'velocity'

export interface ControlLaneSpec {
  id: ControlLaneKind
  label: string
  min: number
  max: number
  defaultValue: number
  get(note: JiNote): number
  set(note: JiNote, value: number): void
  format(value: number): string
}

const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value))

export const CONTROL_LANES: ReadonlyArray<ControlLaneSpec> = [
  {
    id: 'velocity',
    label: '力度',
    min: 0.04,
    max: 1,
    defaultValue: 0.8,
    get: note => clamp(0.04, Number.isFinite(note.velocity) ? note.velocity : 0.8, 1),
    set: (note, value) => { note.velocity = Math.round(clamp(0.04, value, 1) * 1000) / 1000 },
    format: value => `${Math.round(clamp(0, value, 1) * 100)}%`
  }
]

export function controlLaneSpec(kind: ControlLaneKind): ControlLaneSpec {
  return CONTROL_LANES.find(lane => lane.id === kind) ?? CONTROL_LANES[0]
}

function targetNotes(notes: readonly JiNote[], selectedIds?: ReadonlySet<string>): JiNote[] {
  const playable = notes.filter(note => !note.ghost)
  if (selectedIds && selectedIds.size > 0) {
    const selected = playable.filter(note => selectedIds.has(note.id))
    if (selected.length) return selected
  }
  return playable
}

/** FL Studio 式左键涂抹：对起拍落在 [fromBeat - hitTol, toBeat + hitTol] 内的音符批量赋新值。 */
export function applyControlBrush(
  notes: readonly JiNote[],
  lane: ControlLaneSpec,
  fromBeat: number,
  toBeat: number,
  value: number,
  hitToleranceBeats: number,
  selectedIds?: ReadonlySet<string>
): number {
  const low = Math.min(fromBeat, toBeat) - hitToleranceBeats
  const high = Math.max(fromBeat, toBeat) + hitToleranceBeats
  const candidates = targetNotes(notes, selectedIds)
  let changed = 0
  for (const note of candidates) {
    if (note.beat >= low && note.beat <= high) {
      const before = lane.get(note)
      lane.set(note, value)
      if (Math.abs(lane.get(note) - before) > 1e-4) changed++
    }
  }
  return changed
}

/** FL Studio 式右键拉直线斜坡：在 (startBeat, startValue) → (endBeat, endValue) 之间线性插值。 */
export function applyControlRamp(
  notes: readonly JiNote[],
  lane: ControlLaneSpec,
  startBeat: number,
  startValue: number,
  endBeat: number,
  endValue: number,
  hitToleranceBeats: number,
  selectedIds?: ReadonlySet<string>,
  baseline?: ReadonlyMap<string, number>
): number {
  const low = Math.min(startBeat, endBeat) - hitToleranceBeats
  const high = Math.max(startBeat, endBeat) + hitToleranceBeats
  const span = endBeat - startBeat
  const candidates = targetNotes(notes, selectedIds)
  let changed = 0
  for (const note of candidates) {
    if (note.beat >= low && note.beat <= high) {
      const t = Math.abs(span) < 1e-6 ? 1 : clamp(0, (note.beat - startBeat) / span, 1)
      const next = startValue + (endValue - startValue) * t
      lane.set(note, next)
      changed++
    } else if (baseline && baseline.has(note.id)) {
      lane.set(note, baseline.get(note.id)!)
    }
  }
  return changed
}
