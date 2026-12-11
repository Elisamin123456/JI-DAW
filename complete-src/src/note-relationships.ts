import { ratioValue } from './ratio'
import { defaultRegularTemperament, regularPrimeCents, temperedRatioCents, wellTemperamentGrid } from './temperament'
import { isRelativeFrequencyInput, parseFrequencyInput } from './xenharmonic'
import { createNearestTunedFrequency, LEGACY_PITCH_RATIOS, nearestEdoGridFrequency, ratioEdoSteps, tuningHarmonizationActive, tuningPeriod, tuningTonicFrequency, type TuningHarmonizationSource } from './tuning'
import type { JiNote, JiProject, RatioSpec, Track } from './types'

export interface NoteRelationships {
  byId: ReadonlyMap<string, JiNote>
  childrenByParent: ReadonlyMap<string, readonly JiNote[]>
}

export function indexNoteRelationships(notes: readonly JiNote[]): NoteRelationships {
  const byId = new Map<string, JiNote>()
  const childrenByParent = new Map<string, JiNote[]>()
  for (const note of notes) {
    byId.set(note.id, note)
    if (!note.parentId) continue
    const children = childrenByParent.get(note.parentId)
    if (children) children.push(note)
    else childrenByParent.set(note.parentId, [note])
  }
  return { byId, childrenByParent }
}

export function* ratioDescendants(index: NoteRelationships, rootIds: Iterable<string>): IterableIterator<JiNote> {
  const visited = new Set(rootIds)
  // Set iteration includes descendants added during the walk.
  for (const id of visited) {
    for (const child of index.childrenByParent.get(id) ?? []) {
      if (visited.has(child.id)) continue
      visited.add(child.id)
      yield child
    }
  }
}

export function recalculateRatioDescendants(index: NoteRelationships, rootIds: Iterable<string>): void {
  for (const child of ratioDescendants(index, rootIds)) {
    const parent = index.byId.get(child.parentId!)
    if (!parent || !child.ratio || child.edoPitchOverride) continue
    const frequency = parent.frequency * ratioValue(child.ratio)
    if (Number.isFinite(frequency) && frequency > 0) child.frequency = frequency
  }
}

export function recalculateProjectRatioNotes(project: JiProject): void {
  for (const track of project.tracks) {
    if ((track.type ?? 'instrument') !== 'instrument') continue
    const index = indexNoteRelationships(track.notes)
    const roots = track.notes.filter(note => !note.parentId || !note.ratio || !index.byId.has(note.parentId))
    recalculateRatioDescendants(index, roots.map(note => note.id))
  }
}

function ratioParent(note: JiNote, byId: ReadonlyMap<string, JiNote>): JiNote | undefined {
  const parent = note.parentId && note.ratio && byId.get(note.parentId)
  return parent && parent.trackId === note.trackId ? parent : undefined
}

export function resolveFrequencyEdit(note: JiNote, track: Track, index: NoteRelationships, tuning: TuningHarmonizationSource, input: string) {
  const frequencyOf = createEffectiveNoteFrequency(track, tuning, index.byId)
  const current = frequencyOf(note), value = parseFrequencyInput(input, current)
  if (value === undefined || value < 8 || value > 24000) return { error: 'input' } as const

  const exact = tuningHarmonizationActive(tuning) && isRelativeFrequencyInput(input)
  const system = tuning.tuningSystem
  // Independent projections need an explicit pitch on the edited note.
  if (exact && (system === 'preset' || system === 'ratio' || system === 'cents')) return { root: note, frequency: value, exact }

  let root = note
  const visited = new Set<string>()
  while (!root.edoPitchOverride && !visited.has(root.id)) {
    visited.add(root.id)
    const parent = ratioParent(root, index.byId)
    if (!parent) break
    root = parent
  }
  const base = exact ? frequencyOf(root) : root.frequency
  const frequency = base * (value / current)
  if (!Number.isFinite(frequency) || frequency < 8 || frequency > 24000) return { error: 'root' } as const
  if (exact && root !== note && system === 'well') {
    const grid = wellTemperamentGrid(tuningTonicFrequency(tuning), tuning.wellPreset)
    // Moving the anchor to another pitch class can change the tempered interval.
    if ((grid.nearestKey(frequency) - grid.nearestKey(base)) % 12 !== 0) return { root: note, frequency: value, exact }
  }
  return { root, frequency, exact }
}

