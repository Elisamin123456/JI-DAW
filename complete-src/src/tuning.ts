import { primeFactors } from './ratio'
import { defaultRegularTemperament, regularScaleIntervals, wellTemperamentCents } from './temperament'
import type { JiNote, JiPreset, JiProject, KeyboardMapping, RatioSpec, TuningInterval, TuningSettings, TuningSystem } from './types'

export type Fraction = [number, number]

export const TONIC_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const
export const NATURAL_PITCH_CLASSES = [0, 2, 4, 5, 7, 9, 11] as const
export const PITCH_MODES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  ionian: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], aeolian: [0, 2, 3, 5, 7, 8, 10], locrian: [0, 1, 3, 5, 6, 8, 10],
  'major-pentatonic': [0, 2, 4, 7, 9], 'minor-pentatonic': [0, 3, 5, 7, 10]
}

const TONIC_SPELLINGS = [
  [0, 0], [0, 1], [1, 0], [2, -1], [2, 0], [3, 0],
  [3, 1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]
] as const

// 十二个位置分别写作：1、♯1、2、♭3、3、4、♯4、5、♭6、6、♭7、7。
const RELATIVE_LETTER_STEPS = [0, 0, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6] as const
const MINOR_PROFILES = new Set(['dorian', 'phrygian', 'aeolian', 'locrian', 'minor-pentatonic'])
const MODE_LETTER_OVERRIDES: Record<string, Partial<Record<number, number>>> = {
  phrygian: { 1: 1 },
  locrian: { 1: 1, 6: 4 }
}

export const LEGACY_PITCH_RATIOS: Fraction[] = [[1, 1], [16, 15], [9, 8], [6, 5], [5, 4], [4, 3], [45, 32], [3, 2], [8, 5], [5, 3], [9, 5], [15, 8]]

export const JI_PRESET_NAMES: Record<JiPreset, string> = {
  duodene: 'Duodene',
  ptolemy: "Ptolemy's intense diatonic",
  pythagorean: '毕达哥拉斯律 (Pythagorean)',
  'septimal-ji': '7-limit JI'
}

const JI_PRESET_RATIOS: Record<JiPreset, ReadonlyArray<Fraction | undefined>> = {
  duodene: LEGACY_PITCH_RATIOS,
  ptolemy: [[1, 1], , [9, 8], , [5, 4], [4, 3], , [3, 2], , [5, 3], , [15, 8]],
  pythagorean: [[1, 1], [2187, 2048], [9, 8], [32, 27], [81, 64], [4, 3], [729, 512], [3, 2], [128, 81], [27, 16], [16, 9], [243, 128]],
  'septimal-ji': [[1, 1], [16, 15], [9, 8], [7, 6], [5, 4], [4, 3], [7, 5], [3, 2], [8, 5], [5, 3], [7, 4], [15, 8]]
}

export function jiPresetIntervals(tuning: Pick<TuningSource, 'jiPreset' | 'pitchRatios' | 'pitchNames' | 'pitchMode' | 'pitchTonic'>) {
  const ratios = tuning.jiPreset ? JI_PRESET_RATIOS[tuning.jiPreset] : tuning.pitchRatios
  return (PITCH_MODES[tuning.pitchMode] ?? PITCH_MODES.chromatic).flatMap(index => {
    const ratio = ratios[index]
    if (!ratio) return []
    const [numerator, denominator] = ratio
    const spelling = pitchNameForOffset(tuning.pitchTonic, index, tuning.pitchMode)
    return [{ index, numerator, denominator, spelling, name: tuning.pitchNames?.[index]?.trim() || spelling }]
  })
}

function gcd(a: number, b: number): number {
  a = Math.abs(Math.trunc(a)); b = Math.abs(Math.trunc(b))
  while (b) [a, b] = [b, a % b]
  return a || 1
}

function reduce([numerator, denominator]: Fraction): Fraction {
  const divisor = gcd(numerator, denominator)
  return [numerator / divisor, denominator / divisor]
}

function multiply(left: Fraction, right: Fraction): Fraction {
  return reduce([left[0] * right[0], left[1] * right[1]])
}

