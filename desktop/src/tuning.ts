import { normalizeRatio, primeFactors } from './ratio'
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

const MINOR_PROFILES = new Set(['dorian', 'phrygian', 'aeolian', 'locrian', 'minor-pentatonic'])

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
    const spelling = rationalSpelling(tuning.pitchTonic, numerator, denominator)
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

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
const NATURAL_FIFTHS = [0, 2, 4, -1, 1, 3, 5]
const NATURAL_TWOS = [0, -3, -6, 2, -1, -4, -7]
const FIFTH_LETTERS = [0, 4, 1, 5, 2, 6, 3]
// Coordinates are exponents of 2 and 3 relative to C0.
interface PitchVector { octaves: number; fifths: number }
const FJS_TOLERANCE = Math.log2(65 / 63)
const LOG_THREE = Math.log2(3)
const primeVectors = new Map<number, PitchVector>([
  [2, { octaves: 1, fifths: 0 }], [3, { octaves: 0, fifths: 1 }]
])
const mod = (value: number, period: number) => ((value % period) + period) % period
const centralFifths = (fifths: number) => mod(fifths + 5, 12) - 5

function fjsPrimeVector(prime: number): PitchVector {
  const cached = primeVectors.get(prime)
  if (cached) return cached
  const position = Math.log2(prime)
  for (let abs = 0; ; abs++) {
    for (const fifths of abs ? [abs, -abs] : [0]) {
      const octaves = Math.round(position - fifths * LOG_THREE)
      if (Math.abs(position - (octaves + fifths * LOG_THREE)) < FJS_TOLERANCE) {
        const vector = { octaves, fifths }
        primeVectors.set(prime, vector)
        return vector
      }
    }
  }
}

function parseSpelling(spelling: string): PitchClassSpelling | undefined {
  const match = /^([A-G])(♯*|♭*)$/.exec(spelling)
  if (!match) return undefined
  return { letter: 'CDEFGAB'.indexOf(match[1]), accidental: match[2].startsWith('♭') ? -match[2].length : match[2].length }
}

function fifthsForSpelling(spelling: string): number | undefined {
  const pitch = parseSpelling(spelling)
  return pitch && NATURAL_FIFTHS[pitch.letter] + 7 * pitch.accidental
}

const TONIC_FIFTHS = TONIC_NAMES.map(name => fifthsForSpelling(name)!)
const tonicFifths = (tonic: number) => TONIC_FIFTHS[mod(tonic, 12)]

function classForFifths(fifths: number): PitchClassSpelling {
  const letter = FIFTH_LETTERS[mod(fifths, 7)]
  return { letter, accidental: (fifths - NATURAL_FIFTHS[letter]) / 7 }
}

function formatSpelling({ letter, accidental }: PitchClassSpelling): string {
  return LETTERS[letter] + (accidental > 0 ? '♯' : '♭').repeat(Math.abs(accidental))
}

export function spellingForFifths(fifths: number): string {
  return formatSpelling(classForFifths(fifths))
}

function vectorForPitch(letter: number, accidental: number, octave: number): PitchVector {
  return {
    octaves: octave + NATURAL_TWOS[letter] - 11 * accidental,
    fifths: NATURAL_FIFTHS[letter] + 7 * accidental
  }
}

function addRatio(exponents: Map<number, number>, numerator: number, denominator: number, direction: RatioSpec['direction'] = 'up', powerScale = 1) {
  const sign = direction === 'down' ? -powerScale : powerScale
  for (const [prime, power] of primeFactors(numerator)) exponents.set(prime, (exponents.get(prime) ?? 0) + sign * power)
  for (const [prime, power] of primeFactors(denominator)) exponents.set(prime, (exponents.get(prime) ?? 0) - sign * power)
}

function spellFactors({ octaves, fifths }: PitchVector, exponents: ReadonlyMap<number, number>): ResolvedPitch {
  let primeLimit = 1
  for (const [prime, power] of exponents) {
    if (!power) continue
    const vector = fjsPrimeVector(prime)
    octaves += vector.octaves * power
    fifths += vector.fifths * power
    primeLimit = Math.max(primeLimit, prime)
  }
  const { letter, accidental } = classForFifths(fifths)
  return { letter, accidental, octave: octaves - NATURAL_TWOS[letter] + 11 * accidental, primeLimit }
}

