import { normalizeTuningDefinition, sanitizeTuningSettings, type TuningDefinition } from './project-codec'
import { keyboardFrequency, MIN_TUNING_PERIOD, MIN_TUNING_PERIOD_CENTS, tuningIntervalRatio, tuningPeriod, tuningScaleIntervals, tuningTonicFrequency, type TuningSource } from './tuning'
import type { KeyboardMapping, TuningInterval, TuningSettings } from './types'

const MIDI_KEYS = 128
const midiFrequency = (key: number) => 440 * 2 ** ((key - 69) / 12)
const centsBetween = (frequency: number, base: number) => 1200 * Math.log2(frequency / base)
const printable = (name: string) => name.replace(/[\r\n]/g, ' ').trim()
const decimalCents = (cents: number) => cents.toFixed(10).replace(/0+$/, '').replace(/\.$/, '.0')
const defaults = { version: 1, tonic: 0, mode: 'chromatic', edo: 12, harmonizeRatiosToEdo: false } as const

export function tuningDefinitionSource(definition: TuningDefinition, pitchRatios: TuningSource['pitchRatios']): TuningSource {
  return {
    pitchRatios, pitchNames: definition.pitchNames, pitchMode: definition.mode, pitchTonic: definition.tonic,
    tuningSystem: definition.system, tuningEdo: definition.edo, tuningIntervals: definition.intervals,
    ...sanitizeTuningSettings(definition)
  }
}

function scalaLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).map(line => line.trim()).filter(line => !line.startsWith('!'))
}

function scalaPitch(line: string): TuningInterval {
  const token = line.split(/[!\s]/, 1)[0]
  if (/^[+-]?(?:\d+\.\d*|\.\d+)$/.test(token)) return { cents: Number(token) }
  const ratio = /^(\d+)(?:\/(\d+))?$/.exec(token)
  if (ratio) {
    const numerator = Number(ratio[1]), denominator = Number(ratio[2] ?? 1)
    if (Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator) && numerator > 0 && denominator > 0) return { numerator, denominator }
  }
  throw new Error('Scala 音程无效：' + line)
}

function scaleDefinition(intervals: TuningInterval[], period: TuningSettings, name?: string): TuningDefinition {
  const ratio = tuningPeriod(period), divisions = intervals.length + 1
  const edo = divisions >= 2 && intervals.every((interval, index) => interval.cents !== undefined
    && Math.abs(interval.cents - 1200 * Math.log2(ratio) * (index + 1) / divisions) < 1e-6)
  return normalizeTuningDefinition({
    ...defaults, ...period, name, system: edo ? 'edo' : intervals.some(interval => interval.cents !== undefined) ? 'cents' : 'ratio', edo: edo ? divisions : defaults.edo,
    intervals: edo ? [] : intervals.map((interval, index) => ({ ...interval, scaleDegree: index + 1 }))
  })
}

export function parseScl(text: string): TuningDefinition {
  const [name, countLine, ...pitches] = scalaLines(text)
  const count = Number(countLine?.split(/[!\s]/, 1)[0])
  if (!countLine || !Number.isInteger(count) || count < 0 || count > 9999) throw new Error('Scala 音级数量无效')
  const rows = pitches.filter(Boolean)
  if (rows.length !== count) throw new Error('Scala 音级数量与内容不符')
  const intervals = rows.map(scalaPitch), last = intervals.pop()
  const period: TuningSettings = last?.cents !== undefined ? { periodCents: last.cents }
    : last ? { periodRatio: [last.numerator!, last.denominator!] } : {}
  const ratio = tuningPeriod(period)
  if (ratio < MIN_TUNING_PERIOD || !Number.isFinite(ratio)) throw new Error('Scala 周期必须至少为 ' + MIN_TUNING_PERIOD_CENTS + ' 音分')
  return scaleDefinition(intervals, period, name)
}

export function exportScl(tuning: TuningSource, name = 'JI-DAW'): string {
  if (tuning.keyboardMapping?.keyFrequencies) throw new Error('此调律是逐键频率表，请导出为 TUN 或 JITUNING')
  const period = tuningPeriod(tuning)
  const intervals = tuningScaleIntervals(tuning).map(interval => interval.numerator !== undefined
    ? interval.numerator + '/' + interval.denominator
    : decimalCents(interval.cents ?? centsBetween(tuningIntervalRatio(interval, tuning.tuningEdo, period), 1)))
  const ending = tuning.tuningSystem === 'regular' || tuning.tuningSystem === 'well' ? '2/1'
    : tuning.periodRatio?.join('/') ?? (tuning.periodCents === undefined ? '2/1' : decimalCents(tuning.periodCents))
  return ['! Scala scale', printable(name), String(intervals.length + 1), ...intervals, ending, ''].join('\n')
}

export type ScalaKeyboardMapping = { keyboardMapping: KeyboardMapping; referenceHz: number }

