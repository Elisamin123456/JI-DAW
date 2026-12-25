import { drumVoiceForNote, midiDrumVoice } from './drums'
import { sanitizeSignature } from './project-codec'
import { makeDrumTrack, makeTrack, uid } from './project-tracks'
import { gcd } from './ratio'
import { meter } from './timing'
import { NATURAL_PITCH_CLASSES, spelledNotePitch, tuningPitches } from './tuning'
import type { JiNote, JiProject, Track } from './types'

interface XmlNode {
  name: string
  attributes: Record<string, string>
  children: XmlNode[]
  text: string
}

const localName = (name: string) => name.slice(name.lastIndexOf(':') + 1)
const child = (node: XmlNode | undefined, name: string) => node?.children.find(item => item.name === name)
const children = (node: XmlNode | undefined, name: string) => node?.children.filter(item => item.name === name) ?? []
const value = (node: XmlNode | undefined, name: string) => child(node, name)?.text.trim()
const steps = 'CDEFGAB'
const midiToHz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12)

const xmlEntities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decodeXml(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    if (!entity.startsWith('#')) return xmlEntities[entity] ?? whole
    const code = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

function parseXml(xml: string): XmlNode {
  const document: XmlNode = { name: '', attributes: {}, children: [], text: '' }
  const stack = [document]
  // DOCTYPE is skipped as text. No external or internal entities are evaluated.
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE(?:[^"'[\]>]|"[^"]*"|'[^']*'|\[[\s\S]*?\])*?>|<\/?[a-zA-Z_][\w.:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+/gy
  const tagName = /^<\/?([\w.:-]+)/
  const attributes = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let offset = 0
  while (offset < xml.length) {
    const match = tokens.exec(xml)
    if (!match) throw new Error('MusicXML 标签无效')
    const token = match[0], parent = stack[stack.length - 1]
    offset = tokens.lastIndex
    if (token.startsWith('<![CDATA[')) parent.text += token.slice(9, -3)
    else if (!token.startsWith('<')) parent.text += decodeXml(token)
    else if (token.startsWith('</')) {
      if (stack.length === 1 || parent.name !== localName(tagName.exec(token)![1])) throw new Error('MusicXML 标签未正确闭合')
      stack.pop()
    } else if (tagName.test(token)) {
      const match = tagName.exec(token)!
      const node: XmlNode = { name: localName(match[1]), children: [], attributes: Object.create(null), text: '' }
      for (const [, name, double, single] of token.slice(match[0].length).matchAll(attributes)) {
        node.attributes[localName(name)] = decodeXml(double ?? single)
      }
      parent.children.push(node)
      if (!token.endsWith('/>')) stack.push(node)
    }
  }
  if (stack.length !== 1 || document.children.length !== 1) throw new Error('MusicXML 文档结构无效')
  return document.children[0]
}

function pitchNumber(node: XmlNode, prefix = ''): number {
  const step = value(node, prefix + 'step') ?? ''
  const octave = Number(value(node, prefix + 'octave'))
  if (!step || !steps.includes(step) || step.length !== 1 || !Number.isInteger(octave)) return NaN
  const alter = prefix ? 0 : Number(value(node, 'alter') ?? 0)
  return (octave + 1) * 12 + NATURAL_PITCH_CLASSES[steps.indexOf(step)] + alter
}

function timeSignature(time: XmlNode | undefined): string | undefined {
  const tops = children(time, 'beats'), bottoms = children(time, 'beat-type')
  if (!tops.length || tops.length !== bottoms.length) return undefined
  const denominators = bottoms.map(item => Number(item.text.trim()))
  const bottom = Math.max(...denominators)
  const top = tops.reduce((sum, item, index) => {
    const beats = item.text.split('+').reduce((total, beat) => total + Number(beat), 0)
    return sum + beats * bottom / denominators[index]
  }, 0)
  if (!(top > 0) || !(bottom > 0) || !Number.isFinite(top / bottom)) return undefined
  return top + '/' + bottom
}

const beatUnitLengths: Record<string, number> = {
  maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: .5,
  '16th': .25, '32nd': .125, '64th': .0625, '128th': .03125, '256th': .015625
}

function tempo(node: XmlNode): number | undefined {
  const sound = node.name === 'sound' ? node : child(node, 'sound')
  const bpm = Number(sound?.attributes.tempo)
  if (bpm > 0 && Number.isFinite(bpm)) return bpm
  for (const direction of children(node, 'direction-type')) {
    const metronome = child(direction, 'metronome'), unit = value(metronome, 'beat-unit') ?? ''
    const rate = Number(value(metronome, 'per-minute')), dots = children(metronome, 'beat-unit-dot').length
    const result = rate * beatUnitLengths[unit] * (2 - 2 ** -dots)
    if (result > 0 && Number.isFinite(result)) return result
  }
  return undefined
}

interface ScoreNote {
  beat: number
  duration: number
  pitch: number
  velocity: number
  unpitched: boolean
  voice: string
  tieStart: boolean
  tieStop: boolean
}
interface ScoreMeasure {
  span: number
  implicit: boolean
  signature?: string
  notes: ScoreNote[]
  tempos: Array<{ beat: number; bpm: number }>
}

function readMeasures(part: XmlNode, unpitchedKeys: Map<string, number>): ScoreMeasure[] {
  let divisions = 1, partTranspose = 0
  const staffTransposes = new Map<string, number>()
  return children(part, 'measure').map((measure, index) => {
    const parsed: ScoreMeasure = { span: 0, implicit: measure.attributes.implicit === 'yes' || (index === 0 && measure.attributes.number === '0'), notes: [], tempos: [] }
    let cursor = 0, chordStart = 0
    const transposes: Array<{ beat: number; staff?: string; semitones: number }> = []
    for (const item of measure.children) {
      if (item.name === 'attributes') {
        const nextDivisions = Number(value(item, 'divisions'))
        if (nextDivisions > 0 && Number.isFinite(nextDivisions)) divisions = nextDivisions
        parsed.signature = timeSignature(child(item, 'time')) ?? parsed.signature
        for (const transpose of children(item, 'transpose')) {
          const semitones = Number(value(transpose, 'chromatic') ?? 0) + 12 * Number(value(transpose, 'octave-change') ?? 0)
          if (Number.isFinite(semitones)) transposes.push({ beat: cursor, staff: transpose.attributes.number, semitones })
        }
      } else if (item.name === 'direction' || item.name === 'sound') {
        const bpm = tempo(item)
        if (bpm !== undefined) {
          const soundOffset = item.name === 'direction' ? value(child(item, 'sound'), 'offset') : value(item, 'offset')
          const offset = Number(soundOffset ?? value(item, 'offset') ?? 0) / divisions
          parsed.tempos.push({ beat: Math.max(0, cursor + (Number.isFinite(offset) ? offset : 0)), bpm })
        }
      } else if (item.name === 'backup' || item.name === 'forward' || item.name === 'note') {
        const duration = Number(value(item, 'duration')) / divisions
        if (!(duration > 0) || !Number.isFinite(duration)) continue
        if (item.name === 'backup') { cursor = Math.max(0, cursor - duration); chordStart = cursor; continue }
        if (item.name === 'forward') {
          cursor += duration
          parsed.span = Math.max(parsed.span, cursor)
          continue
        }
        const chord = Boolean(child(item, 'chord'))
        const beat = chord ? chordStart : cursor
        if (!chord) { chordStart = cursor; cursor += duration }
        parsed.span = Math.max(parsed.span, beat + duration)
        if (child(item, 'rest')) continue
        const pitched = child(item, 'pitch'), unpitched = child(item, 'unpitched')
        const displayPitch = unpitched ? pitchNumber(unpitched, 'display-') : NaN
        const instrument = child(item, 'instrument')?.attributes.id
        const drumKey = instrument === undefined ? undefined : unpitchedKeys.get(instrument)
        const pitch = pitched ? pitchNumber(pitched) : unpitched ? drumKey ?? (Number.isFinite(displayPitch) ? Math.min(127, Math.max(0, displayPitch)) : 35) : NaN
        if (!Number.isFinite(pitch) || !(midiToHz(pitch) > 0) || !Number.isFinite(midiToHz(pitch))) continue
        const soundTies = children(item, 'tie'), ties = soundTies.length ? soundTies : children(child(item, 'notations'), 'tied')
        const dynamics = Number(item.attributes.dynamics) * .9 / 1.27
        parsed.notes.push({ beat, duration, pitch, velocity: Number.isFinite(dynamics) ? Math.max(0, Math.min(1, dynamics / 100)) : .8,
          unpitched: Boolean(unpitched), voice: (value(item, 'staff') ?? '1') + ':' + (value(item, 'voice') ?? '1'),
          tieStart: ties.some(tie => tie.attributes.type === 'start' || tie.attributes.type === 'continue'),
          tieStop: ties.some(tie => tie.attributes.type === 'stop' || tie.attributes.type === 'continue')
        })
      }
    }
    transposes.sort((a, b) => a.beat - b.beat)
    const applyTranspose = ({ staff, semitones }: typeof transposes[number]) => {
      if (staff !== undefined) staffTransposes.set(staff, semitones)
      else { partTranspose = semitones; staffTransposes.clear() }
    }
    let next = 0
    for (const note of [...parsed.notes].sort((a, b) => a.beat - b.beat)) {
      while (next < transposes.length && transposes[next].beat <= note.beat) applyTranspose(transposes[next++])
      if (!note.unpitched) note.pitch += staffTransposes.get(note.voice.split(':', 1)[0]) ?? partTranspose
    }
    while (next < transposes.length) applyTranspose(transposes[next++])
    parsed.notes = parsed.notes.filter(note => Number.isFinite(midiToHz(note.pitch)) && midiToHz(note.pitch) > 0)
    return parsed
  })
}

export interface ImportedMusicXml {
  name?: string
  bpm: number
  signature: string
  bars: number
  tracks: Track[]
}

export function parseMusicXml(xml: string): ImportedMusicXml {
  const score = parseXml(xml.replace(/^\uFEFF/, ''))
  if (score.name !== 'score-partwise') throw new Error('仅支持 MusicXML score-partwise 乐谱')
  const definitions = new Map(children(child(score, 'part-list'), 'score-part').map(part => [part.attributes.id, part]))
  const parts = children(score, 'part').map(part => {
    const definition = definitions.get(part.attributes.id), midi = children(definition, 'midi-instrument')
    const unpitchedKeys = new Map<string, number>()
    for (const instrument of midi) {
      const key = Number(value(instrument, 'midi-unpitched')) - 1
      if (Number.isInteger(key) && key >= 0 && key <= 127) unpitchedKeys.set(instrument.attributes.id, key)
    }
    return { part, definition, midi, measures: readMeasures(part, unpitchedKeys) }
  })
  if (!parts.length) throw new Error('MusicXML 没有分部')
  const count = parts.reduce((max, part) => Math.max(max, part.measures.length), 0)
  const starts: number[] = []
  let timeline = 0, signature = '4/4', firstSignature = '4/4', tempoBeat = Infinity, bpm = 120
  for (let index = 0; index < count; index++) {
    starts.push(timeline)
    const measures = parts.flatMap(part => part.measures[index] ? [part.measures[index]] : [])
    signature = measures.find(measure => measure.signature)?.signature ?? signature
    if (index === 0) firstSignature = sanitizeSignature(signature)
    const [top, bottom] = signature.split('/').map(Number)
    const nominal = top * 4 / bottom
    const duration = Math.max(...measures.map(measure => measure.span))
    for (const measure of measures) for (const change of measure.tempos) {
      if (timeline + change.beat >= tempoBeat) continue
      tempoBeat = timeline + change.beat
      bpm = change.bpm
    }
    timeline += measures.some(measure => measure.implicit) && duration > 0 ? duration : Math.max(duration, nominal)
  }
  const tracks = parts.map(({ part, definition, midi, measures }, index) => {
    const name = value(definition, 'part-name') || part.attributes.id || '轨道 ' + (index + 1)
    const scoreNotes = measures.flatMap((measure, position) => measure.notes.map(note => ({ ...note, beat: starts[position] + note.beat })))
    const drum = scoreNotes.length ? scoreNotes.every(note => note.unpitched) : midi.some(item => value(item, 'midi-channel') === '10')
    const track = drum ? makeDrumTrack(index, name) : makeTrack(index, name)
    const bank = Number(value(midi[0], 'midi-bank')) - 1
    if (Number.isInteger(bank) && bank >= 0 && bank <= 16383) track.instrument.midiBank = bank
    const program = Number(value(midi[0], 'midi-program')) - 1
    if (Number.isInteger(program) && program >= 0 && program <= 127) {
      track.instrument.midiProgram = program
      if (!drum) track.instrument.programIndex = program
      delete track.instrument.programName
    }
    const waiting = new Map<string, JiNote[]>()
    for (const note of scoreNotes) {
      const key = note.voice + ':' + note.pitch + ':' + note.unpitched
      const candidates = waiting.get(key) ?? []
      const previousIndex = note.tieStop ? candidates.findIndex(previous => Math.abs(previous.beat + previous.duration - note.beat) < 1e-7) : -1
      const previous = previousIndex < 0 ? undefined : candidates.splice(previousIndex, 1)[0]
      const current: JiNote = previous ?? {
        id: uid('note'), trackId: track.id, beat: note.beat, duration: note.duration, frequency: midiToHz(note.pitch),
        velocity: note.velocity, drumId: note.unpitched ? midiDrumVoice(note.pitch).id : undefined
      }
      if (previous) current.duration = note.beat + note.duration - current.beat
      else track.notes.push(current)
      if (note.tieStart) candidates.push(current)
      if (candidates.length) waiting.set(key, candidates)
      else waiting.delete(key)
    }
    track.notes.sort((left, right) => left.beat - right.beat)
    return track
  })
  const title = value(score, 'movement-title') || value(child(score, 'work'), 'work-title')
  return { name: title, bpm, signature: firstSignature, bars: Math.ceil(timeline / meter(firstSignature).barLength - 1e-9), tracks }
}

const preferredDivisions = 10080
const ticksPerDivision = 1_000_000
const durationValue = (ticks: number) => String(ticks / ticksPerDivision)
const naturalPitches = Array.from({ length: 10 }, (_, octave) => NATURAL_PITCH_CLASSES.map((pitch, index) => ({ pitch: (octave + 1) * 12 + pitch, step: steps[index], octave }))).flat()
const escapeXml = (text: string) => text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/[&<>"']/g, char => '&' + Object.keys(xmlEntities).find(key => xmlEntities[key] === char) + ';')
type NoteSpelling = ReturnType<typeof spelledNotePitch>

const pitchXml = (midi: number, unpitched: boolean, spelling: NoteSpelling) => {
  const resolved = spelling ?? naturalPitches.reduce((best, item) => Math.abs(midi - item.pitch) < Math.abs(midi - best.pitch) ? item : best)
  const step = resolved.step
  const octave = Math.max(0, Math.min(9, resolved.octave))
  if (unpitched) return '<unpitched><display-step>' + step + '</display-step><display-octave>' + octave + '</display-octave></unpitched>'
  const alter = (midi - ((octave + 1) * 12 + NATURAL_PITCH_CLASSES[steps.indexOf(step)])).toFixed(9)
  return '<pitch><step>' + step + '</step><alter>' + alter + '</alter><octave>' + octave + '</octave></pitch>'
}

interface TimedNote {
  note: JiNote
  end: number
}
interface NoteGroup {
  start: number
  end: number
  notes: TimedNote[]
}
interface ScoreSegment {
  start: number
  end: number
  voice: number
  notes: Array<TimedNote & { tieStart: boolean; tieStop: boolean }>
}

function splitIntoMeasures(notes: JiNote[], measureTicks: number, ticksPerBeat: number): Map<number, ScoreSegment[]> {
  const groups = new Map<number, NoteGroup>()
  for (const note of notes) {
    const start = Math.max(0, Math.round(note.beat * ticksPerBeat))
    const end = Math.max(start + 1, Math.round((note.beat + note.duration) * ticksPerBeat))
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new Error('音符位置超出 MusicXML 导出范围')
    const group = groups.get(start)
    if (group) {
      group.notes.push({ note, end })
      group.end = Math.max(group.end, end)
    } else groups.set(start, { start, end, notes: [{ note, end }] })
  }
  const measures = new Map<number, ScoreSegment[]>(), voices: number[] = []
  for (const group of [...groups.values()].sort((left, right) => left.start - right.start)) {
    const free = voices.findIndex(end => end <= group.start)
    const voice = free === -1 ? voices.length : free
    voices[voice] = group.end
    // MusicXML allows chord members to stop early; the first note advances the cursor.
    const chord = group.notes.sort((left, right) => right.end - left.end)
    for (let tick = group.start; tick < group.end;) {
      const index = Math.floor(tick / measureTicks), measureStart = index * measureTicks
      const segmentEnd = Math.min(group.end, measureStart + measureTicks)
      const sounding = chord.filter(note => note.end > tick).map(({ note, end }) => ({
        note, end: Math.min(end, segmentEnd) - measureStart, tieStart: segmentEnd < end, tieStop: tick > group.start
      }))
      const segment = { start: tick - measureStart, end: segmentEnd - measureStart, voice: voice + 1, notes: sounding }
      const measure = measures.get(index)
      if (measure) measure.push(segment)
      else measures.set(index, [segment])
      tick = segmentEnd
    }
  }
  return measures
}

function isDrumTrack(track: Track): boolean {
  return track.type === 'drum' || (track.instrument.kind === 'sf2' && track.instrument.bank === 128)
}

function measureXml(segments: ScoreSegment[], length: number, track: Track, partId: string, spell: (note: JiNote) => NoteSpelling): string {
  const rest = (duration: number, voice: number) => '<note><rest' + (duration === length && voice === 1 ? ' measure="yes"' : '') + '/><duration>' + durationValue(duration) + '</duration><voice>' + voice + '</voice></note>'
  if (!segments.length) return rest(length, 1)
  const voices = new Map<number, ScoreSegment[]>()
  for (const segment of segments) {
    const voice = voices.get(segment.voice)
    if (voice) voice.push(segment)
    else voices.set(segment.voice, [segment])
  }
  const body: string[] = [], drum = isDrumTrack(track)
  for (const [voice, notes] of voices) {
    if (body.length) body.push('<backup><duration>' + durationValue(length) + '</duration></backup>')
    let cursor = 0
    for (const group of notes) {
      if (group.start > cursor) body.push(rest(group.start - cursor, voice))
      group.notes.forEach(({ note, end, tieStart, tieStop }, index) => {
        const pitch = drum ? drumVoiceForNote(track, note).midi : 69 + 12 * Math.log2(note.frequency / 440)
        const ties = (tag: 'tie' | 'tied') => (tieStop ? '<' + tag + ' type="stop"/>' : '') + (tieStart ? '<' + tag + ' type="start"/>' : '')
        body.push('<note dynamics="' + (note.velocity * 12700 / 90).toFixed(4) + '">' + (index ? '<chord/>' : '') + pitchXml(pitch, drum, spell(note))
          + '<duration>' + durationValue(end - group.start) + '</duration>' + ties('tie')
          + (drum ? '<instrument id="' + partId + 'D' + pitch + '"/>' : '') + '<voice>' + voice + '</voice>'
          + (tieStart || tieStop ? '<notations>' + ties('tied') + '</notations>' : '') + '</note>')
      })
      cursor = group.end
    }
    if (cursor < length) body.push(rest(length - cursor, voice))
  }
  return body.join('\n')
}

export function exportMusicXml(project: JiProject): string {
  const { numerator: top, denominator: bottom } = meter(project.signature)
  // Choose divisions divisible by the denominator after converting whole notes to quarters.
  const unit = bottom / gcd(4, bottom)
  const divisions = Math.round(preferredDivisions / unit) * unit
  const ticksPerBeat = divisions * ticksPerDivision
  const measureTicks = top * (divisions * 4 / bottom) * ticksPerDivision
  const sources = project.tracks.filter(track => track.type !== 'audio')
  if (!sources.length) throw new Error('没有可导出的乐谱轨道')
  let measureCount = 1
  const pitches = tuningPitches(project)
  const parts = sources.map((track, index) => {
    const id = 'P' + (index + 1)
    const notes = track.notes.filter(note => !note.muted && !note.ghost && note.frequency > 0 && Number.isFinite(note.frequency))
    const measures = splitIntoMeasures(notes, measureTicks, ticksPerBeat)
    for (const number of measures.keys()) measureCount = Math.max(measureCount, number + 1)
    const drum = isDrumTrack(track)
    const notesById = new Map(track.notes.map(note => [note.id, note]))
    const spell = (note: JiNote) => drum ? undefined : spelledNotePitch(note, notesById, project, note.frequency, pitches)
    const drums = new Set(drum ? notes.map(note => drumVoiceForNote(track, note).midi) : [])
    const program = Math.max(0, Math.min(127, Math.round(track.instrument.midiProgram ?? track.instrument.programIndex))) + 1
    const instrument = (instrumentId: string, name: string) => '<score-instrument id="' + instrumentId + '"><instrument-name>' + escapeXml(name) + '</instrument-name></score-instrument>'
    const instruments = instrument(id + 'I', track.instrument.name) + [...drums].map(key => instrument(id + 'D' + key, midiDrumVoice(key).name)).join('')
    const midi = '<midi-instrument id="' + id + 'I">' + (drum ? '<midi-channel>10</midi-channel>' : '')
      + (track.instrument.midiBank === undefined ? '' : '<midi-bank>' + (track.instrument.midiBank + 1) + '</midi-bank>')
      + '<midi-program>' + program + '</midi-program></midi-instrument>' + [...drums].map(key => '<midi-instrument id="' + id + 'D' + key + '"><midi-channel>10</midi-channel><midi-unpitched>' + (key + 1) + '</midi-unpitched></midi-instrument>').join('')
    return { id, track, measures, spell, definition: '<score-part id="' + id + '"><part-name>' + escapeXml(track.name) + '</part-name>' + instruments + midi + '</score-part>' }
  })
  const header = '<attributes><divisions>' + divisions + '</divisions><time><beats>' + top + '</beats><beat-type>' + bottom + '</beat-type></time></attributes>'
  const bpm = project.bpm.toFixed(8)
  const direction = '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>' + bpm + '</per-minute></metronome></direction-type><sound tempo="' + bpm + '"/></direction>'
  const playback = parts.map(({ id, track, measures, spell }, partIndex) => {
    const body = Array.from({ length: measureCount }, (_, index) => '<measure number="' + (index + 1) + '">\n'
      + (index === 0 ? header + (partIndex === 0 ? direction : '') + '\n' : '')
      + measureXml(measures.get(index) ?? [], measureTicks, track, id, spell) + '\n</measure>').join('\n')
    return '<part id="' + id + '">\n' + body + '\n</part>'
  })
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">', '<work><work-title>' + escapeXml(project.name) + '</work-title></work>',
    '<part-list>', ...parts.map(part => part.definition), '</part-list>', ...playback, '</score-partwise>', ''].join('\n')
}