function octaveReduce(ratio: Fraction): Fraction {
  let [numerator, denominator] = reduce(ratio)
  while (numerator < denominator) numerator *= 2
  while (numerator >= denominator * 2) denominator *= 2
  return reduce([numerator, denominator])
}

function interval(root: Fraction, ratio: Fraction): Fraction {
  return octaveReduce(multiply(root, ratio))
}

function majorTriad(root: Fraction): [Fraction, Fraction, Fraction] {
  return [root, interval(root, [5, 4]), interval(root, [3, 2])]
}

function minorTriad(root: Fraction): [Fraction, Fraction, Fraction] {
  return [root, interval(root, [6, 5]), interval(root, [3, 2])]
}

function majorProfile(): Fraction[] {
  const tonic: Fraction = [1, 1]
  const subdominantRoot = interval(tonic, [2, 3])
  const dominantRoot = interval(tonic, [3, 2])
  const [, majorThird, dominant] = majorTriad(tonic)
  const [, sixth] = majorTriad(subdominantRoot)
  const [, leadingTone, second] = majorTriad(dominantRoot)
  const raisedTonic = interval(sixth, [5, 4]) // A 大三和弦的三音：C♯ = 25/24（以 C 为例）
  return [
    tonic, raisedTonic, second, minorTriad(tonic)[1], majorThird, subdominantRoot,
    interval(second, [5, 4]), dominant, minorTriad(subdominantRoot)[1], sixth,
    [7, 4], // 主和弦的协和七度：C7 的 B♭ = 7/4
    leadingTone
  ]
}

function minorProfile(): Fraction[] {
  const tonic: Fraction = [1, 1]
  const subdominantRoot = interval(tonic, [2, 3])
  const dominantRoot = interval(tonic, [3, 2])
  const [, minorThird, dominant] = minorTriad(tonic)
  const [, naturalSixth] = minorTriad(subdominantRoot)
  const [, naturalSeventh, second] = minorTriad(dominantRoot)
  const [, melodicSixth] = majorTriad(subdominantRoot)
  const [, melodicSeventh] = majorTriad(dominantRoot)
  return [
    tonic, interval(melodicSixth, [5, 4]), second, minorThird, majorTriad(tonic)[1], subdominantRoot,
    interval(second, [5, 4]), dominant, naturalSixth, melodicSixth, naturalSeventh, melodicSeventh
  ]
}

export function tuningProfile(mode: string): 'major' | 'minor' {
  return MINOR_PROFILES.has(mode) ? 'minor' : 'major'
}

export function generateTwelveToneRatios(mode: string): Fraction[] {
  const ratios = (tuningProfile(mode) === 'minor' ? minorProfile() : majorProfile()).map(([numerator, denominator]) => [numerator, denominator] as Fraction)
  if (mode === 'phrygian' || mode === 'locrian') ratios[1] = [16, 15] // 降二度，而不是升一度
  if (mode === 'locrian') ratios[6] = [64, 45] // 减五度，而不是增四度
  return ratios
}

export interface PitchClassSpelling { letter: number; accidental: number }

export function pitchClassSpelling(tonicPitchClass: number, semitonesFromTonic: number, mode = 'chromatic'): PitchClassSpelling {
  const tonic = TONIC_SPELLINGS[((tonicPitchClass % 12) + 12) % 12]
  const offset = ((semitonesFromTonic % 12) + 12) % 12
  const letterStep = MODE_LETTER_OVERRIDES[mode]?.[offset] ?? RELATIVE_LETTER_STEPS[offset]
  const letter = (tonic[0] + letterStep) % 7
  const pitchClass = (tonicPitchClass + offset) % 12
  let accidental = pitchClass - NATURAL_PITCH_CLASSES[letter]
  while (accidental > 6) accidental -= 12
  while (accidental < -6) accidental += 12
  return { letter, accidental }
}

export function pitchNameForOffset(tonicPitchClass: number, semitonesFromTonic: number, mode = 'chromatic'): string {
  const spelling = pitchClassSpelling(tonicPitchClass, semitonesFromTonic, mode)
  const accidental = spelling.accidental > 0 ? '♯'.repeat(spelling.accidental) : '♭'.repeat(-spelling.accidental)
  return `${'CDEFGAB'[spelling.letter]}${accidental}`
}