export function rationalSpelling(tonicPitchClass: number, numerator: number, denominator: number, direction: RatioSpec['direction'] = 'up'): string {
  const exponents = new Map<number, number>()
  addRatio(exponents, numerator, denominator, direction)
  const { letter, accidental } = parseSpelling(TONIC_NAMES[mod(tonicPitchClass, 12)])!
  return formatSpelling(spellFactors(vectorForPitch(letter, accidental, 0), exponents))
}

export function spellPrimeExponents(tonicPitchClass: number, exponents: ReadonlyMap<number, number>): { spelling: string; primeLimit: number } {
  const { letter, accidental } = parseSpelling(TONIC_NAMES[mod(tonicPitchClass, 12)])!
  const resolved = spellFactors(vectorForPitch(letter, accidental, 0), exponents)
  return { spelling: formatSpelling(resolved), primeLimit: resolved.primeLimit }
}

export function spellPrimeExponentsFromPitch(
  base: { step: string; accidental: number; octave: number },
  exponents: ReadonlyMap<number, number>
): { spelling: string; octave: number; primeLimit: number } {
  const letter = LETTERS.findIndex(step => step === base.step)
  if (letter < 0) throw new RangeError('基准音名必须为 C 到 B')
  const pitch = spellFactors(vectorForPitch(letter, base.accidental, base.octave), exponents)
  return { spelling: formatSpelling(pitch), octave: pitch.octave, primeLimit: pitch.primeLimit }
}

export type IntervalQuality = 'perfect' | 'major' | 'minor' | 'augmented' | 'diminished'
export type IntervalQualityMarker = Exclude<IntervalQuality, 'perfect'>

function normalizedUnsignedRatio(ratio: Pick<RatioSpec, 'numerator' | 'denominator'>): [number, number] {
  let [numerator, denominator] = normalizeRatio(ratio.numerator, ratio.denominator)
  if (numerator < denominator) [numerator, denominator] = [denominator, numerator]
  return [numerator, denominator]
}

/** 最高质数限 P 仅位于约分后分子（上泛音音程）时返回 true。 */
export function isOtonalInterval(ratio: Pick<RatioSpec, 'numerator' | 'denominator'>): boolean {
  const [numerator, denominator] = normalizedUnsignedRatio(ratio)
  const numeratorLimit = primeFactors(numerator).at(-1)?.[0] ?? 1
  const denominatorLimit = primeFactors(denominator).at(-1)?.[0] ?? 1
  return numeratorLimit > denominatorLimit
}

export function fjsIntervalFifths(ratio: Pick<RatioSpec, 'numerator' | 'denominator'>): number {
  const [numerator, denominator] = normalizedUnsignedRatio(ratio)
  let fifths = 0
  for (const [prime, power] of primeFactors(numerator)) fifths += fjsPrimeVector(prime).fifths * power
  for (const [prime, power] of primeFactors(denominator)) fifths -= fjsPrimeVector(prime).fifths * power
  return fifths
}

export function fjsIntervalQuality(ratio: Pick<RatioSpec, 'numerator' | 'denominator'>): IntervalQuality {
  const fifths = fjsIntervalFifths(ratio)
  if (fifths >= -1 && fifths <= 1) return 'perfect'
  if (fifths >= 2 && fifths <= 5) return 'major'
  if (fifths <= -2 && fifths >= -5) return 'minor'
  return fifths >= 6 ? 'augmented' : 'diminished'
}

/**
 * 和音图空心圆音程性质标记规则：
 * - 最高质数位于分母：标记（纯音程按大音程标）。
 * - 最高质数位于分子且为增/减音程：标记。
 * - 其余情况免标。
 */
export function intervalQualityMarker(ratio: Pick<RatioSpec, 'numerator' | 'denominator'>): IntervalQualityMarker | null {
  const [numerator, denominator] = normalizedUnsignedRatio(ratio)
  const numeratorLimit = primeFactors(numerator).at(-1)?.[0] ?? 1
  const denominatorLimit = primeFactors(denominator).at(-1)?.[0] ?? 1
  if (numeratorLimit === denominatorLimit) return null
  const quality = fjsIntervalQuality(ratio)
  if (denominatorLimit > numeratorLimit) {
    return quality === 'perfect' ? 'major' : quality
  }
  return quality === 'augmented' || quality === 'diminished' ? quality : null
}

