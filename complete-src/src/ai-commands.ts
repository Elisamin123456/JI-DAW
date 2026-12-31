import type { AiAction, AiActionPlan, AiApplyResult, AiContextAliases, AiContextSnapshot, AiMention } from './ai-types'
import { CHORD_PRESETS } from './chords'
import { DRUM_KITS, DRUM_VOICES, drumVoice, drumVoiceForNote, drumVoiceFromMidi } from './drums'
import { FX_PRESETS } from './mixer'
import { indexNoteRelationships, ratioDescendants, recalculateRatioDescendants, resolveFrequencyEdit } from './note-relationships'
import { sanitizeSignature, sanitizeTuningIntervals } from './project-codec'
import { BUILTIN_INSTRUMENTS, makeDrumTrack, makeTrack, MIN_NOTE_DURATION, uid } from './project-tracks'
import { normalizeRatio, parseRatio, ratioValue } from './ratio'
import { SYNTH_INSTRUMENTS } from './synth'
import { defaultRegularTemperament, REGULAR_TEMPERAMENT_NAMES, WELL_TEMPERAMENT_NAMES } from './temperament'
import { meter, parseSignature, projectBarsForContent } from './timing'
import { JI_PRESET_NAMES, NATURAL_PITCH_CLASSES, TONIC_NAMES, tuningTonicFrequency } from './tuning'
import type { InstrumentState, JiNote, JiProject, RatioSpec, Track, TuningSystem } from './types'
import { parseFrequencyInput } from './xenharmonic'

const tuningSystems: Record<TuningSystem, string> = {
  preset: '固定纯律', ratio: '自由纯律比值', well: '良律', regular: '规则律', edo: '等分律', cents: '自由音分'
}
const TRACK_NOTE_LIMIT = 160
const PRECEDING_NOTE_LIMIT = 48
const OVERLAPPING_NOTE_LIMIT = 80

type Validator = (value: unknown) => boolean
type Field = [validate: Validator, required?: true]
const required = (validate: Validator): Field => [validate, true]
const optional = (validate: Validator): Field => [validate]
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty: Validator = value => typeof value === 'string' && value.trim().length > 0
const bool: Validator = value => typeof value === 'boolean'
const arrayOf = (valid: Validator): Validator => value => Array.isArray(value) && Array.from(value).every(valid)
const oneOf = (values: readonly string[]): Validator => value => typeof value === 'string' && values.includes(value)
const numberBetween = (min: number, max: number, integer = false): Validator => value =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isSafeInteger(value))
const frequency = numberBetween(8, 24_000)
const beat = numberBetween(0, Number.MAX_SAFE_INTEGER)
const duration = numberBetween(MIN_NOTE_DURATION, Number.MAX_SAFE_INTEGER)
const velocity = numberBetween(0, 1)
const color: Validator = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const ref: Validator = value => typeof value === 'string' && value.length > 0 && !/[\s$]/.test(value)
const ids = arrayOf(nonempty)
const isDrumId: Validator = value => typeof value === 'string' && drumVoice(value).id === value
const harmonics: Validator = value => Array.isArray(value) && value.length >= 2 && arrayOf(numberBetween(1, Number.MAX_SAFE_INTEGER, true))(value)
const ratioPattern = /^(\d+)\s*\/\s*(\d+)$/

function parseActionRatio(value: string, direction?: RatioSpec['direction']): RatioSpec | undefined {
  const match = ratioPattern.exec(value.trim())
  if (!match) return
  const [, numerator, denominator] = match
  try {
    return parseRatio(numerator, denominator, direction ?? (Number(numerator) < Number(denominator) ? 'down' : 'up'))
  } catch {
    return undefined
  }
}

const ratio: Validator = value => typeof value === 'string' && parseActionRatio(value) !== undefined
const direction = oneOf(['up', 'down'])

const fields = {
  add_note: {
    ref: optional(ref), trackId: optional(nonempty), beat: required(beat), duration: required(duration),
    frequency: optional(frequency), pitch: optional(nonempty), velocity: optional(velocity), color: optional(color), drumId: optional(isDrumId)
  },
  add_ratio_note: {
    ref: optional(ref), trackId: optional(nonempty), parentId: required(nonempty),
    ratio: required(ratio), direction: optional(direction), beat: optional(beat), duration: optional(duration),
    velocity: optional(velocity), color: optional(color)
  },
  add_chord: {
    trackId: optional(nonempty), rootId: required(nonempty), harmonics: optional(harmonics), presetId: optional(nonempty),
    duration: optional(duration), velocity: optional(velocity)
  },
  modify_notes: {
    noteIds: required(ids), beatDelta: optional(numberBetween(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)),
    beat: optional(beat), duration: optional(duration), velocity: optional(velocity), frequency: optional(frequency),
    pitchDelta: optional(nonempty), parentId: optional(value => value === null || nonempty(value)),
    ratio: optional(ratio), direction: optional(direction), color: optional(color), muted: optional(bool)
  },
  delete_notes: { noteIds: required(ids) },
  add_track: {
    ref: optional(ref), name: required(nonempty), trackType: optional(oneOf(['instrument', 'drum'])),
    synthId: optional(nonempty), builtinId: optional(nonempty), color: optional(color)
  },
  set_instrument: { trackId: optional(nonempty), synthId: optional(nonempty), builtinId: optional(nonempty) },
  set_project: {
    bpm: optional(numberBetween(20, 400)), signature: optional(value => parseSignature(value) !== undefined),
    bars: optional(numberBetween(1, Number.MAX_SAFE_INTEGER, true))
  },
  set_tuning: {
    tuningSystem: optional(oneOf(Object.keys(tuningSystems))), pitchTonic: optional(numberBetween(0, 11, true)),
    jiPreset: optional(oneOf(Object.keys(JI_PRESET_NAMES))), wellPreset: optional(oneOf(Object.keys(WELL_TEMPERAMENT_NAMES))),
    regularPreset: optional(oneOf(Object.keys(REGULAR_TEMPERAMENT_NAMES))), tuningEdo: optional(numberBetween(2, 9999, true)),
    harmonize: optional(bool), referenceHz: optional(frequency)
  },
  set_fx_preset: { trackId: optional(nonempty), presetId: required(nonempty) }
} satisfies { [Type in AiAction['type']]: Record<Exclude<keyof Extract<AiAction, { type: Type }>, 'type'>, Field> }

