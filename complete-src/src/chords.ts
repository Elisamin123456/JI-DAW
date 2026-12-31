import { indexNoteRelationships, recalculateRatioDescendants } from './note-relationships'
import { normalizeRatio, parseRatio, primeLimit } from './ratio'
import { intervalQualityMarker } from './tuning'
import type { JiNote, RatioSpec, Track } from './types'

export interface ChordPreset {
  id: string
  limit: 3 | 5 | 7 | 11
  name: string
  english: string
  harmonics: readonly number[]
  source: string
}

const triads = 'https://en.xen.wiki/w/Major_and_minor_triads'
const list = 'https://en.xen.wiki/w/List_of_root-3rd-P5_triads_in_JI'
// Names and exact voicings are intentionally stored together. A prime limit
// describes prime factors, not the number of voices or an added chord degree.
export const CHORD_PRESETS: readonly ChordPreset[] = [
  { id: 'pyth-major', limit: 3, name: '毕达哥拉斯大三和弦', english: 'Pythagorean major triad', harmonics: [64, 81, 96], source: triads },
  { id: 'pyth-minor', limit: 3, name: '毕达哥拉斯小三和弦', english: 'Pythagorean minor triad', harmonics: [54, 64, 81], source: triads },
  { id: 'sus2', limit: 3, name: '挂二和弦', english: 'Suspended second', harmonics: [8, 9, 12], source: list },
  { id: 'sus4', limit: 3, name: '挂四和弦', english: 'Suspended fourth', harmonics: [6, 8, 9], source: list },
  { id: 'just-major', limit: 5, name: '纯律大三和弦', english: 'Just major triad', harmonics: [4, 5, 6], source: triads },
  { id: 'just-minor', limit: 5, name: '纯律小三和弦', english: 'Just minor triad', harmonics: [10, 12, 15], source: triads },
  { id: 'septimal-minor', limit: 7, name: '七限下小三和弦', english: 'Septimal subminor triad', harmonics: [6, 7, 9], source: 'https://en.xen.wiki/w/6:7:9' },
  { id: 'septimal-major', limit: 7, name: '七限上大三和弦', english: 'Septimal supermajor triad', harmonics: [14, 18, 21], source: list },
  { id: 'harmonic-seventh', limit: 7, name: '谐七和弦', english: 'Harmonic seventh chord', harmonics: [4, 5, 6, 7], source: 'https://en.xen.wiki/w/Harmonic_seventh_chord' },
  { id: 'otonal-neutral', limit: 11, name: '十一限泛音中性三和弦', english: '11-limit otonal neutral triad', harmonics: [18, 22, 27], source: list },
  { id: 'utonal-neutral', limit: 11, name: '十一限下泛音中性三和弦', english: '11-limit utonal neutral triad', harmonics: [22, 27, 33], source: list }
]

export function chordRatios(chord: ChordPreset): RatioSpec[] {
  return chord.harmonics.slice(1).map(harmonic => parseRatio(harmonic, chord.harmonics[0], 'up'))
}

/** Return all new voices before mutating the track, so invalid chords are atomic. */
export function createChordNotes(root: JiNote, track: Track, chord: ChordPreset, makeId: () => string): JiNote[] {
  if (track.type === 'drum' || track.type === 'audio' || root.ghost) throw new Error('请选择可发声的旋律音符')
  const result: JiNote[] = []
  for (const ratio of chordRatios(chord)) {
    const frequency = root.frequency * ratio.numerator / ratio.denominator
    if (!Number.isFinite(frequency) || frequency < 8 || frequency > 24000) throw new Error('和弦音超出 8–24000 Hz，未添加')
    if (track.notes.some(note => !note.ghost && note.beat === root.beat && note.duration === root.duration && Math.abs(Math.log2(note.frequency / frequency)) < 1e-9)) continue
    result.push({ id: makeId(), trackId: track.id, beat: root.beat, duration: root.duration, frequency, velocity: root.velocity, muted: root.muted, color: root.color, parentId: root.id, ratio })
  }
  return result
}

const STANDARD_FIVE_LIMIT_INTERVALS: ReadonlyArray<readonly [number, number]> = [
  [1, 1], [16, 15], [9, 8], [6, 5], [5, 4], [4, 3], [45, 32],
  [3, 2], [8, 5], [5, 3], [16, 9], [15, 8], [2, 1]
]