export function pitchClassSpelling(tonicPitchClass: number, semitonesFromTonic: number, mode = 'chromatic'): PitchClassSpelling {
  const tonic = tonicFifths(tonicPitchClass), offset = mod(semitonesFromTonic, 12)
  const scale = PITCH_MODES[mode]
  const degree = scale?.length === 7 ? scale.indexOf(offset) : -1
  if (degree >= 0) {
    return classForFifths(tonic + NATURAL_FIFTHS[degree] + 7 * (offset - NATURAL_PITCH_CLASSES[degree]))
  }
  // Seven is its own inverse modulo twelve. Prefer the closest fifths to the tonic on ties.
  const nearest = tonic + centralFifths(7 * offset)
  const local = classForFifths(nearest)
  const simple = classForFifths(centralFifths(nearest))
  return Math.abs(simple.accidental) < Math.abs(local.accidental) ? simple : local
}

export function pitchNameForOffset(tonicPitchClass: number, semitonesFromTonic: number, mode = 'chromatic'): string {
  return formatSpelling(pitchClassSpelling(tonicPitchClass, semitonesFromTonic, mode))
}

export type TuningSource = Pick<JiProject, 'pitchRatios' | 'pitchNames' | 'pitchMode' | 'pitchTonic' | 'tuningSystem' | 'tuningEdo' | 'tuningIntervals'> & TuningSettings
export type TuningHarmonizationSource = Pick<JiProject, 'pitchTonic' | 'tuningSystem' | 'tuningEdo' | 'harmonizeRatiosToEdo'> & Partial<TuningSource>
export type EdoHarmonizationSource = TuningHarmonizationSource
export interface TuningPitch { value: number; name: string; cents: number; source: string; spelling?: string; fifths?: number }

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
export function tuningScaleIntervals(tuning: TuningSource): Array<TuningInterval & { spelling?: string; fifths?: number }> {
  if (tuning.tuningSystem === 'preset' || !tuning.tuningSystem) {
    return jiPresetIntervals(tuning).slice(1).map(({ numerator, denominator, name, spelling }) => ({ numerator, denominator, name, spelling }))
  }
  if (tuning.tuningSystem === 'well') {
    return wellTemperamentCents(tuning.wellPreset ?? 'werckmeister-iii').slice(1).map((cents, index) => {
      const spelling = pitchNameForOffset(tuning.pitchTonic, index + 1)
      return { cents, name: spelling, spelling }
    })
  }
  if (tuning.tuningSystem === 'regular') {
    const tonic = tonicFifths(tuning.pitchTonic)
    return regularScaleIntervals(tuning.regularTemperament ?? defaultRegularTemperament()).map(interval => {
      const spelling = spellingForFifths(tonic + interval.fifths)
      return { ...interval, name: spelling, spelling }
    })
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
  if (!Number.isSafeInteger(degree)) return NaN
  const size = intervals.length + 1, repeats = Math.floor(degree / size)
  const index = degree - repeats * size
  if (index < 0 || index >= size) return NaN
  return (index === 0 ? 1 : tuningIntervalRatio(intervals[index - 1], edo, period)) * period ** repeats
}

export function tuningTonicFrequency(tuning: Pick<JiProject, 'pitchTonic'> & TuningSettings & Partial<TuningSource>): number {
  const legacyTonic = LEGACY_C4 * 2 ** (tuning.pitchTonic / 12)
  const validHz = (value?: number | null) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
  const mapping = tuning.keyboardMapping
  if (!mapping) return validHz(tuning.referenceHz) ?? legacyTonic
  if (mapping.keyFrequencies) return validHz(mapping.keyFrequencies[mapping.middleKey]) ?? validHz(tuning.referenceHz) ?? legacyTonic
  const intervals = tuningScaleIntervals(tuning as TuningSource)
  const degree = keyboardScaleDegree(mapping, mapping.referenceKey, intervals.length + 1)
  if (degree === undefined) return legacyTonic
  const reference = validHz(tuning.referenceHz) ?? 440 * 2 ** ((mapping.referenceKey - 69) / 12)
  const ratio = scaleDegreeRatio(degree, intervals, edoDivisions(tuning as TuningSource), tuningPeriod(tuning))
  return validHz(reference / ratio) ?? legacyTonic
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
  if (!edoHarmonizationActive(tuning) || !(frequency > 0) || !Number.isFinite(frequency)) return frequency
  const edo = edoDivisions(tuning), period = tuningPeriod(tuning), tonic = tuningTonicFrequency(tuning)
  const logPeriod = Math.log(period)
  if (!(tonic > 0) || !Number.isFinite(tonic) || !(logPeriod > 0)) return frequency
  const steps = Math.round((Math.log(frequency) - Math.log(tonic)) / logPeriod * edo)
  const direct = tonic * period ** (steps / edo)
  const projected = direct > 0 && Number.isFinite(direct) ? direct : Math.exp(Math.log(tonic) + (steps / edo) * logPeriod)
  return projected > 0 && Number.isFinite(projected) ? projected : frequency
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
  return interval.name?.trim() || intervalSpelling(tonic, interval, edo, period)
}

function intervalSpelling(tonic: number, interval: TuningInterval, edo: number, period: number): string {
  if (interval.numerator !== undefined && interval.denominator !== undefined) {
    return rationalSpelling(tonic, interval.numerator, interval.denominator)
  }
  const octaves = Math.log2(tuningIntervalRatio(interval, edo, period))
  return pitchNameForOffset(tonic, Math.round(octaves * 12))
}

export function tuningPitches(tuning: TuningSource): TuningPitch[] {
  const system = tuning.tuningSystem ?? 'preset'
  const period = Math.max(MIN_TUNING_PERIOD, tuningPeriod(tuning)), edo = edoDivisions(tuning)
  const spelling = pitchNameForOffset(tuning.pitchTonic, 0, tuning.pitchMode)
  const root = tuning.pitchNames?.[0]?.trim() || spelling
  const pitches: TuningPitch[] = [{ value: 1, source: system === 'edo' ? '0 步' : '1/1', name: root, spelling, fifths: tonicFifths(tuning.pitchTonic), cents: 0 }]
  const unique = new Set([0])
  for (const interval of tuningScaleIntervals(tuning)) {
    const ratio = tuningIntervalRatio(interval, edo, period)
    if (!Number.isFinite(ratio) || ratio <= 0) continue
    const cycles = Math.floor(Math.log(ratio) / Math.log(period))
    const value = ratio / period ** cycles
    const cents = 1200 * Math.log2(value), key = Math.round(cents * 1e6)
    if (unique.has(key) || Math.abs(value / period - 1) < 1e-12) continue
    unique.add(key)
    const source = interval.numerator !== undefined ? `${interval.numerator}/${interval.denominator}`
      : interval.cents !== undefined ? `${Number(interval.cents.toFixed(5))}¢` : `${interval.steps}/${edo} EDO`
    const spelling = interval.spelling ?? intervalSpelling(tuning.pitchTonic, interval, edo, period)
    const name = interval.name?.trim() || spelling
    const fifths = interval.fifths !== undefined ? tonicFifths(tuning.pitchTonic) + interval.fifths : undefined
    pitches.push({ value, source, name, cents, spelling, fifths })
  }
  return pitches.sort((left, right) => left.value - right.value)
}

function gridPitch(frequency: number, tuning: TuningSource, pitches: TuningPitch[]) {
  const ratio = frequency / tuningTonicFrequency(tuning)
  if (!(ratio > 0) || !Number.isFinite(ratio)) return undefined
  const position = Math.log2(ratio)
  const period = Math.log2(tuningPeriod(tuning))
  if (!(period > 0) || !Number.isFinite(period)) return undefined
  for (const pitch of pitches) {
    const octave = Math.round((position - Math.log2(pitch.value)) / period)
    if (Math.abs(position - octave * period - Math.log2(pitch.value)) * 1200 < .1) return { pitch, octave }
  }
  return undefined
}

interface ResolvedPitch extends PitchClassSpelling {
  octave: number
  primeLimit: number
  name?: string
}

function spellingOctave(spelling: PitchClassSpelling, frequency: number): number {
  const midi = 69 + 12 * Math.log2(frequency / 440)
  return Math.round((midi - NATURAL_PITCH_CLASSES[spelling.letter] - spelling.accidental) / 12) - 1
}

function tonicVector(tuning: TuningSource): PitchVector {
  const pitch = parseSpelling(TONIC_NAMES[mod(tuning.pitchTonic, 12)])!
  return vectorForPitch(pitch.letter, pitch.accidental, spellingOctave(pitch, tuningTonicFrequency(tuning)))
}

function displayPitch(pitch: ResolvedPitch): string {
  if (pitch.name) return pitch.name + pitch.octave
  const suffix = pitch.primeLimit >= 5 ? [...String(pitch.primeLimit)].map(digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(digit)]).join('') : ''
  return formatSpelling(pitch) + pitch.octave + suffix
}