function actionError(value: unknown): string | undefined {
  if (!record(value) || typeof value.type !== 'string' || !Object.hasOwn(fields, value.type)) return '指令类型无效'
  const schema: Record<string, Field> = fields[value.type as AiAction['type']]
  for (const key of Object.keys(value)) {
    if (key !== 'type' && !Object.hasOwn(schema, key)) return `未知字段 ${key}`
  }
  for (const [key, [validate, isRequired]] of Object.entries(schema)) {
    if (value[key] === undefined) {
      if (isRequired) return `缺少字段 ${key}`
    } else if (!validate(value[key])) return `字段 ${key} 无效或超出范围`
  }
  if (value.type === 'delete_notes' && Array.isArray(value.noteIds) && value.noteIds.length === 0) return 'delete_notes 的 noteIds 不能为空'
  if (value.type === 'add_note') {
    if (value.frequency !== undefined && value.pitch !== undefined) return 'frequency 与 pitch 只能指定一个'
    if (value.frequency === undefined && value.pitch === undefined && value.drumId === undefined) return '缺少 frequency、pitch 或 drumId'
  }
  if (value.type === 'add_chord' && (value.harmonics === undefined) === (value.presetId === undefined)) return '请指定 harmonics 或 presetId 其中一个'
  if (value.type === 'modify_notes') {
    if (value.parentId === null && (value.ratio !== undefined || value.direction !== undefined)) return 'parentId 为 null 时不能指定 ratio 或 direction'
    if ((value.ratio !== undefined || typeof value.parentId === 'string') && (value.frequency !== undefined || value.pitchDelta !== undefined)) {
      return 'ratio 或非空 parentId 与 frequency 或 pitchDelta 冲突'
    }
  }
  if (value.type === 'set_instrument' && value.synthId === undefined && value.builtinId === undefined) return '缺少 synthId 或 builtinId'
  if (value.synthId !== undefined && value.builtinId !== undefined) return 'synthId 与 builtinId 只能指定一个'
  if (value.type === 'modify_notes' && Object.keys(schema).every(key => key === 'noteIds' || value[key] === undefined)
    || (value.type === 'set_project' || value.type === 'set_tuning') && Object.keys(schema).every(key => value[key] === undefined)) {
    return '缺少要修改的字段'
  }
}

export function buildAiSystemPrompt(): string {
  const ids = (items: readonly { id: string }[], prefixes: readonly string[] = []) => {
    const individual = items.filter(item => !prefixes.some(prefix => item.id.startsWith(prefix))).map(item => item.id)
    const groups = prefixes.map(prefix => {
      const suffixes = items.filter(item => item.id.startsWith(prefix)).map(item => item.id.slice(prefix.length))
      return `${prefix}{${suffixes.join(',')}}`
    })
    return [...groups, ...individual].join(',')
  }
  return [
    'type选动作，!必填，/择一，前缀{后缀}展开。T=trackId B=beat,duration V=velocity,color',
    'add_note(T,ref,B!,frequency/pitch/drumId!,V)',
    'add_ratio_note(T,ref,parentId!,ratio!,direction,B,V)',
    'add_chord(T,rootId!,harmonics/presetId!,duration,velocity) harmonics正整数，首项为根',
    'modify_notes(noteIds!,B,V,parentId,ratio,direction,beatDelta,frequency,pitchDelta,muted)',
    'delete_notes(noteIds!非空)',
    'add_track(ref,name!,trackType=instrument/drum,I,color)',
    'set_instrument(T,I!)',
    'set_fx_preset(T,presetId!)',
    'set_project(bpm,signature,bars)',
    `set_tuning(pitchTonic,tuningEdo,harmonize,referenceHz,tuningSystem=[${Object.keys(tuningSystems)}],jiPreset=[${Object.keys(JI_PRESET_NAMES)}],wellPreset=[${Object.keys(WELL_TEMPERAMENT_NAMES)}],regularPreset=[${Object.keys(REGULAR_TEMPERAMENT_NAMES)}])`,
    'beat从0计四分音符。T#/N#或真实ID。ref供$ref引用。缺T取父/根轨或激活轨。比例音默认沿父音起拍/时长/力度。',
    'Shasav同轨无环，ratio为正整数分数，up乘/down除。modify_notes原地改连线，省略沿用，parentId=null解绑保频，noteIds=[]用选区。',
    `I=synthId[${ids([...SYNTH_INSTRUMENTS, ...DRUM_KITS], ['xen-', 'fc-pulse-', 'classic-', 'pure-'])}]/builtinId[${ids(BUILTIN_INSTRUMENTS, ['vcsl-'])}] drumId=${ids(DRUM_VOICES, ['hat-', 'tom-'])},midi-0…127`,
    `FX_PRESETS=${ids(FX_PRESETS, ['ji-', 'bass-', 'drum-'])} CHORD_PRESETS=${ids(CHORD_PRESETS, ['pyth-', 'just-', 'septimal-'])}`,
    '仅应用户要求改工程时输出一个代码块。讨论或提问直接答。勿用终端或文件工具。summary可选。',
    '```jidaw-actions\n{"actions":[]}\n```'
  ].join('\n')
}

function tuningLabel(project: JiProject): string {
  const system = project.tuningSystem
  const label = system === 'preset' && project.jiPreset ? JI_PRESET_NAMES[project.jiPreset]
    : system === 'well' ? WELL_TEMPERAMENT_NAMES[project.wellPreset ?? 'werckmeister-iii']
      : system === 'regular' ? REGULAR_TEMPERAMENT_NAMES[project.regularTemperament?.preset ?? 'quarter-comma']
        : system === 'edo' ? `${project.tuningEdo}-EDO` : tuningSystems[system]
  return `${project.tuningName ? project.tuningName + ' · ' : ''}${label} · 主音 ${TONIC_NAMES[project.pitchTonic]}${project.referenceHz === undefined ? '' : ` · 参考 ${project.referenceHz} Hz`} · 和谐化${project.harmonizeRatiosToEdo ? '开启' : '关闭'}`
}

function trackInstrument(track: Track): string {
  const instrument = track.instrument
  const id = instrument.synthId ?? instrument.builtinId ?? instrument.bundledId
  return [instrument.name, instrument.programName, id].filter(Boolean).join(' / ')
}

type Rational = readonly [bigint, bigint]

function reduceRational(numerator: bigint, denominator: bigint): Rational {
  let a = numerator, b = denominator
  while (b !== 0n) [a, b] = [b, a % b]
  return [numerator / a, denominator / a]
}

function rootRatioForNote(note: JiNote, notes: ReadonlyMap<string, JiNote>): [string, string] | undefined {
  let current = note
  let ratio: Rational = [1n, 1n]
  const visited = new Set<string>()
  while (current.parentId) {
    const parent = notes.get(current.parentId)
    const edge = current.ratio
    if (visited.has(current.id) || !parent || parent.trackId !== note.trackId || !edge
      || !Number.isSafeInteger(edge.numerator) || edge.numerator <= 0
      || !Number.isSafeInteger(edge.denominator) || edge.denominator <= 0
      || (edge.direction !== 'up' && edge.direction !== 'down')) return
    visited.add(current.id)
    const n = BigInt(edge.numerator), d = BigInt(edge.denominator)
    ratio = edge.direction === 'up' ? reduceRational(ratio[0] * n, ratio[1] * d) : reduceRational(ratio[0] * d, ratio[1] * n)
    current = parent
  }
  return [current.id, ratio.map(value => {
    const digits = String(value)
    return digits.length <= 12 ? digits : digits.slice(0, 12) + '…'
  }).join('/')]
}

