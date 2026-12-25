import { primeFactors } from './ratio'
import type { RatioSpec, RegularTemperament, TuningInterval, WellTemperament } from './types'

const octave = 1200
const cents = (n: number, d = 1) => octave * Math.log2(n / d)
const pureFifth = cents(3, 2)
const syntonicComma = cents(81, 80)
const pythagoreanComma = cents(531441, 524288)
const schisma = cents(32805, 32768)

export const WELL_TEMPERAMENT_NAMES: Record<WellTemperament, string> = {
  'werckmeister-iii': 'Werckmeister III',
  'kirnberger-iii': 'Kirnberger III',
  vallotti: 'Vallotti',
  'young-ii': 'Young II'
}

export function wellTemperamentCents(preset: WellTemperament): number[] {
  // Entries follow the circle of fifths from C. All other fifths are pure.
  const alterations: Partial<Record<number, number>> = {
    'werckmeister-iii': { 0: pythagoreanComma / 4, 1: pythagoreanComma / 4, 2: pythagoreanComma / 4, 5: pythagoreanComma / 4 },
    'kirnberger-iii': { 0: syntonicComma / 4, 1: syntonicComma / 4, 2: syntonicComma / 4, 3: syntonicComma / 4, 6: schisma },
    vallotti: { 11: pythagoreanComma / 6, 0: pythagoreanComma / 6, 1: pythagoreanComma / 6, 2: pythagoreanComma / 6, 3: pythagoreanComma / 6, 4: pythagoreanComma / 6 },
    'young-ii': { 0: pythagoreanComma / 6, 1: pythagoreanComma / 6, 2: pythagoreanComma / 6, 3: pythagoreanComma / 6, 4: pythagoreanComma / 6, 5: pythagoreanComma / 6 }
  }[preset]
  const scale = [0]
  let position = 0
  for (let fifth = 0; fifth < 11; fifth++) {
    position += pureFifth - (alterations[fifth] ?? 0)
    scale[((fifth + 1) * 7) % 12] = position % octave
  }
  return scale
}

export function wellTemperamentGrid(tonic: number, preset: WellTemperament = 'werckmeister-iii') {
  const scale = wellTemperamentCents(preset)
  const logTonic = Math.log2(tonic)
  return {
    nearestKey(frequency: number): number {
      const position = octave * (Math.log2(frequency) - logTonic)
      let key = 0, distance = Infinity
      for (const [pc, cents] of scale.entries()) {
        const cycle = Math.round((position - cents) / octave)
        const error = Math.abs(position - (cycle * octave + cents))
        if (error < distance) {
          key = cycle * scale.length + pc
          distance = error
        }
      }
      return key
    },
    frequencyAt(key: number): number {
      const cycle = Math.floor(key / scale.length)
      const pc = key - cycle * scale.length
      const direct = tonic * 2 ** (cycle + scale[pc] / octave)
      return direct > 0 && Number.isFinite(direct) ? direct : 2 ** (logTonic + cycle + scale[pc] / octave)
    }
  }
}

export const REGULAR_TEMPERAMENT_NAMES: Record<RegularTemperament['preset'], string> = {
  'quarter-comma': '1/4-comma Meantone',
  'third-comma': '1/3-comma Meantone',
  'two-sevenths-comma': '2/7-comma Meantone',
  'septimal-meantone': 'Septimal meantone',
  marvel: 'Marvel'
}

export function defaultRegularTemperament(preset: RegularTemperament['preset'] = 'quarter-comma'): RegularTemperament {
  if (preset === 'marvel') return { preset, fifthCents: pureFifth, thirdCents: cents(5, 4), steps: 12 }
  const fractions = { 'quarter-comma': 1 / 4, 'third-comma': 1 / 3, 'two-sevenths-comma': 2 / 7, 'septimal-meantone': 1 / 4 }
  return { preset, fifthCents: pureFifth - syntonicComma * fractions[preset], steps: 12 }
}

export function regularPrimeCents(temperament: RegularTemperament): ReadonlyMap<number, number> {
  const { fifthCents } = temperament
  const p3 = octave + fifthCents
  const p5 = temperament.preset === 'marvel' ? 2 * octave + temperament.thirdCents : 4 * fifthCents
  const p7 = temperament.preset === 'marvel' || temperament.preset === 'septimal-meantone'
    ? 2 * p3 + 2 * p5 - 5 * octave
    : cents(7)
  return new Map([[2, octave], [3, p3], [5, p5], [7, p7]])
}

export function temperedRatioCents(ratio: RatioSpec, primes: ReadonlyMap<number, number>): number {
  const exponents = new Map(primeFactors(ratio.numerator))
  for (const [prime, power] of primeFactors(ratio.denominator)) {
    exponents.set(prime, (exponents.get(prime) ?? 0) - power)
  }
  let interval = 0
  for (const [prime, power] of exponents) interval += power * (primes.get(prime) ?? cents(prime))
  return ratio.direction === 'down' ? -interval : interval
}

export function regularScaleIntervals(temperament: RegularTemperament): Array<TuningInterval & { fifths: number }> {
  const { steps, fifthCents } = temperament
  const lowFifth = steps === 7 ? -1 : -Math.floor((steps - 1) / 2)
  const thirdRadius = temperament.preset === 'marvel' ? 1 : 0
  const thirdCents = temperament.preset === 'marvel' ? temperament.thirdCents : 0
  const positions = new Map<number, { cents: number; fifths: number }>()
  for (let third = -thirdRadius; third <= thirdRadius; third++) {
    for (let fifth = lowFifth; fifth < lowFifth + steps; fifth++) {
      const offset = fifth * fifthCents + third * thirdCents
      const position = ((offset % octave) + octave) % octave
      const key = Math.round(position * 1e8)
      if (key > 0 && key < octave * 1e8) positions.set(key, { cents: position, fifths: fifth + 4 * third })
    }
  }
  return [...positions.values()].sort((a, b) => a.cents - b.cents)
}