const smoothNumbers = Array.from({ length: 257 }, (_, n) => n > 0 && primeFactors(n).every(([p]) => p <= 31))

function smoothRatio(ratio: number, tolerance: number) {
  const octave = Math.floor(Math.log2(ratio))
  const value = ratio / 2 ** octave
  // Within 0.02 cents only the nearest numerator can qualify. For value >= 1
  // both n and d increase with d, so the first reduced hit minimizes n*d.
  for (let d = 1; d <= 256; d++) {
    if (!smoothNumbers[d]) continue
    const n = Math.round(value * d)
    if (n > 256) break
    if (smoothNumbers[n] && Math.abs(1200 * Math.log2(value * d / n)) < tolerance && gcd(n, d) === 1) {
      return { n, d, octave }
    }
  }
}

type GridMatch = ReturnType<typeof gridPitch>

function customGridName(pitch: TuningPitch | undefined, tuning: TuningSource): string | undefined {
  if (!pitch) return undefined
  if (pitch.name !== pitch.spelling) return pitch.name
  // An explicit label can coincide with the default spelling.
  if (pitch.value === 1) return tuning.pitchNames?.[0]?.trim() || undefined
  if (tuning.tuningSystem === 'preset' || !tuning.tuningSystem) {
    const ratios = tuning.jiPreset ? JI_PRESET_RATIOS[tuning.jiPreset] : tuning.pitchRatios
    return tuning.pitchNames?.some((name, i) => name.trim() === pitch.name && ratios[i]?.join('/') === pitch.source)
      ? pitch.name : undefined
  }
  if (tuning.tuningSystem === 'regular' || tuning.tuningSystem === 'well') return undefined
  return tuning.tuningIntervals?.some(interval => interval.name?.trim() === pitch.name &&
    Math.abs(Math.log2(tuningIntervalRatio(interval, edoDivisions(tuning), tuningPeriod(tuning)) / pitch.value)) < 1e-10)
    ? pitch.name : undefined
}