type ScoreSection = {
  title: string
  track: Track
  notes: JiNote[]
  omitted?: number
}

export function buildAiContextSnapshot(project: JiProject, activeTrackId: string, selectedNoteIds: readonly string[], mentions: readonly AiMention[]): AiContextSnapshot {
  const { name, bpm, signature, bars, tracks } = project
  const projectSummary = { name, bpm, signature, bars, tuningLabel: tuningLabel(project), activeTrackId, selectedNoteIds: [...selectedNoteIds], trackCount: tracks.length }
  const trackLabels = new Map(tracks.map((track, i) => [track.id, `T${i + 1}`]))
  const byTrackId = new Map(tracks.map(track => [track.id, track]))
  const byNoteId = new Map<string, JiNote>()
  for (const track of tracks) for (const note of track.notes) byNoteId.set(note.id, note)
  const wholeProject = mentions.some(mention => mention.kind === 'project')
  const trackLabel = (track: Track) => `${trackLabels.get(track.id)}(${JSON.stringify(track.name).slice(1, -1)})`
  const trackSummaries = tracks.filter(track => wholeProject || track.id === activeTrackId || track.notes.length)
    .map(track => [trackLabel(track), track.type === 'drum' ? '鼓轨' : track.type === 'audio' ? '音频轨' : '', trackInstrument(track), `${track.notes.length}音`].filter(Boolean).join(' '))
  const lines = [
    `工程 ${JSON.stringify(name)} · ${bpm} BPM · ${signature} · ${bars}小节 · ${projectSummary.tuningLabel}`,
    `${wholeProject ? '工程音符概览' : '轨道'} · 激活 ${trackLabels.get(activeTrackId) ?? '无'}${trackSummaries.length ? ` · ${trackSummaries.join(' | ')}` : ''}`
  ]

  const { numerator: beatsPerBar, beatLength, barLength } = meter(signature)
  const byBeat = (a: JiNote, b: JiNote) => a.beat - b.beat
  const noteEnd = (note: JiNote) => note.beat + note.duration
  const selectedMention = mentions.some(mention => mention.kind === 'selected-notes')
  const selectedIds = new Set(selectedMention ? selectedNoteIds : [])
  const selected = selectedIds.size ? [...byNoteId.values()].filter(note => selectedIds.has(note.id)).sort(byBeat) : []
  const sections: ScoreSection[] = []
  const shownIds = new Set<string>()
  const shownByTrack = new Map<string, number>()
  const groupByTrack = (notes: readonly JiNote[]) => {
    const groups = new Map<string, JiNote[]>()
    for (const note of notes) {
      const group = groups.get(note.trackId)
      if (group) group.push(note)
      else groups.set(note.trackId, [note])
    }
    return groups
  }
  const append = (section: ScoreSection) => {
    sections.push(section)
    for (const note of section.notes) shownIds.add(note.id)
    shownByTrack.set(section.track.id, (shownByTrack.get(section.track.id) ?? 0) + section.notes.length)
  }
  const appendGrouped = (title: string, notes: readonly JiNote[]) => {
    for (const [id, group] of groupByTrack(notes)) append({ title, track: byTrackId.get(id)!, notes: group })
  }

  let selection: { start: number; end: number } | undefined
  if (selected.length) {
    const ranges: Array<{ start: number; end: number }> = []
    for (const note of selected) {
      const last = ranges.at(-1)
      if (last && note.beat <= last.end) last.end = Math.max(last.end, noteEnd(note))
      else ranges.push({ start: note.beat, end: noteEnd(note) })
    }
    const start = ranges[0].start
    const end = ranges.at(-1)!.end
    selection = { start, end }
    const selectedTracks = new Set(selected.map(note => note.trackId))
    appendGrouped('选区', selected.slice(0, TRACK_NOTE_LIMIT))
    if (selected.length > TRACK_NOTE_LIMIT) lines.push(`选区另有 ${selected.length - TRACK_NOTE_LIMIT} 音`)

    const preceding = tracks.filter(track => selectedTracks.has(track.id)).flatMap(track =>
      track.notes.filter(note => note.beat >= start - 4 * barLength && note.beat < start && !selectedIds.has(note.id))
    ).sort(byBeat).slice(-PRECEDING_NOTE_LIMIT)
    appendGrouped('前序参考', preceding)

    const anySolo = tracks.some(track => track.solo)
    const candidates = tracks.filter(track =>
      track.type !== 'audio' && !track.muted && (!anySolo || track.solo) && !selectedTracks.has(track.id)
    ).flatMap(track =>
      track.notes.filter(note => !note.muted && !note.ghost && note.velocity > 0 && note.beat < end && noteEnd(note) > start)
    ).sort(byBeat)
    const overlapping: JiNote[] = []
    let rangeIndex = 0
    for (const note of candidates) {
      while (note.beat >= ranges[rangeIndex].end) rangeIndex++
      if (noteEnd(note) > ranges[rangeIndex].start) overlapping.push(note)
      if (overlapping.length === OVERLAPPING_NOTE_LIMIT) break
    }
    appendGrouped('跨轨重叠', overlapping)
  } else if (selectedMention) lines.push('当前未选中音符')

  const detailedTracks = new Set<string>()
  for (const mention of mentions) {
    if (mention.kind !== 'active-track' && mention.kind !== 'track') continue
    const id = mention.kind === 'active-track' ? activeTrackId : mention.trackId
    if (detailedTracks.has(id)) continue
    detailedTracks.add(id)
    const track = byTrackId.get(id)
    if (!track) { lines.push('找不到所提及的轨道'); continue }
    const notes = track.notes.filter(note => !selectedIds.has(note.id) && !shownIds.has(note.id))
    if (selection) {
      const { start, end } = selection
      const distance = (note: JiNote) => Math.max(start - noteEnd(note), note.beat - end, 0)
      notes.sort((a, b) => distance(a) - distance(b) || byBeat(a, b))
    } else notes.sort(byBeat)
    const remaining = Math.max(0, TRACK_NOTE_LIMIT - (shownByTrack.get(id) ?? 0))
    const shown = notes.slice(0, remaining).sort(byBeat)
    if (shown.length || notes.length || !shownByTrack.has(id)) {
      append({ title: '轨道其余部分', track, notes: shown, omitted: notes.length - shown.length })
    }
  }

  const references = new Map<string, JiNote>()
  const links = new Map<string, { edge: string; parentId: string; root?: [string, string] }>()
  const includeReference = (id: string) => {
    const note = byNoteId.get(id)
    if (note && !shownIds.has(id)) references.set(id, note)
  }
  for (const section of sections) {
    for (const note of section.notes) {
      if (!note.parentId || !note.ratio) continue
      const { numerator, denominator, direction } = note.ratio
      const edge = `${numerator}/${denominator}${direction === 'down' ? '↓' : '↑'}`
      const parent = byNoteId.get(note.parentId)
      includeReference(note.parentId)
      const root = parent?.parentId ? rootRatioForNote(note, byNoteId) : undefined
      if (root) includeReference(root[0])
      links.set(note.id, { edge, parentId: note.parentId, root })
    }
  }
  for (const [id, notes] of groupByTrack([...references.values()])) {
    sections.push({ title: '引用', track: byTrackId.get(id)!, notes: notes.sort(byBeat) })
  }
  const displayed = sections.flatMap(section => section.notes)
  const noteLabels = new Map(displayed.map((note, i) => [note.id, `N${i + 1}`]))
  const aliases: AiContextAliases = {
    tracks: Object.fromEntries([...trackLabels].map(([id, label]) => [label, id])),
    notes: Object.fromEntries([...noteLabels].map(([id, label]) => [label, id]))
  }

  const displayedByTrack = groupByTrack(displayed)
  for (const notes of displayedByTrack.values()) notes.sort(byBeat)
  const barAt = (beat: number) => Math.floor(beat / barLength + 1e-10)
  const position = (beat: number) => `m${barAt(beat) + 1}.${Number((beat / beatLength - barAt(beat) * beatsPerBar + 1).toFixed(6))}(b${beat})`
  const formatNote = (note: JiNote, track: Track) => {
    const sound = track.type === 'drum' ? drumVoiceForNote(track, note).shortName : `${Number(note.frequency.toFixed(3))}Hz`
    const velocity = Math.abs(note.velocity - .8) < 1e-6 ? '' : ` v${String(Number(note.velocity.toFixed(7))).replace(/^0\./, '.')}`
    const link = links.get(note.id)
    const edge = link ? ` ←${noteLabels.get(link.parentId) ?? '外部父'}×${link.edge}` : ''
    const root = link?.root ? ` (=${noteLabels.get(link.root[0])}×${link.root[1]})` : ''
    return `${noteLabels.get(note.id)} d${note.duration} ${sound}${velocity}${edge}${root}`
  }

  for (const { title, track, notes, omitted } of sections) {
    const first = notes[0], last = notes.at(-1)
    const firstBar = first && barAt(first.beat) + 1
    const lastBar = last && barAt(last.beat) + 1
    const range = firstBar === undefined ? '' : ` m${firstBar}${lastBar === firstBar ? '' : `–m${lastBar}`}`
    lines.push(`## ${title} ${trackLabel(track)}${range}${omitted ? ` (+${omitted}音)` : ''}`)
    const attacks = new Map<number, string[]>()
    for (const note of notes) {
      const attack = formatNote(note, track)
      const group = attacks.get(note.beat)
      if (group) group.push(attack)
      else attacks.set(note.beat, [attack])
    }
    const numbered = displayedByTrack.get(track.id) ?? []
    let next = 0
    let sustaining: JiNote[] = []
    for (const [beat, group] of attacks) {
      if (title !== '引用') {
        while (next < numbered.length && numbered[next].beat < beat) sustaining.push(numbered[next++])
        sustaining = sustaining.filter(note => noteEnd(note) > beat)
      }
      const ties = sustaining.length ? ` [延:${sustaining.map(note => noteLabels.get(note.id)).join(',')}]` : ''
      lines.push(`${position(beat)}${ties}: ${group.join(' | ')}`)
    }
  }

  return { text: lines.join('\n'), aliases, projectSummary }
}