function resolveRatioPitches<Pitch>(
  byId: ReadonlyMap<string, JiNote>,
  rootPitch: (note: JiNote) => Pitch,
  derivePitch: (parent: Pitch, ratio: RatioSpec) => Pitch
): (note: JiNote) => Pitch {
  const cache = new Map<string, Pitch>()

  return note => {
    const chain: JiNote[] = []
    const visiting = new Set<string>()
    let current = note
    let pitch: Pitch
    for (;;) {
      const cached = cache.get(current.id)
      if (cached !== undefined) { pitch = cached; break }
      const parent = current.edoPitchOverride ? undefined : ratioParent(current, byId)
      if (!parent) {
        pitch = rootPitch(current)
        cache.set(current.id, pitch)
        break
      }
      if (visiting.has(current.id)) {
        // Every member of a cycle has an invalid parent link.
        do {
          const member = chain.pop()!
          cache.set(member.id, rootPitch(member))
          if (member === current) break
        } while (chain.length)
        pitch = cache.get(current.id)!
        break
      }
      chain.push(current)
      visiting.add(current.id)
      current = parent
    }
    while (chain.length) {
      const child = chain.pop()!
      pitch = derivePitch(pitch, child.ratio!)
      cache.set(child.id, pitch)
    }
    return pitch
  }
}

/** Create a resolver for one render or playback pass over the current notes. */
export function createEffectiveNoteFrequency(track: Pick<Track, 'type' | 'notes'>, tuning: TuningHarmonizationSource, notesById?: ReadonlyMap<string, JiNote>): (note: JiNote) => number {
  if ((track.type ?? 'instrument') !== 'instrument' || !tuningHarmonizationActive(tuning)) return note => note.frequency

  const system = tuning.tuningSystem
  const byId = notesById ?? new Map(track.notes.map(note => [note.id, note]))
  if (system === 'well') {
    const grid = wellTemperamentGrid(tuningTonicFrequency(tuning), tuning.wellPreset)
    const pitchOf = resolveRatioPitches(byId, note => {
      const key = grid.nearestKey(note.frequency)
      return { key, detune: note.edoPitchOverride ? note.frequency / grid.frequencyAt(key) : 1 }
    }, (parent, ratio) => ({ ...parent, key: parent.key + Math.round(12 * Math.log2(ratioValue(ratio))) }))
    return note => {
      if (note.edoPitchOverride) return note.frequency
      const { key, detune } = pitchOf(note)
      return grid.frequencyAt(key) * detune
    }
  }

  if (system === 'edo') {
    const period = tuningPeriod(tuning)
    return resolveRatioPitches(byId, note => note.edoPitchOverride ? note.frequency : nearestEdoGridFrequency(note.frequency, tuning),
      (parent, ratio) => parent * period ** (ratioEdoSteps(ratio, tuning) / tuning.tuningEdo))
  }

  const { pitchMode = 'chromatic', pitchRatios = LEGACY_PITCH_RATIOS, tuningIntervals = [] } = tuning
  const nearest = createNearestTunedFrequency({ ...tuning, pitchMode, pitchRatios, tuningIntervals }, system !== 'regular')
  const projectPitch = (note: JiNote) => note.edoPitchOverride ? note.frequency : nearest(note.frequency)
  if (system === 'regular') {
    const primes = regularPrimeCents(tuning.regularTemperament ?? defaultRegularTemperament())
    return resolveRatioPitches(byId, projectPitch, (parent, ratio) => parent * 2 ** (temperedRatioCents(ratio, primes) / 1200))
  }
  return projectPitch
}