export function parseKbm(text: string): ScalaKeyboardMapping {
  const lines = scalaLines(text).filter(Boolean).map(line => line.split(/[!\s]/, 1)[0])
  if (lines.length < 7) throw new Error('Scala KBM 缺少映射参数')
  const [length, firstKey, lastKey, middleKey, referenceKey, referenceHz, periodDegree] = lines.slice(0, 7).map(Number)
  if (!Number.isInteger(length) || length < 0 || length > MIDI_KEYS || lines.length - 7 > length) throw new Error('Scala KBM 映射长度无效')
  const degrees = Array.from({ length }, (_, index) => {
    const value = lines[7 + index]
    return value === undefined || /^x$/i.test(value) ? null : Number(value)
  })
  const settings = sanitizeTuningSettings({ referenceHz, keyboardMapping: { firstKey, lastKey, middleKey, referenceKey, periodDegree, degrees } })
  if (!settings.keyboardMapping || settings.referenceHz === undefined) throw new Error('Scala KBM 参数无效或参考键未映射')
  return { keyboardMapping: settings.keyboardMapping, referenceHz }
}

export function exportKbm(tuning: TuningSource): string {
  const middle = 60 + tuning.pitchTonic
  const mapping = tuning.keyboardMapping ?? {
    firstKey: 0, lastKey: 127, middleKey: middle, referenceKey: middle, periodDegree: 0, degrees: []
  }
  if (mapping.keyFrequencies) throw new Error('此调律是逐键频率表，请导出为 TUN 或 JITUNING')
  const { degrees, firstKey, lastKey, middleKey, referenceKey, periodDegree } = mapping
  const referenceHz = tuning.referenceHz ?? (tuning.keyboardMapping ? midiFrequency(referenceKey) : tuningTonicFrequency(tuning))
  return ['! Scala keyboard mapping', degrees.length, firstKey, lastKey, middleKey, referenceKey, referenceHz, periodDegree, ...degrees.map(degree => degree ?? 'x'), ''].join('\n')
}

type TunSection = Array<[string, string]>
const keyIndex = (key: string, prefix: string) => {
  const match = new RegExp('^' + prefix + '\\s+(\\d+)$').exec(key)
  const index = match ? Number(match[1]) : -1
  return index < MIDI_KEYS ? index : -1
}

function tunSections(text: string): Map<string, TunSection> {
  const sections = new Map<string, TunSection>()
  let current: TunSection | undefined
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    const line = raw.replace(/"[^"]*"|;.*$/g, match => match[0] === ';' ? '' : match).trim()
    const section = /^\[([^\]]+)\]$/.exec(line)?.[1].toLowerCase()
    if (section === 'scale end') break
    if (section) {
      current = []
      sections.set(section, current)
      continue
    }
    const field = /^([^=]+)=(.*)$/.exec(line)
    if (current && field) current.push([field[1].trim().toLowerCase(), field[2].trim().replace(/^"|"$/g, '')])
  }
  return sections
}