export function extractAiActionPlan(text: string): { plan: AiActionPlan | null; error?: string; displayText: string } {
  const fences = /^ {0,3}(\x60{3,}|~{3,})[ \t]*([^\r\n]*)\r?\n([\s\S]*?)(^ {0,3}\1[ \t]*(?=\r?$)|(?![\s\S]))/gm
  const candidates: { dedicated: boolean; from: number; to: number; value?: unknown; error?: string }[] = []
  for (const match of text.matchAll(fences)) {
    const language = match[2].trim().toLowerCase()
    const dedicated = language === 'jidaw-actions'
    if (!dedicated && language !== 'json') continue
    const block = { dedicated, from: match.index, to: match.index + match[0].length }
    const resemblesPlan = dedicated || /"actions"\s*:/.test(match[3])
    if (!match[4]) {
      if (resemblesPlan) candidates.push({ ...block, error: '\u6307\u4ee4\u4ee3\u7801\u5757\u672a\u95ed\u5408' })
      continue
    }
    try {
      const value: unknown = JSON.parse(match[3])
      if (dedicated || record(value) && Array.isArray(value.actions)) candidates.push({ ...block, value })
    } catch {
      if (resemblesPlan) candidates.push({ ...block, error: '\u6307\u4ee4\u5757 JSON \u8bed\u6cd5\u65e0\u6548' })
    }
  }
  const prose: string[] = []
  let offset = 0
  for (const { from, to } of candidates) {
    prose.push(text.slice(offset, from).trim())
    offset = to
  }
  prose.push(text.slice(offset).trim())
  const displayText = prose.filter(Boolean).join('\n\n')
  const preferred = candidates.filter(candidate => candidate.dedicated)
  const selected = preferred.length ? preferred : candidates
  if (!selected.length) return { plan: null, displayText }
  const fail = (error: string) => ({ plan: null, displayText, error })
  if (selected.length > 1) return fail('回复含有多个指令块')
  const { value, error } = selected[0]
  if (error) return fail(error)
  if (!record(value) || !Array.isArray(value.actions) || (value.summary !== undefined && typeof value.summary !== 'string')
    || Object.keys(value).some(key => key !== 'summary' && key !== 'actions')) {
    return fail('指令块应包含 actions 数组和可选的 summary 文本')
  }
  for (const [index, action] of value.actions.entries()) {
    const error = actionError(action)
    if (error) return fail(`第 ${index + 1} 条指令：${error}`)
  }
  return { plan: value as unknown as AiActionPlan, displayText }
}

function instrumentName(synthId?: string, builtinId?: string): string | undefined {
  if (synthId) return SYNTH_INSTRUMENTS.find(item => item.id === synthId)?.name
    ?? DRUM_KITS.find(item => item.id === synthId)?.name ?? synthId
  return BUILTIN_INSTRUMENTS.find(item => item.id === builtinId)?.name ?? builtinId
}

type NotePosition = { id: string; trackName: string; beat: number }