let extendedIntervalsCache: Array<readonly [number, number, number]> | undefined
function extendedJiIntervals(): ReadonlyArray<readonly [number, number, number]> {
  if (extendedIntervalsCache) return extendedIntervalsCache
  const seen = new Set<string>()
  const list: Array<readonly [number, number, number]> = []
  for (let d = 1; d <= 16; d++) {
    for (let n = d; n <= d * 2; n++) {
      const [rn, rd] = normalizeRatio(n, d)
      const key = `${rn}/${rd}`
      if (seen.has(key)) continue
      seen.add(key)
      if (primeLimit({ numerator: rn, denominator: rd, direction: 'up' }) <= 13) {
        list.push([rn, rd, 1200 * Math.log2(rn / rd)])
      }
    }
  }
  extendedIntervalsCache = list
  return list
}

function matchExactRational(reduced: number, maxDenominator: number, maxCentsError: number, maxPrimeLimit: number): [number, number] | null {
  let best: [number, number] | null = null
  let bestComplexity = Infinity
  let bestError = Infinity
  for (let d = 1; d <= maxDenominator; d++) {
    const n = Math.round(reduced * d)
    if (n < d || n > d * 2) continue
    const error = Math.abs(1200 * Math.log2(reduced / (n / d)))
    if (error > maxCentsError) continue
    const [rn, rd] = normalizeRatio(n, d)
    if (primeLimit({ numerator: rn, denominator: rd, direction: 'up' }) > maxPrimeLimit) continue
    const complexity = rn * rd
    if (complexity < bestComplexity || (complexity === bestComplexity && error < bestError)) {
      best = [rn, rd]
      bestComplexity = complexity
      bestError = error
    }
  }
  return best
}

/** 推断相邻两音之间向上的纯律比值：优先精确还原已有纯律比值，十二平均律等近似音程映射到标准五限纯律。 */
export function inferAdjacentIntervalRatio(lowerHz: number, upperHz: number): RatioSpec {
  if (!(lowerHz > 0) || !(upperHz > 0) || !Number.isFinite(lowerHz) || !Number.isFinite(upperHz)) {
    return parseRatio(1, 1, 'up')
  }
  const raw = upperHz >= lowerHz ? upperHz / lowerHz : lowerHz / upperHz
  if (Math.abs(1200 * Math.log2(raw)) < 1) return parseRatio(1, 1, 'up')
  const octaves = Math.max(0, Math.floor(Math.log2(raw)))
  const reduced = Math.max(1, raw / (2 ** octaves))
  const withOctaves = (n: number, d: number): RatioSpec => {
    const [rn, rd] = normalizeRatio(n * (2 ** octaves), d)
    return { numerator: rn, denominator: rd, direction: 'up' }
  }

  const exact = matchExactRational(reduced, 256, 0.01, 19)
  if (exact) return withOctaves(exact[0], exact[1])

  const nearExact = matchExactRational(reduced, 48, 0.15, 19)
  if (nearExact) return withOctaves(nearExact[0], nearExact[1])

  const reducedCents = 1200 * Math.log2(reduced)
  let bestFive: readonly [number, number] | null = null
  let bestFiveErr = Infinity
  for (const candidate of STANDARD_FIVE_LIMIT_INTERVALS) {
    const err = Math.abs(reducedCents - 1200 * Math.log2(candidate[0] / candidate[1]))
    if (err < bestFiveErr) { bestFiveErr = err; bestFive = candidate }
  }
  if (bestFive && bestFiveErr <= 22) return withOctaves(bestFive[0], bestFive[1])

  let bestExt: readonly [number, number, number] | null = null
  let bestExtErr = Infinity
  for (const candidate of extendedJiIntervals()) {
    const err = Math.abs(reducedCents - candidate[2])
    if (err < bestExtErr - 1e-6 || (Math.abs(err - bestExtErr) <= 1e-6 && bestExt && candidate[0] * candidate[1] < bestExt[0] * bestExt[1])) {
      bestExtErr = err
      bestExt = candidate
    }
  }
  return bestExt ? withOctaves(bestExt[0], bestExt[1]) : withOctaves(1, 1)
}

export interface ChordGraphResult {
  chordCount: number
  linkedCount: number
  rootIds: string[]
}

function primeLimitCost(limit: number): number {
  if (limit <= 2) return 0
  if (limit === 3) return 10
  if (limit === 5) return 22
  if (limit === 7) return 40
  if (limit === 11) return 62
  if (limit === 13) return 84
  if (limit === 17) return 108
  if (limit === 19) return 132
  return 132 + (limit - 19) * 8
}