export type TuningSource = Pick<JiProject, 'pitchRatios' | 'pitchNames' | 'pitchMode' | 'pitchTonic' | 'tuningSystem' | 'tuningEdo' | 'tuningIntervals'> & TuningSettings
export type TuningHarmonizationSource = Pick<JiProject, 'pitchTonic' | 'tuningSystem' | 'tuningEdo' | 'harmonizeRatiosToEdo'> & Partial<TuningSource>
export type EdoHarmonizationSource = TuningHarmonizationSource
export interface TuningPitch { value: number; name: string; cents: number; source: string; spelling?: string }

export const LEGACY_C4 = 440 * 2 ** (-9 / 12)
export const MIN_TUNING_PERIOD_CENTS = 1
export const MIN_TUNING_PERIOD = 2 ** (MIN_TUNING_PERIOD_CENTS / 1200)
const MAX_TUNING_GRID_LINES = 4096

export function tuningPeriod(tuning: TuningSettings & Partial<Pick<JiProject, 'tuningSystem'>>): number {
  if (tuning.tuningSystem === 'regular' || tuning.tuningSystem === 'well') return 2
  if (tuning.periodRatio) return tuning.periodRatio[0] / tuning.periodRatio[1]
  return tuning.periodCents === undefined ? 2 : 2 ** (tuning.periodCents / 1200)
}

export function tuningIntervalRatio(interval: TuningInterval, edo: number, period: number): number {
  if (interval.numerator !== undefined && interval.denominator !== undefined) return interval.numerator / interval.denominator
  if (interval.cents !== undefined) return 2 ** (interval.cents / 1200)
  return interval.steps === undefined ? 1 : period ** (interval.steps / edo)
}

function edoDivisions(tuning: Pick<JiProject, 'tuningEdo'>): number {
  return Math.min(9999, Math.max(2, Math.round(Number(tuning.tuningEdo) || 12)))
}

/** 音级索引按文件顺序排列，网格绘制另行按频率排序。 */
export function tuningScaleIntervals(tuning: TuningSource): TuningInterval[] {
  if (tuning.tuningSystem === 'preset' || !tuning.tuningSystem) {
    return jiPresetIntervals(tuning).slice(1).map(({ numerator, denominator, name }) => ({ numerator, denominator, name }))
  }
  if (tuning.tuningSystem === 'well') {
    return wellTemperamentCents(tuning.wellPreset ?? 'werckmeister-iii').slice(1).map((cents, index) => ({
      cents, name: pitchNameForOffset(tuning.pitchTonic, index + 1)
    }))
  }
  if (tuning.tuningSystem === 'regular') {
    return regularScaleIntervals(tuning.regularTemperament ?? defaultRegularTemperament())
  }
  const intervals = tuning.tuningIntervals ?? []
  if (tuning.tuningSystem === 'edo' && !intervals.length) return Array.from({ length: edoDivisions(tuning) - 1 }, (_, index) => ({ steps: index + 1 }))
  return intervals
}

export function keyboardScaleDegree(mapping: KeyboardMapping, key: number, scaleSize: number): number | undefined {
  const offset = key - mapping.middleKey
  if (!mapping.degrees.length) return offset
  const repeats = Math.floor(offset / mapping.degrees.length)
  const degree = mapping.degrees[offset - repeats * mapping.degrees.length]
  return degree == null ? undefined : degree + repeats * (mapping.periodDegree || scaleSize)
}

function scaleDegreeRatio(degree: number, intervals: TuningInterval[], edo: number, period: number): number {
  const size = intervals.length + 1, repeats = Math.floor(degree / size)
  const index = degree - repeats * size
  return (index === 0 ? 1 : tuningIntervalRatio(intervals[index - 1], edo, period)) * period ** repeats
}