function describeAction(action: AiAction, trackName: (id?: string) => string, findNote: (id: string) => NotePosition | undefined): string {
  const at = (beat?: number) => beat === undefined ? '' : `第 ${beat.toFixed(2)} 拍`
  const provided = (values: Array<string | undefined>) => values.filter(Boolean).join('、')
  const targetCount = (ids: string[]) => new Set(ids.map(id => findNote(id)?.id ?? id)).size
  switch (action.type) {
    case 'add_note': {
      const pitch = action.drumId ? drumVoice(action.drumId).name : action.pitch ?? `${action.frequency} Hz`
      return `在「${trackName(action.trackId)}」${at(action.beat)}添加 ${pitch} 音符`
    }
    case 'add_ratio_note': {
      const parent = findNote(action.parentId)
      const name = action.trackId === undefined ? parent?.trackName ?? trackName() : trackName(action.trackId)
      return `在「${name}」${at(action.beat ?? parent?.beat)}添加 ${action.direction === 'down' ? '下行 ' : ''}${action.ratio} 纯律音符（父音 ${action.parentId}）`
    }
    case 'add_chord': {
      const name = action.harmonics?.join(':') ?? CHORD_PRESETS.find(preset => preset.id === action.presetId)?.name ?? action.presetId
      const track = action.trackId === undefined ? findNote(action.rootId)?.trackName ?? trackName() : trackName(action.trackId)
      return `在「${track}」以 ${action.rootId} 为根音添加 ${name} 和弦`
    }
    case 'modify_notes': {
      const parent = typeof action.parentId === 'string' ? findNote(action.parentId) : undefined
      const changes = provided([
        action.beat === undefined ? undefined : `起拍 ${action.beat}`, action.beatDelta === undefined ? undefined : `移动 ${action.beatDelta} 拍`,
        action.duration === undefined ? undefined : `时长 ${action.duration} 拍`, action.velocity === undefined ? undefined : `力度 ${action.velocity}`,
        action.frequency === undefined ? undefined : `频率 ${action.frequency} Hz`, action.pitchDelta, action.color,
        action.parentId === null ? '解除父音连线' : action.parentId === undefined ? undefined : `连接到父音 ${action.parentId}${parent ? `（${parent.trackName}）` : ''}`,
        action.ratio === undefined ? undefined : `比值 ${action.ratio}`,
        action.direction === undefined ? undefined : action.direction === 'up' ? '方向上行' : '方向下行',
        action.muted === undefined ? undefined : action.muted ? '静音' : '取消静音'
      ])
      return `修改${action.noteIds.length ? ` ${targetCount(action.noteIds)} 个音符` : '选中音符'}（${changes}）`
    }
    case 'delete_notes': return `删除 ${targetCount(action.noteIds)} 个音符`
    case 'add_track': {
      const name = instrumentName(action.synthId, action.builtinId)
      return `新建${action.trackType === 'drum' ? '鼓' : '乐器'}轨「${action.name}」${name ? `并设为${name}` : ''}`
    }
    case 'set_instrument': return `将「${trackName(action.trackId)}」的乐器切换为${instrumentName(action.synthId, action.builtinId)}`
    case 'set_project': return '更新工程设置 ' + provided([
      action.bpm === undefined ? undefined : `${action.bpm} BPM`, action.signature,
      action.bars === undefined ? undefined : `${action.bars} 小节`
    ])
    case 'set_tuning': return '更新律制 ' + provided([
      action.tuningSystem && tuningSystems[action.tuningSystem], action.jiPreset && JI_PRESET_NAMES[action.jiPreset],
      action.wellPreset && WELL_TEMPERAMENT_NAMES[action.wellPreset], action.regularPreset && REGULAR_TEMPERAMENT_NAMES[action.regularPreset],
      action.tuningEdo === undefined ? undefined : `${action.tuningEdo}-EDO`,
      action.pitchTonic === undefined ? undefined : `主音 ${TONIC_NAMES[action.pitchTonic]}`,
      action.referenceHz === undefined ? undefined : `参考频率 ${action.referenceHz} Hz`,
      action.harmonize === undefined ? undefined : `和谐化${action.harmonize ? '开启' : '关闭'}`
    ])
    case 'set_fx_preset': return `为「${trackName(action.trackId)}」套用效果器预设「${FX_PRESETS.find(preset => preset.id === action.presetId)?.name ?? action.presetId}」`
  }
}

function lookup<T>(id: string, saved: ReadonlyMap<string, T>, refs: ReadonlyMap<string, T>, aliases?: Readonly<Record<string, string>>): T | undefined {
  if (id.startsWith('$')) {
    const temporary = refs.get(id.slice(1))
    if (temporary !== undefined) return temporary
  }
  if (aliases && Object.hasOwn(aliases, id)) return saved.get(aliases[id])
  return saved.get(id) ?? refs.get(id)
}

export function describeAiActions(plan: AiActionPlan, project: JiProject, activeTrackId: string, aliases?: AiContextAliases): string[] {
  const tracks = new Map(project.tracks.map(track => [track.id, track.name]))
  const notes = new Map<string, NotePosition>(project.tracks.flatMap(track =>
    track.notes.map(note => [note.id, { id: note.id, trackName: track.name, beat: note.beat }])
  ))
  const trackRefs = new Map<string, string>()
  const noteRefs = new Map<string, NotePosition>()
  const findNote = (id: string) => lookup(id, notes, noteRefs, aliases?.notes)
  const trackName = (id?: string) => id === undefined ? tracks.get(activeTrackId) ?? activeTrackId : lookup(id, tracks, trackRefs, aliases?.tracks) ?? id
  return plan.actions.map((action, index) => {
    const error = actionError(action)
    if (error) return `第 ${index + 1} 条指令：${error}`
    const description = describeAction(action, trackName, findNote)
    if (action.type === 'add_track' && action.ref) trackRefs.set(action.ref, action.name.trim().slice(0, 80))
    if (action.type === 'add_note' && action.ref) noteRefs.set(action.ref, { id: `$${action.ref}`, trackName: trackName(action.trackId), beat: action.beat })
    if (action.type === 'add_ratio_note' && action.ref) {
      const parent = findNote(action.parentId)
      const beat = action.beat ?? parent?.beat
      if (beat !== undefined) {
        const name = action.trackId === undefined ? parent?.trackName ?? trackName() : trackName(action.trackId)
        noteRefs.set(action.ref, { id: `$${action.ref}`, trackName: name, beat })
      }
    }
    return description
  })
}