/**
 * 评估候选和音边的综合复杂度：
 * - 低质数限优先于高质数限（即使低限带空心圆标记，仍优于高限）；
 * - 同质数限下，无空心圆标记明显优于有空心圆标记；
 * - 比值越简（Tenney 高度越低）、与原始音高误差越小越优。
 */
function chordEdgeCost(fromHz: number, toHz: number, ratio: RatioSpec, parentDepth: number): number {
  const actual = toHz >= fromHz ? toHz / fromHz : fromHz / toHz
  const target = ratio.numerator / ratio.denominator
  const centError = Math.abs(1200 * Math.log2(actual / target))
  const limit = primeLimit(ratio)
  const hasMarker = intervalQualityMarker(ratio) !== null
  const tenney = Math.log2(Math.max(1, ratio.numerator * ratio.denominator))
  return primeLimitCost(limit)
    + (hasMarker ? 10 : 0)
    + tenney * 2
    + centError * 0.15
    + (ratio.direction === 'down' ? 0.35 : 0)
    + parentDepth * 0.15
}

/**
 * 将选中的和弦转为以最低音为根音的最优精简和音图（最小复杂度有向生成树）：
 * 优先低质数限、无空心圆标记与低复杂度比值，避免密集和弦产生高限复合比值。
 * 若同时选中多个互不重叠的和弦，则按时间重叠自动分组分别生成。
 */
export function buildChordHarmonicGraph(track: Track, selectedIds: ReadonlySet<string>): ChordGraphResult {
  if (track.type === 'drum' || track.type === 'audio') return { chordCount: 0, linkedCount: 0, rootIds: [] }
  const selected = track.notes.filter(note => selectedIds.has(note.id) && !note.ghost && Number.isFinite(note.frequency) && note.frequency > 0)
  if (selected.length < 2) return { chordCount: 0, linkedCount: 0, rootIds: [] }

  const byTime = [...selected].sort((a, b) => a.beat - b.beat || a.frequency - b.frequency || a.id.localeCompare(b.id))
  const clusters: JiNote[][] = []
  let current: JiNote[] = []
  let clusterEnd = -Infinity
  for (const note of byTime) {
    const noteEnd = note.beat + Math.max(0, note.duration)
    if (!current.length) {
      current = [note]
      clusterEnd = noteEnd
    } else if (note.beat < clusterEnd - 1e-6 || Math.abs(note.beat - current[0].beat) <= 1e-6) {
      current.push(note)
      clusterEnd = Math.max(clusterEnd, noteEnd)
    } else {
      clusters.push(current)
      current = [note]
      clusterEnd = noteEnd
    }
  }
  if (current.length) clusters.push(current)

  let chordGroups = clusters.filter(group => group.length >= 2)
  if (!chordGroups.length) chordGroups = [selected]

  const rootIds: string[] = []
  let linkedCount = 0
  for (const group of chordGroups) {
    group.sort((a, b) => a.frequency - b.frequency || a.beat - b.beat || a.id.localeCompare(b.id))
    const originalFrequencies = group.map(note => note.frequency)
    const root = group[0]
    delete root.parentId
    delete root.ratio
    delete root.edoPitchOverride
    rootIds.push(root.id)

    const connected = [0]
    const remaining = new Set<number>()
    for (let i = 1; i < group.length; i++) remaining.add(i)
    const depth = new Array<number>(group.length).fill(0)

    while (remaining.size > 0) {
      let best: { parentIndex: number; childIndex: number; ratio: RatioSpec; cost: number } | null = null
      for (const parentIndex of connected) {
        for (const childIndex of remaining) {
          const fromHz = originalFrequencies[parentIndex]
          const toHz = originalFrequencies[childIndex]
          const unsigned = inferAdjacentIntervalRatio(fromHz, toHz)
          const ratio: RatioSpec = { ...unsigned, direction: toHz >= fromHz ? 'up' : 'down' }
          const cost = chordEdgeCost(fromHz, toHz, ratio, depth[parentIndex])
          if (!best || cost < best.cost - 1e-9) {
            best = { parentIndex, childIndex, ratio, cost }
          }
        }
      }
      if (!best) break
      const child = group[best.childIndex]
      child.parentId = group[best.parentIndex].id
      child.ratio = best.ratio
      delete child.edoPitchOverride
      connected.push(best.childIndex)
      remaining.delete(best.childIndex)
      depth[best.childIndex] = depth[best.parentIndex] + 1
      linkedCount++
    }
  }

  recalculateRatioDescendants(indexNoteRelationships(track.notes), rootIds)
  return { chordCount: chordGroups.length, linkedCount, rootIds }
}