function rootVector(frequency: number, tuning: TuningSource, match: GridMatch, exponents: Map<number, number>): PitchVector {
  const period = tuningPeriod(tuning)
  const ratio = frequency / tuningTonicFrequency(tuning)
  if (!(ratio > 0) || !Number.isFinite(ratio)) {
    const midi = Math.round(69 + 12 * Math.log2(frequency / 440))
    const fallback = pitchClassSpelling(0, midi)
    return vectorForPitch(fallback.letter, fallback.accidental, spellingOctave(fallback, frequency))
  }
  const source = match && /^(\d+)\/(\d+)$/.exec(match.pitch.source)
  if (source) {
    const n = Number(source[1]), d = Number(source[2])
    // Grid values may already be reduced by one or more periods.
    const cycles = Math.round(Math.log(ratio * d / n) / Math.log(period))
    if (!cycles || period === 2 || tuning.periodRatio) {
      addRatio(exponents, n, d)
      if (cycles) {
        const [pn, pd] = period === 2 ? [2, 1] : tuning.periodRatio!
        addRatio(exponents, pn, pd, 'up', cycles)
      }
      return tonicVector(tuning)
    }
  }

  // Exact smooth rationals (within 0.02 cents) take priority over nearby 0.1-cent tempered grid hits.
  const smooth = smoothRatio(ratio, .02)
  if (smooth) {
    addRatio(exponents, smooth.n, smooth.d)
    exponents.set(2, (exponents.get(2) ?? 0) + smooth.octave)
    return tonicVector(tuning)
  }

  // Preserve the exact spelling of tempered grid points, including sparse EDO steps.
  const pitch = match?.pitch
  let spelling = pitch?.fifths !== undefined ? classForFifths(pitch.fifths) : parseSpelling(pitch?.spelling ?? '')
  if (!match && tuning.tuningSystem === 'edo') {
    const position = Math.log2(ratio), span = Math.log2(period), edo = edoDivisions(tuning)
    const step = Math.round(position / span * edo)
    if (Math.abs(position - step * span / edo) * 1200 < .1) {
      spelling = parseSpelling(intervalSpelling(tuning.pitchTonic, { steps: mod(step, edo) }, edo, period))
    }
  }

  spelling ??= pitchClassSpelling(tuning.pitchTonic, Math.round(12 * Math.log2(ratio)), tuning.pitchMode)
  return vectorForPitch(spelling.letter, spelling.accidental, spellingOctave(spelling, frequency))
}