export function tuningTonicFrequency(tuning: Pick<JiProject, 'pitchTonic'> & TuningSettings & Partial<TuningSource>): number {
  const legacyTonic = LEGACY_C4 * 2 ** (tuning.pitchTonic / 12)
  const mapping = tuning.keyboardMapping
  if (!mapping) return tuning.referenceHz ?? legacyTonic
  if (mapping.keyFrequencies) return mapping.keyFrequencies[mapping.middleKey] ?? tuning.referenceHz ?? legacyTonic
  const intervals = tuningScaleIntervals(tuning as TuningSource)
  const degree = keyboardScaleDegree(mapping, mapping.referenceKey, intervals.length + 1)
  if (degree === undefined) return legacyTonic
  const reference = tuning.referenceHz ?? 440 * 2 ** ((mapping.referenceKey - 69) / 12)
  return reference / scaleDegreeRatio(degree, intervals, edoDivisions(tuning as TuningSource), tuningPeriod(tuning))
}

/** undefined 表示该 MIDI 键未映射或位于映射范围之外。 */
export function keyboardFrequency(key: number, tuning: TuningSource): number | undefined {
  if (!Number.isInteger(key) || key < 0 || key > 127) return undefined
  const mapping = tuning.keyboardMapping
  if (mapping && (key < mapping.firstKey || key > mapping.lastKey)) return undefined
  if (mapping?.keyFrequencies) return mapping.keyFrequencies[key] ?? undefined
  const intervals = tuningScaleIntervals(tuning)
  const degree = mapping ? keyboardScaleDegree(mapping, key, intervals.length + 1) : key - (60 + tuning.pitchTonic)
  if (degree === undefined) return undefined
  return tuningTonicFrequency(tuning) * scaleDegreeRatio(degree, intervals, edoDivisions(tuning), tuningPeriod(tuning))
}

export function tuningHarmonizationActive(tuning: { harmonizeRatiosToEdo?: boolean }): boolean {
  return Boolean(tuning.harmonizeRatiosToEdo)
}

export function edoHarmonizationActive(tuning: EdoHarmonizationSource): boolean {
  return tuning.tuningSystem === 'edo' && tuningHarmonizationActive(tuning)
}

/** 把独立音符投影到以当前调式主音为基准的最近 N-EDO 格点。 */
export function nearestEdoGridFrequency(frequency: number, tuning: EdoHarmonizationSource): number {
  if (!edoHarmonizationActive(tuning)) return frequency
  const edo = edoDivisions(tuning), period = tuningPeriod(tuning), tonic = tuningTonicFrequency(tuning)
  const steps = Math.round(Math.log(frequency / tonic) / Math.log(period) * edo)
  return tonic * period ** (steps / edo)
}

export function ratioEdoSteps(ratio: RatioSpec, tuning: EdoHarmonizationSource): number {
  const value = ratio.direction === 'up' ? ratio.numerator / ratio.denominator : ratio.denominator / ratio.numerator
  return Math.round(Math.log(value) / Math.log(tuningPeriod(tuning)) * edoDivisions(tuning))
}

export interface EdoGridPosition {
  edo: number
  step: number
  absoluteStep: number
  lowerTonicFrequency: number
}

export function edoGridPosition(frequency: number, tuning: EdoHarmonizationSource): EdoGridPosition {
  const edo = edoDivisions(tuning), period = tuningPeriod(tuning), tonic = tuningTonicFrequency(tuning)
  const absoluteStep = Math.round(Math.log(frequency / tonic) / Math.log(period) * edo)
  const cycle = Math.floor(absoluteStep / edo)
  return { edo, step: absoluteStep - cycle * edo, absoluteStep, lowerTonicFrequency: tonic * period ** cycle }
}

export function customPitchName(tonic: number, interval: TuningInterval, _system: TuningSystem, edo = 12, period = 2): string {
  if (interval.name?.trim()) return interval.name.trim()
  const octaves = Math.log2(tuningIntervalRatio(interval, edo, period))
  return pitchNameForOffset(tonic, Math.round(octaves * 12))
}