function functionalTuning(section: TunSection, mapping: TunSection): number[] {
  let frequencies = Array.from({ length: MIDI_KEYS }, (_, key) => midiFrequency(key))
  const token = /([#*/%+~!])\s*([=>]?)\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/igy
  for (const [field, value] of section) {
    if (field === 'initequal') {
      const match = /^\(\s*(?:(\d+)\s*,\s*)?([^,)]+)\s*\)$/.exec(value)
      const key = Number(match?.[1] ?? 0), hz = Number(match?.[2])
      if (key >= MIDI_KEYS || !(hz > 0) || !Number.isFinite(hz)) throw new Error('TUN InitEqual 无效')
      frequencies = frequencies.map((_, index) => hz * 2 ** ((index - key) / 12))
      continue
    }
    const key = keyIndex(field, 'note')
    if (key < 0) continue
    const params = new Map<string, { reference: string; value: number }>()
    let rest = value.trim()
    while (rest) {
      token.lastIndex = 0
      const match = token.exec(rest)
      if (!match) throw new Error('TUN 调律公式无效：' + value)
      params.set(match[1], { reference: match[2], value: Number(match[3]) })
      rest = rest.slice(token.lastIndex).trim()
    }
    const param = (label: string, index: number, fallback: number) => {
      const item = params.get(label)
      if (!item) return fallback
      if (item.reference === '=') return frequencies[item.value]
      if (item.reference === '>') return frequencies[index + item.value]
      return item.value
    }
    if (params.has('!')) {
      const factor = param('!', key, frequencies[key]) / frequencies[key]
      frequencies = frequencies.map(hz => hz * factor)
      continue
    }
    const count = Math.trunc(param('~', key, 1)), step = count < 0 ? -1 : 1
    for (let offset = 0; offset < Math.max(1, Math.abs(count)); offset++) {
      const index = key + offset * step
      if (index < 0 || index >= MIDI_KEYS) break
      frequencies[index] = param('#', index, frequencies[index]) * param('*', index, 1) / param('/', index, 1)
        * 2 ** (param('%', index, 0) / 1200) + param('+', index, 0)
    }
  }
  const fields = new Map(mapping), loop = Number(fields.get('loopsize') ?? 0)
  if (!Number.isInteger(loop) || loop < 0 || loop > MIDI_KEYS) throw new Error('TUN LoopSize 无效')
  return frequencies.map((_, key) => {
    const offset = loop ? key % loop : key
    const mapped = Number(fields.get('keyboard ' + offset) ?? offset) + key - offset
    return frequencies[mapped]
  })
}

function periodicSize(frequencies: number[], hint: number): number | undefined {
  const offsets = frequencies.map(hz => centsBetween(hz, frequencies[0]))
  const matches = (size: number) => size > 0 && size < MIDI_KEYS && offsets[size] > 0
    && offsets.slice(size).every((cents, index) => Math.abs(cents - offsets[index] - offsets[size]) < 1e-6)
  if (matches(hint)) return hint
  for (const period of [1200, 1200 * Math.log2(3)]) {
    const size = offsets.findIndex(cents => Math.abs(cents - period) < 1e-6)
    if (matches(size)) return size
  }
  for (let size = 1; size < MIDI_KEYS / 2; size++) if (matches(size)) return size
  return undefined
}

export function parseTun(text: string): TuningDefinition {
  const sections = tunSections(text)
  const exact = sections.get('exact tuning'), legacy = sections.get('tuning'), functional = sections.get('functional tuning')
  if (!exact && !legacy && !functional) throw new Error('TUN 缺少调律区段')
  const fields = new Map(exact ?? legacy)
  const base = Number(fields.get('basefreq') ?? midiFrequency(0))
  const cents = Array.from({ length: MIDI_KEYS }, (_, index) => index * 100)
  let last = -1
  for (const [key, value] of fields) {
    const index = keyIndex(key, 'note')
    if (index < 0) continue
    if (!value || !Number.isFinite(Number(value))) throw new Error('TUN 音分无效：' + key)
    cents[index] = Number(value)
    last = Math.max(last, index)
  }
  if (exact && last > 0 && last < 127) {
    const period = cents[last]
    for (let key = last; key < MIDI_KEYS; key++) cents[key] = cents[key - last] + period
  }
  const frequencies = functional ? functionalTuning(functional, sections.get('mapping') ?? []) : cents.map(offset => base * 2 ** (offset / 1200))
  if (frequencies.some(hz => !(hz > 0) || !Number.isFinite(hz))) throw new Error('TUN 音符频率无效')
  const name = new Map(sections.get('info')).get('name')
  const size = periodicSize(frequencies, exact && last < 127 ? last : 0)
  const referenceKey = 69, referenceHz = frequencies[referenceKey]
  const keyboardMapping: KeyboardMapping = { firstKey: 0, lastKey: 127, middleKey: 0, referenceKey, periodDegree: 0, degrees: [] }
  if (!size) {
    keyboardMapping.keyFrequencies = frequencies
    return normalizeTuningDefinition({ ...defaults, name, system: 'ratio', intervals: [], keyboardMapping, referenceHz })
  }
  const offsets = frequencies.slice(1, size).map(hz => ({ cents: centsBetween(hz, frequencies[0]) }))
  const period = centsBetween(frequencies[size], frequencies[0])
  return { ...scaleDefinition(offsets, { periodCents: period }, name), keyboardMapping, referenceHz }
}

export function exportTun(tuning: TuningSource, name = 'JI-DAW'): string {
  const unmapped: number[] = []
  const frequencies = Array.from({ length: MIDI_KEYS }, (_, key) => {
    const frequency = keyboardFrequency(key, tuning)
    if (frequency !== undefined) return frequency
    unmapped.push(key)
    return midiFrequency(key)
  })
  const diagnostics = unmapped.length ? ['; Unmapped MIDI keys filled with 12-TET (A4=440 Hz): ' + unmapped.join(', ')] : []
  if (frequencies.some(hz => !(hz > 0) || !Number.isFinite(hz))) throw new Error('当前调律包含 TUN 无法保存的频率')
  const base = frequencies[0], cents = frequencies.map(hz => centsBetween(hz, base))
  const size = periodicSize(frequencies, tuningScaleIntervals(tuning).length + 1)
  const compact = size !== undefined && size < 127
  const legacyBase = midiFrequency(0)
  const legacy = frequencies.map((hz, index) => 'Note ' + index + ' = ' + Math.round(centsBetween(hz, legacyBase)))
  const exact = cents.slice(0, compact ? size + 1 : MIDI_KEYS).map((value, index) => 'Note ' + index + ' = ' + value)
  const functional = frequencies.slice(0, compact ? size : MIDI_KEYS).map((hz, index) => 'Note ' + index + ' = "#' + hz + '"')
  if (compact) functional.push('Note ' + size + ' = "#>-' + size + ' %' + cents[size] + ' ~999"')
  return [
    '[Scale Begin]', 'Format = "AnaMark-TUN"', 'FormatVersion = 200', 'FormatSpecs = "https://www.mark-henning.de/files/am/Tuning_File_V2_Doc.pdf"',
    '', '[Info]', 'Name = "' + printable(name).replace(/"/g, "'") + '"', 'ID = "JI_DAW"', '',
    ...diagnostics, '[Tuning]', ...legacy, '', '[Exact Tuning]', 'BaseFreq = ' + base, ...exact,
    '', '[Functional Tuning]', 'InitEqual = (69,440)', ...functional, '', '[Scale End]', ''
  ].join('\n')
}