function parsePitch(input: string, referenceHz: number): number | undefined {
  const name = /^([A-G])([#♯b♭]?)(-?\d+)$/i.exec(input.trim())
  if (!name) return parseFrequencyInput(input, referenceHz)
  const [, letter, accidental, octave] = name
  const offset = accidental === '#' || accidental === '♯' ? 1 : accidental ? -1 : 0
  const midi = 12 * (Number(octave) + 1) + NATURAL_PITCH_CLASSES['CDEFGAB'.indexOf(letter.toUpperCase())] + offset
  return 440 * 2 ** ((midi - 69) / 12)
}

function validatePlacement(project: JiProject, track: Track, note: JiNote, previousDuration?: number): void {
  if (!beat(note.beat) || (!duration(note.duration) && !(note.duration === previousDuration && note.duration > 0)) || note.beat + note.duration <= note.beat) throw new Error('音符起拍或时长超出范围')
  projectBarsForContent({ ...project, tracks: [{ ...track, notes: [note], audioClips: [] }] }, 4)
}

function setInstrument(track: Track, synthId?: string, builtinId?: string): void {
  if (track.type === 'audio') throw new Error('音频轨不支持切换乐器')
  let instrument: InstrumentState
  if (synthId) {
    const preset = (track.type === 'drum' ? DRUM_KITS : SYNTH_INSTRUMENTS).find(item => item.id === synthId)
    if (!preset) throw new Error(`此轨道不支持合成器 ${synthId}`)
    instrument = { kind: 'synth', synthId, name: preset.name, programIndex: 0 }
  } else {
    const preset = BUILTIN_INSTRUMENTS.find(item => item.id === builtinId)
    if (!preset || track.type === 'drum') throw new Error(`此轨道不支持采样乐器 ${builtinId}`)
    instrument = { kind: 'builtin', builtinId, name: preset.name, programIndex: 0 }
  }
  if (track.type === 'drum') {
    for (const note of track.notes) note.drumId = drumVoiceFromMidi(drumVoiceForNote(track, note).midi).id
  }
  track.instrument = instrument
}

function updateTuning(project: JiProject, action: Extract<AiAction, { type: 'set_tuning' }>): void {
  const system = action.tuningSystem ?? project.tuningSystem
  if (system !== project.tuningSystem
    || system === 'preset' && action.jiPreset !== undefined
    || system === 'well' && action.wellPreset !== undefined
    || system === 'regular' && action.regularPreset !== undefined
    || system === 'edo' && action.tuningEdo !== undefined) delete project.tuningName
  if (action.jiPreset !== undefined) project.jiPreset = action.jiPreset
  if (action.wellPreset !== undefined) project.wellPreset = action.wellPreset
  if (action.regularPreset !== undefined) project.regularTemperament = defaultRegularTemperament(action.regularPreset)
  if (action.harmonize !== undefined) project.harmonizeRatiosToEdo = action.harmonize
  if (action.pitchTonic !== undefined) project.pitchTonic = action.pitchTonic
  if (action.referenceHz !== undefined) project.referenceHz = action.referenceHz
  if (action.tuningEdo !== undefined && action.tuningEdo !== project.tuningEdo) {
    project.tuningEdo = action.tuningEdo
    if (system === 'edo') project.tuningIntervals = sanitizeTuningIntervals(project.tuningIntervals, system, project.tuningEdo, project)
  }
  project.tuningSystem = system
}

type ModifyNotesAction = Extract<AiAction, { type: 'modify_notes' }>
type NoteEntry = { note: JiNote; track: Track }
type NoteIndex = ReturnType<typeof indexNoteRelationships>

type PitchEditIndexes = {
  before: NoteIndex
  current: NoteIndex
}

function* noteAncestors(note: JiNote, index: NoteIndex, requireRatio = false): IterableIterator<JiNote> {
  const visited = new Set([note.id])
  let child = note
  while (child.parentId && (!requireRatio || child.ratio)) {
    const parent = index.byId.get(child.parentId)
    if (!parent || parent.trackId !== note.trackId) return
    if (visited.has(parent.id)) throw new Error('纯律连线不能指向自身或后代，也不能形成环')
    visited.add(parent.id)
    yield parent
    child = parent
  }
}

function recalculateChecked(index: NoteIndex, rootIds: readonly string[]): void {
  for (const id of rootIds) {
    if (!frequency(index.byId.get(id)!.frequency)) throw new Error(`音符 ${id} 的频率超出 8–24000 Hz`)
  }
  recalculateRatioDescendants(index, rootIds)
  for (const child of ratioDescendants(index, rootIds)) {
    const parent = index.byId.get(child.parentId!)
    const hz = parent && child.ratio && !child.edoPitchOverride ? parent.frequency * ratioValue(child.ratio) : child.frequency
    if (!frequency(hz)) throw new Error(`关联音 ${child.id} 的频率超出 8–24000 Hz`)
  }
}

function editPitch(
  project: JiProject, track: Track, note: JiNote, indexes: PitchEditIndexes,
  input: string | number, adjustedRoots: Set<JiNote>
): void {
  if (track.type === 'drum' || track.type === 'audio') throw new Error('此轨道不支持修改旋律音高')
  const original = indexes.before.byId.get(note.id)!
  const ancestors = [...noteAncestors(original, indexes.before, true)]
  const absolute = typeof input === 'number'
  const tuning = absolute ? { ...project, harmonizeRatiosToEdo: false } : project
  let edit
  if (ancestors.length) {
    const root = ancestors.pop()!
    const value = parseFrequencyInput(String(input), original.frequency)
    const linkedHz = [...ancestors.reverse(), original].reduce((hz, child) => hz * ratioValue(child.ratio!), root.frequency)
    const hz = root.frequency * ((value ?? NaN) / linkedHz)
    if (!frequency(value) || !frequency(hz)) throw new Error('音高输入无效或调整后频率超出 8–24000 Hz')
    edit = { root, frequency: hz, exact: project.harmonizeRatiosToEdo }
  } else {
    edit = resolveFrequencyEdit(original, track, indexes.before, tuning, String(input))
  }
  if ('error' in edit && edit.error) throw new Error('音高输入无效或调整后频率超出 8–24000 Hz')
  const originalRoot = indexes.current.byId.get(edit.root.id)!
  if (adjustedRoots.has(originalRoot)) return
  const originals = [originalRoot, ...ratioDescendants(indexes.current, [originalRoot.id])]
  const staged = originals.map(original => ({ ...original }))
  const stagedIndex = indexNoteRelationships(staged)
  const root = staged[0]
  root.frequency = absolute && originalRoot === note ? input : edit.frequency
  if (originalRoot !== note) {
    for (const child of [original, ...ancestors]) delete stagedIndex.byId.get(child.id)!.edoPitchOverride
  }
  if (edit.exact || absolute && project.harmonizeRatiosToEdo) root.edoPitchOverride = true
  else if (project.harmonizeRatiosToEdo) delete root.edoPitchOverride
  recalculateChecked(stagedIndex, [root.id])
  originals.forEach((original, i) => {
    original.frequency = staged[i].frequency
    if (staged[i].edoPitchOverride) original.edoPitchOverride = true
    else if (!Object.hasOwn(staged[i], 'edoPitchOverride')) delete original.edoPitchOverride
  })
  adjustedRoots.add(originalRoot)
}

function noteChanges(project: JiProject, track: Track, note: JiNote, action: ModifyNotesAction): Partial<JiNote> {
  const beat = (action.beat ?? note.beat) + (action.beatDelta ?? 0)
  const duration = action.duration ?? note.duration
  if (beat !== note.beat || duration !== note.duration) validatePlacement(project, track, { ...note, beat, duration }, note.duration)
  const changes: Partial<JiNote> = { beat, duration }
  if (action.velocity !== undefined) changes.velocity = action.velocity
  if (action.color !== undefined) changes.color = action.color
  if (action.muted !== undefined) changes.muted = action.muted
  return changes
}

function editNoteLinks(
  project: JiProject, selected: ReadonlySet<NoteEntry>, action: ModifyNotesAction, input: string | number | undefined,
  findParent: (id: string, track: Track, savedId: boolean) => NoteEntry
): void {
  const stagedTracks = new Map<Track, { notes: JiNote[]; byId: ReadonlyMap<string, JiNote>; edits: Set<JiNote> }>()
  for (const { note, track } of selected) {
    let stage = stagedTracks.get(track)
    if (!stage) {
      const notes = track.notes.map(note => ({ ...note }))
      stage = { notes, byId: new Map(notes.map(note => [note.id, note])), edits: new Set() }
      stagedTracks.set(track, stage)
    }
    const edited = stage.byId.get(note.id)!
    Object.assign(edited, noteChanges(project, track, note, action))
    stage.edits.add(edited)
    if (action.parentId === null) {
      delete edited.parentId
      delete edited.ratio
      continue
    }
    const parentId = action.parentId ?? note.parentId
    if (!parentId) throw new Error(`音符 ${note.id} 无父音，请指定 parentId`)
    const { note: parent } = findParent(parentId, track, action.parentId === undefined)
    const ratio = action.ratio === undefined ? note.ratio : parseActionRatio(action.ratio, action.direction ?? note.ratio?.direction)
    if (!ratio) throw new Error(`音符 ${note.id} 缺少 ratio`)
    edited.parentId = parent.id
    edited.ratio = { ...ratio, direction: action.direction ?? ratio.direction }
    delete edited.edoPitchOverride
  }

  for (const [track, stage] of stagedTracks) {
    const current = indexNoteRelationships(stage.notes)
    if (action.parentId !== null) {
      // Start above any nested edits so each is recalculated from its updated parent.
      const roots: string[] = []
      for (const note of stage.edits) {
        const ancestors = [...noteAncestors(note, current)]
        if (ancestors.some(parent => stage.edits.has(parent))) continue
        note.frequency = ancestors[0].frequency * ratioValue(note.ratio!)
        roots.push(note.id)
      }
      recalculateChecked(current, roots)
    }
    if (input !== undefined) {
      const before = indexNoteRelationships(stage.notes.map(note => ({ ...note })))
      const adjustedRoots = new Set<JiNote>()
      for (const note of stage.edits) {
        const target = action.parentId === null && typeof input === 'string' ? parseFrequencyInput(input, note.frequency) : input
        if (target === undefined || typeof target === 'number' && !frequency(target)) throw new Error('音高输入无效或调整后频率超出 8–24000 Hz')
        editPitch(project, track, note, { before, current }, target, adjustedRoots)
      }
    }
  }

  for (const [track, stage] of stagedTracks) {
    for (const note of track.notes) {
      const edited = stage.byId.get(note.id)!
      Object.assign(note, edited)
      if (!Object.hasOwn(edited, 'parentId')) delete note.parentId
      if (!Object.hasOwn(edited, 'ratio')) delete note.ratio
      if (!Object.hasOwn(edited, 'edoPitchOverride')) delete note.edoPitchOverride
    }
  }
}

export function applyAiActions(project: JiProject, activeTrackId: string, selectedNoteIds: readonly string[], plan: AiActionPlan, aliases?: AiContextAliases): AiApplyResult {
  const result: AiApplyResult = { applied: 0, createdNoteIds: [], createdTrackIds: [], descriptions: [], warnings: [] }
  if (!Array.isArray(plan?.actions)) {
    result.warnings.push('指令计划缺少 actions 数组')
    return result
  }

  const tracks = new Map(project.tracks.map(track => [track.id, track]))
  const notes = new Map<string, NoteEntry>()
  for (const track of project.tracks) for (const note of track.notes) notes.set(note.id, { note, track })
  const trackRefs = new Map<string, Track>()
  const noteRefs = new Map<string, NoteEntry>()
  const declaredRefs = new Set<string>()
  const findTrack = (id?: string) => id === undefined ? tracks.get(activeTrackId) : lookup(id, tracks, trackRefs, aliases?.tracks)
  const requireTrack = (id?: string) => {
    const track = findTrack(id)
    if (!track) throw new Error(`找不到轨道 ${id ?? activeTrackId}`)
    return track
  }
  const findNote = (id: string) => {
    const entry = lookup(id, notes, noteRefs, aliases?.notes)
    return entry && notes.get(entry.note.id) === entry ? entry : undefined
  }
  const findParent = (id: string, track?: Track, savedId = false): NoteEntry => {
    const entry = savedId ? notes.get(id) : findNote(id)
    if (!entry || entry.note.ghost || entry.track.type === 'drum' || entry.track.type === 'audio') {
      throw new Error(`找不到可用于纯律连线的旋律音符 ${id}`)
    }
    if (track && track !== entry.track) throw new Error('纯律连线的父音和子音须在同一轨道')
    return entry
  }
  const addNote = (track: Track, note: JiNote, ref?: string) => {
    const entry = { note, track }
    track.notes.push(note)
    notes.set(note.id, entry)
    result.createdNoteIds.push(note.id)
    if (ref !== undefined) noteRefs.set(ref, entry)
  }

  for (const [index, action] of plan.actions.entries()) {
    const warn = (message: string) => { result.warnings.push(`第 ${index + 1} 条指令：${message}`) }
    const error = actionError(action)
    if (error) { warn(error); continue }
    try {
      const ref = 'ref' in action ? action.ref : undefined
      if (ref !== undefined && declaredRefs.has(ref)) throw new Error(`重复的临时引用 ${ref}`)
      const description = describeAction(action, id => findTrack(id)?.name ?? id ?? activeTrackId, id => {
        const entry = findNote(id)
        return entry && { id: entry.note.id, trackName: entry.track.name, beat: entry.note.beat }
      })
      switch (action.type) {
        case 'add_note': {
          const track = requireTrack(action.trackId)
          if (track.type === 'audio' || (track.type !== 'drum' && action.drumId !== undefined)) throw new Error('此轨道不支持所请求的音符类型')
          const drumHz = action.drumId === undefined ? undefined : 440 * 2 ** ((drumVoice(action.drumId).midi - 69) / 12)
          const hz = action.frequency ?? (action.pitch === undefined ? drumHz : parsePitch(action.pitch, tuningTonicFrequency(project)))
          if (hz === undefined || !frequency(hz)) throw new Error('音名无效或频率超出 8–24000 Hz')
          const note: JiNote = {
            id: uid('note'), trackId: track.id, beat: action.beat, duration: action.duration,
            frequency: hz, velocity: action.velocity ?? .8, color: action.color, drumId: action.drumId
          }
          if (track.type === 'drum' && track.instrument.kind !== 'sf2' && !note.drumId) {
            note.drumId = drumVoiceFromMidi(Math.round(69 + 12 * Math.log2(hz / 440))).id
          }
          validatePlacement(project, track, note)
          addNote(track, note, ref)
          break
        }
        case 'add_ratio_note': {
          const { track, note: parent } = findParent(action.parentId, action.trackId === undefined ? undefined : requireTrack(action.trackId))
          const ratio = parseActionRatio(action.ratio, action.direction)!
          const note: JiNote = {
            id: uid('note'), trackId: track.id, parentId: parent.id, ratio, frequency: parent.frequency * ratioValue(ratio),
            beat: action.beat ?? parent.beat, duration: action.duration ?? parent.duration,
            velocity: action.velocity ?? parent.velocity, color: action.color
          }
          if (!frequency(note.frequency) || !velocity(note.velocity)) throw new Error('纯律音符的频率或力度超出范围')
          validatePlacement(project, track, note)
          addNote(track, note, ref)
          break
        }
        case 'add_chord': {
          const { track, note: root } = findParent(action.rootId, action.trackId === undefined ? undefined : requireTrack(action.trackId))
          const harmonics = action.harmonics ?? CHORD_PRESETS.find(preset => preset.id === action.presetId)?.harmonics
          if (!harmonics) throw new Error(`找不到和弦预设 ${action.presetId}`)
          const staged: JiNote[] = []
          for (const harmonic of new Set(harmonics.slice(1))) {
            if (harmonic === harmonics[0]) continue
            const [numerator, denominator] = normalizeRatio(Math.max(harmonic, harmonics[0]), Math.min(harmonic, harmonics[0]))
            const ratio = parseRatio(numerator, denominator, harmonic < harmonics[0] ? 'down' : 'up')
            const note: JiNote = {
              id: uid('note'), trackId: track.id, beat: root.beat, duration: action.duration ?? root.duration,
              frequency: root.frequency * ratioValue(ratio), velocity: action.velocity ?? root.velocity,
              color: root.color, muted: root.muted, parentId: root.id, ratio
            }
            if (!frequency(note.frequency) || !velocity(note.velocity)) throw new Error('和弦音的频率或力度超出范围')
            validatePlacement(project, track, note)
            staged.push(note)
          }
          if (!staged.length) throw new Error('和弦缺少相对于根音的新音程')
          for (const note of staged) addNote(track, note)
          break
        }
        case 'modify_notes':
        case 'delete_notes': {
          const selected = new Set<NoteEntry>()
          let missing = false
          const useSelection = action.type === 'modify_notes' && action.noteIds.length === 0
          for (const id of new Set(useSelection ? selectedNoteIds : action.noteIds)) {
            const entry = useSelection ? notes.get(id) : findNote(id)
            if (entry) selected.add(entry)
            else { missing = true; warn(`找不到音符 ${id}`) }
          }
          if (!selected.size) { warn('没有可操作的音符'); continue }
          if (action.type === 'delete_notes') {
            const removed = new Set([...selected].map(({ note }) => note.id))
            for (const id of removed) notes.delete(id)
            for (const track of project.tracks) {
              if (track.notes.some(note => removed.has(note.id))) track.notes = track.notes.filter(note => !removed.has(note.id))
              for (const note of track.notes) {
                if (note.parentId && removed.has(note.parentId)) {
                  delete note.parentId
                  delete note.ratio
                }
              }
            }
          } else {
            const hz = action.frequency !== undefined && action.pitchDelta !== undefined
              ? parseFrequencyInput(action.pitchDelta, action.frequency) : action.frequency
            if (action.frequency !== undefined && (hz === undefined || !frequency(hz))) throw new Error('音高输入无效或频率超出 8–24000 Hz')
            const input = hz ?? action.pitchDelta
            if (action.parentId !== undefined || action.ratio !== undefined || action.direction !== undefined) {
              if (missing) continue
              editNoteLinks(project, selected, action, input, findParent)
              break
            }
            const indexes = new Map<Track, PitchEditIndexes>()
            const adjustedRoots = new Set<JiNote>()
            let changed = false
            for (const { note, track } of selected) {
              try {
                const changes = noteChanges(project, track, note, action)
                if (input !== undefined) {
                  let trackIndexes = indexes.get(track)
                  if (!trackIndexes) {
                    trackIndexes = {
                      before: indexNoteRelationships(track.notes.map(note => ({ ...note }))),
                      current: indexNoteRelationships(track.notes)
                    }
                    indexes.set(track, trackIndexes)
                  }
                  editPitch(project, track, note, trackIndexes, input, adjustedRoots)
                }
                Object.assign(note, changes)
                changed = true
              } catch (error) {
                warn(`${note.id}：${error instanceof Error ? error.message : String(error)}`)
              }
            }
            if (!changed) continue
          }
          break
        }
        case 'add_track': {
          const make = action.trackType === 'drum' ? makeDrumTrack : makeTrack
          const track = make(project.tracks.length, action.name.trim().slice(0, 80))
          if (action.color !== undefined) track.color = action.color
          if (action.synthId !== undefined || action.builtinId !== undefined) setInstrument(track, action.synthId, action.builtinId)
          project.tracks.push(track)
          tracks.set(track.id, track)
          if (ref !== undefined) trackRefs.set(ref, track)
          result.createdTrackIds.push(track.id)
          break
        }
        case 'set_instrument': setInstrument(requireTrack(action.trackId), action.synthId, action.builtinId); break
        case 'set_project': {
          const bpm = action.bpm ?? project.bpm
          const signature = action.signature === undefined ? project.signature : sanitizeSignature(action.signature)
          const bars = projectBarsForContent({ ...project, bpm, signature, bars: action.bars ?? project.bars })
          Object.assign(project, { bpm, signature, bars })
          break
        }
        case 'set_tuning': updateTuning(project, action); break
        case 'set_fx_preset': {
          const preset = FX_PRESETS.find(preset => preset.id === action.presetId)
          if (!preset) throw new Error(`找不到效果器预设 ${action.presetId}`)
          preset.apply(requireTrack(action.trackId))
          break
        }
      }
      if (ref !== undefined) declaredRefs.add(ref)
      result.applied++
      result.descriptions.push(description)
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error))
    }
  }

  try {
    project.bars = projectBarsForContent(project)
  } catch (error) {
    result.warnings.push(error instanceof Error ? error.message : String(error))
  }
  return result
}