export function tuningPitches(tuning: TuningSource): TuningPitch[] {
  const system = tuning.tuningSystem ?? 'preset'
  const period = Math.max(MIN_TUNING_PERIOD, tuningPeriod(tuning)), edo = edoDivisions(tuning)
  const root = tuning.pitchNames?.[0]?.trim() || pitchNameForOffset(tuning.pitchTonic, 0, tuning.pitchMode)
  const pitches: TuningPitch[] = [{ value: 1, source: system === 'edo' ? '0 步' : '1/1', name: root, cents: 0 }]
  const unique = new Set([0])
  const intervals: Array<TuningInterval & { spelling?: string }> = system === 'preset'
    ? jiPresetIntervals(tuning).slice(1)
    : tuningScaleIntervals(tuning)
  for (const interval of intervals) {
    const ratio = tuningIntervalRatio(interval, edo, period)
    if (!Number.isFinite(ratio) || ratio <= 0) continue
    const cycles = Math.floor(Math.log(ratio) / Math.log(period))
    const value = ratio / period ** cycles
    const cents = 1200 * Math.log2(value), key = Math.round(cents * 1e6)
    if (unique.has(key) || Math.abs(value / period - 1) < 1e-12) continue
    unique.add(key)
    const source = interval.numerator !== undefined ? `${interval.numerator}/${interval.denominator}`
      : interval.cents !== undefined ? `${Number(interval.cents.toFixed(5))}¢` : `${interval.steps}/${edo} EDO`
    const name = customPitchName(tuning.pitchTonic, interval, system === 'preset' ? 'ratio' : system, edo, period)
    pitches.push({ value, source, name, cents, spelling: interval.spelling })
  }
  if (system === 'preset') pitches[0].spelling = pitchNameForOffset(tuning.pitchTonic, 0, tuning.pitchMode)
  return pitches.sort((left, right) => left.value - right.value)
}

function gridPitch(frequency: number, tuning: TuningSource, pitches: TuningPitch[]) {
  const position = Math.log2(frequency / tuningTonicFrequency(tuning))
  const period = Math.log2(tuningPeriod(tuning))
  for (const pitch of pitches) {
    const octave = Math.round((position - Math.log2(pitch.value)) / period)
    if (Math.abs(position - octave * period - Math.log2(pitch.value)) * 1200 < .1) return { pitch, octave }
  }
  return undefined
}

function spellingOctave(spelling: string, frequency: number): number {
  const match = /^([A-G])([♯♭]*)$/.exec(spelling)
  const midi = 69 + 12 * Math.log2(frequency / 440)
  if (!match) return Math.floor((Math.round(midi)) / 12) - 1
  const letter = 'CDEFGAB'.indexOf(match[1])
  const alteration = [...match[2]].reduce((sum, char) => sum + (char === '♯' ? 1 : -1), 0)
  return Math.round((midi - NATURAL_PITCH_CLASSES[letter] - alteration) / 12) - 1
}

function spelledFrequencyName(spelling: string, frequency: number, dimension = '', octave = spellingOctave(spelling, frequency)): string {
  return `${spelling}${octave}${dimension}`
}

/** Names shared by tuning tables and note inspectors. Grid labels take priority. */
export function tuningFrequencyName(frequency: number, tuning: TuningSource, pitches = tuningPitches(tuning)): string {
  const tonic = tuningTonicFrequency(tuning)
  const position = Math.log2(frequency / tonic)
  if (tuning.tuningSystem === 'edo') {
    const edo = Math.max(2, Math.round(Number(tuning.tuningEdo) || 12))
    const period = tuningPeriod(tuning), span = Math.log2(period)
    const absoluteStep = Math.round(position / span * edo)
    if (Math.abs(position - absoluteStep * span / edo) * 1200 < .1) {
      const steps = ((absoluteStep % edo) + edo) % edo
      const interval = steps === 0 ? { steps, name: tuning.pitchNames?.[0] } : tuning.tuningIntervals.find(item => item.steps === steps) ?? { steps }
      const name = customPitchName(tuning.pitchTonic, interval, 'edo', edo, period)
      return spelledFrequencyName(name, frequency)
    }
  }
  const match = gridPitch(frequency, tuning, pitches)
  if (match) {
    return spelledFrequencyName(match.pitch.name, frequency)
  }
  const semitone = Math.round(position * 12)
  return spelledFrequencyName(pitchNameForOffset(tuning.pitchTonic, semitone, tuning.pitchMode), frequency)
}