function frequencyPitch(frequency: number, tuning: TuningSource, pitches: TuningPitch[]): ResolvedPitch {
  const match = gridPitch(frequency, tuning, pitches)
  const exponents = new Map<number, number>()
  const base = rootVector(frequency, tuning, match, exponents)
  return { ...spellFactors(base, exponents), name: customGridName(match?.pitch, tuning) }
}

export function tuningFrequencyName(frequency: number, tuning: TuningSource, pitches = tuningPitches(tuning)): string {
  return displayPitch(frequencyPitch(frequency, tuning, pitches))
}

/** Accumulate the complete chain before spelling or measuring its prime limit.
 * An intermediate grid hit must not change the spelling or interrupt cancellation. */
function derivedPitch(note: JiNote, notes: ReadonlyMap<string, JiNote>, tuning: TuningSource, pitches: TuningPitch[]) {
  const exponents = new Map<number, number>(), visited = new Set<string>()
  let root = note
  while (root.parentId && !root.edoPitchOverride) {
    if (!root.ratio || visited.has(root.id)) return undefined
    visited.add(root.id)
    const parent = notes.get(root.parentId)
    if (!parent) return undefined
    const { numerator, denominator, direction } = root.ratio
    addRatio(exponents, numerator, denominator, direction)
    root = parent
  }
  const base = rootVector(root.frequency, tuning, gridPitch(root.frequency, tuning, pitches), exponents)
  return spellFactors(base, exponents)
}

function resolveNotePitch(note: JiNote, notes: ReadonlyMap<string, JiNote>, tuning: TuningSource, frequency: number, pitches: TuningPitch[]): ResolvedPitch {
  const projected = frequency !== note.frequency
  const system = tuning.tuningSystem
  if (note.parentId && note.ratio && !note.edoPitchOverride && (!projected || system === 'edo' || system === 'regular')) {
    const derived = derivedPitch(note, notes, tuning, pitches)
    if (derived) {
      const grid = projected ? undefined : gridPitch(frequency, tuning, pitches)?.pitch
      return { ...derived, name: customGridName(grid, tuning) }
    }
  }
  return frequencyPitch(frequency, tuning, pitches)
}

export function tuningNoteName(note: JiNote, notes: ReadonlyMap<string, JiNote>, tuning: TuningSource, frequency = note.frequency, pitches = tuningPitches(tuning)): string {
  return displayPitch(resolveNotePitch(note, notes, tuning, frequency, pitches))
}

export function spelledNotePitch(note: JiNote, notes: ReadonlyMap<string, JiNote>, tuning: TuningSource, frequency = note.frequency, pitches = tuningPitches(tuning)) {
  if (!(frequency > 0) || !Number.isFinite(frequency)) return undefined
  const { letter, accidental, octave } = resolveNotePitch(note, notes, tuning, frequency, pitches)
  if (!Number.isInteger(letter) || letter < 0 || letter >= LETTERS.length || !Number.isFinite(accidental) || !Number.isInteger(octave)) return undefined
  return { step: LETTERS[letter], accidental, octave }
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
