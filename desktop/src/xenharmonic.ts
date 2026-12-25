import { normalizeRatio } from './ratio'
import type { TuningInterval } from './types'

const RATIO = /^(\d+)\s*\/\s*(\d+)$/
const EDO = /^([+-]?\d+)\s*\\\s*(\d+)$/
const DECIMAL = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?'
const CENTS = new RegExp('^(' + DECIMAL + ')\\s*[c¢]$', 'i')
const NUMBER = new RegExp('^' + DECIMAL + '$', 'i')
const HZ = new RegExp('^(' + DECIMAL + ')(?:\\s*hz)?$', 'i')

function ratioParts(input: string): [number, number] | undefined {
  const match = RATIO.exec(input)
  if (!match) return
  const numerator = Number(match[1]), denominator = Number(match[2])
  if (Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator) && numerator > 0 && denominator > 0) return normalizeRatio(numerator, denominator)
}

function edoParts(input: string): [number, number] | undefined {
  const match = EDO.exec(input)
  if (!match) return
  const steps = Number(match[1]), divisions = Number(match[2])
  if (Number.isSafeInteger(steps) && Number.isSafeInteger(divisions) && divisions >= 2) return [steps, divisions]
}

/** Explicit EDO notation always divides an octave. Retain the existing
 * period-relative steps representation when it describes the same interval. */
export function parseTuningInterval(input: string, edo?: number, period = 2): TuningInterval | undefined {
  input = input.trim()
  const ratio = ratioParts(input)
  if (ratio) return { numerator: ratio[0], denominator: ratio[1] }
  const division = edoParts(input)
  if (division) {
    const [steps, divisions] = division
    return edo === divisions && period === 2 && steps > 0 && steps < edo ? { steps } : { cents: 1200 * (steps / divisions) }
  }
  const cents = CENTS.exec(input)
  if (!cents && !NUMBER.test(input)) return
  const value = Number(cents?.[1] ?? input)
  if (!Number.isFinite(value)) return
  return edo !== undefined && !cents && /^\+?\d+$/.test(input) ? { steps: value } : { cents: value }
}

export function isRelativeFrequencyInput(input: string): boolean {
  return !HZ.test(input.trim())
}

export function parseFrequencyInput(input: string, referenceHz: number): number | undefined {
  input = input.trim()
  const hz = HZ.exec(input), cents = CENTS.exec(input), division = edoParts(input)
  const ratio = ratioParts(input.replace(/^\*\s*/, ''))
  const value = hz ? Number(hz[1])
    : cents ? referenceHz * 2 ** (Number(cents[1]) / 1200)
    : division ? referenceHz * 2 ** (division[0] / division[1])
    : ratio ? referenceHz * ratio[0] / ratio[1] : NaN
  if (Number.isFinite(value) && value > 0) return value
}