const NATURAL_FIFTHS = [0, 2, 4, -1, 1, 3, 5]
const FIFTH_LETTERS = [0, 4, 1, 5, 2, 6, 3]
const PRIME_FIFTHS = new Map([[2, 0], [3, 1], [5, 4], [7, -2], [11, -1], [13, 3]])
function primeFifths(prime: number): number {
  const cached = PRIME_FIFTHS.get(prime); if (cached !== undefined) return cached
  const position = Math.log2(prime)
  let best = 0, distance = Infinity
  for (let fifths = -7; fifths <= 7; fifths++) {
    const difference = position - fifths * Math.log2(3 / 2)
    const error = Math.abs(difference - Math.round(difference))
    if (error < distance) { best = fifths; distance = error }
  }
  PRIME_FIFTHS.set(prime, best); return best
}

function fifthsForSpelling(spelling: string): number {
  const match = /^([A-G])([♯♭]*)$/.exec(spelling)!
  return NATURAL_FIFTHS['CDEFGAB'.indexOf(match[1])] + [...match[2]].reduce((sum, char) => sum + (char === '♯' ? 7 : -7), 0)
}

/** Resolve an exact ratio chain before assigning a dimension. Cancelling prime
 * factors must not leave the dimension of an intermediate edge on the label. */
export function tuningNoteName(note: JiNote, notes: ReadonlyMap<string, JiNote>, tuning: TuningSource, frequency = note.frequency, pitches = tuningPitches(tuning)): string {
  const ordinary = tuningFrequencyName(frequency, tuning, pitches)
  const system = tuning.tuningSystem
  if (frequency !== note.frequency && (system === 'well' || system === 'preset' || system === 'ratio' || system === 'cents')) return ordinary
  if (!note.parentId || !note.ratio || gridPitch(note.frequency, tuning, pitches)) return ordinary
  const exponents = new Map<number, number>(), visited = new Set<string>()
  const add = (integer: number, sign: number) => {
    for (const [prime, exponent] of primeFactors(integer)) exponents.set(prime, (exponents.get(prime) || 0) + exponent * sign)
  }
  let root = note, relativeOctaves = 0
  while (root.parentId && root.ratio) {
    if (visited.has(root.id)) return ordinary
    visited.add(root.id)
    const parent = notes.get(root.parentId); if (!parent) return ordinary
    const sign = root.ratio.direction === 'down' ? -1 : 1
    add(root.ratio.numerator, sign); add(root.ratio.denominator, -sign)
    relativeOctaves += sign * Math.log2(root.ratio.numerator / root.ratio.denominator)
    root = parent
  }
  const anchor = gridPitch(root.frequency, tuning, pitches)
  const rational = anchor && /^(\d+)\/(\d+)$/.exec(anchor.pitch.source)
  let fifths: number
  if (rational) {
    add(Number(rational[1]), 1); add(Number(rational[2]), -1)
    fifths = fifthsForSpelling(pitchNameForOffset(tuning.pitchTonic, 0))
  } else {
    const offset = Math.round(12 * Math.log2(root.frequency / tuningTonicFrequency(tuning)))
    fifths = fifthsForSpelling(pitchNameForOffset(tuning.pitchTonic, offset, tuning.pitchMode))
  }
  let dimension = 2
  for (const [prime, exponent] of exponents) if (exponent) { fifths += primeFifths(prime) * exponent; dimension = Math.max(dimension, prime) }
  const letter = FIFTH_LETTERS[((fifths % 7) + 7) % 7]
  const accidental = (fifths - NATURAL_FIFTHS[letter]) / 7
  const spelling = Math.abs(accidental) <= 2
    ? `${'CDEFGAB'[letter]}${accidental > 0 ? '♯'.repeat(accidental) : '♭'.repeat(-accidental)}`
    : pitchNameForOffset(tuning.pitchTonic, Math.round(12 * Math.log2(frequency / tuningTonicFrequency(tuning))), tuning.pitchMode)
  const superscript = [...String(dimension)].map(digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(digit)]).join('')
  const rootOffset = Math.round(12 * Math.log2(root.frequency / tuningTonicFrequency(tuning)))
  const rootSpelling = anchor?.pitch.spelling ?? pitchNameForOffset(tuning.pitchTonic, rootOffset, tuning.pitchMode)
  const octave = spellingOctave(rootSpelling, root.frequency) + Math.floor(relativeOctaves + 1e-9)
  return spelledFrequencyName(spelling, frequency, superscript, octave)
}

export function* tuningGrid(tuning: TuningSource, low: number, high: number, pitches = tuningPitches(tuning)): IterableIterator<{ frequency: number; tonic: boolean }> {
  if (!(low > 0) || !Number.isFinite(high) || high < low) return
  const tonic = tuningTonicFrequency(tuning), period = tuningPeriod(tuning)
  const frequencies = tuning.keyboardMapping?.keyFrequencies
  if (frequencies) {
    const visible = [...new Set(frequencies)].filter((hz): hz is number => hz !== null && hz >= low && hz <= high)
    for (const frequency of visible.sort((a, b) => a - b)) yield { frequency, tonic: frequency === tonic }
    return
  }
  if (!(tonic > 0) || !Number.isFinite(tonic) || period < MIN_TUNING_PERIOD || !pitches.length) return
  const logTonic = Math.log2(tonic), logPeriod = Math.log2(period)
  const firstCycle = Math.floor((Math.log2(low) - logTonic) / logPeriod)
  const lastCycle = Math.ceil((Math.log2(high) - logTonic) / logPeriod)
  if (!Number.isSafeInteger(firstCycle) || !Number.isSafeInteger(lastCycle)) return
  const cycles = lastCycle - firstCycle + 1
  const cycleStep = Math.ceil(cycles / MAX_TUNING_GRID_LINES)
  const visibleCycles = Math.ceil(cycles / cycleStep)
  const pitchStep = Math.ceil(pitches.length / Math.floor(MAX_TUNING_GRID_LINES / visibleCycles))
  for (let cycle = firstCycle; cycle <= lastCycle; cycle += cycleStep) {
    const base = tonic * period ** cycle
    for (let degree = 0; degree < pitches.length; degree += pitchStep) {
      const { value } = pitches[degree]
      const frequency = Number.isFinite(base) && base > 0 ? base * value : 2 ** (logTonic + cycle * logPeriod + Math.log2(value))
      if (frequency >= low && frequency <= high) yield { frequency, tonic: value === 1 }
    }
  }
}

export function createNearestTunedFrequency(tuning: TuningSource, useKeyboardFrequencies = true): (frequency: number) => number {
  const keyFrequencies = useKeyboardFrequencies ? tuning.keyboardMapping?.keyFrequencies : undefined
  const tonic = tuningTonicFrequency(tuning), period = tuningPeriod(tuning)
  const bases = !keyFrequencies && tonic > 0 && Number.isFinite(tonic) && period > 1
    ? tuningPitches(tuning).map(pitch => tonic * pitch.value) : []
  const logPeriod = Math.log(period)

  return frequency => {
    let best = frequency, bestDistance = Infinity
    const consider = (candidate: number) => {
      if (candidate < 8 || candidate > 24000 || !Number.isFinite(candidate)) return
      const distance = Math.abs(Math.log2(frequency / candidate))
      if (distance < bestDistance || (distance === bestDistance && candidate < best)) { best = candidate; bestDistance = distance }
    }
    if (keyFrequencies) {
      for (const hz of keyFrequencies) if (hz !== null) consider(hz)
    } else if (frequency > 0) {
      const target = Math.min(24000, Math.max(8, frequency))
      for (const base of bases) {
        const cycle = Math.floor(Math.log(target / base) / logPeriod)
        consider(base * period ** cycle)
        consider(base * period ** (cycle + 1))
      }
    }
    return best
  }
}

export function nearestTunedFrequency(frequency: number, tuning: TuningSource): number {
  return createNearestTunedFrequency(tuning)(frequency)
}

export function tunedFrequencyForMidiPitch(midiPitch: number, tuning: TuningSource): number {
  if (tuning.keyboardMapping) return keyboardFrequency(midiPitch, tuning) ?? NaN
  return nearestTunedFrequency(440 * 2 ** ((midiPitch - 69) / 12), tuning)
}
