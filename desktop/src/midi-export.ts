import type { InstrumentState, JiNote, JiProject, Track } from './types'
import { drumVoiceForNote } from './drums'
import { meter, meterChangesForProject, swungNoteRange, tempoChangesForProject } from './timing'

import { createMtsSingleNoteTuning } from './midi'

export { createMtsSingleNoteTuning }

const PPQN = 960
const CHANNELS = Array.from({ length: 16 }, (_, index) => index).filter(index => index !== 9)
type MidiEvent = { tick: number; order: number; bytes: number[] }
type ExportNote = { note: JiNote; start: number; end: number }
type MidiExportOptions = { tuningMode?: 'pitch-bend' | 'mts' }

function variableLength(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0x0fffffff) throw new Error('事件间隔超出标准 MIDI 可变整数范围')
  let remaining = value
  const output = [remaining & 0x7f]
  while ((remaining >>= 7) > 0) output.unshift((remaining & 0x7f) | 0x80)
  return output
}

function chunk(id: string, data: Uint8Array): Uint8Array {
  const output = new Uint8Array(8 + data.length)
  output.set(new TextEncoder().encode(id))
  new DataView(output.buffer).setUint32(4, data.length)
  output.set(data, 8)
  return output
}

function trackName(name: string): MidiEvent {
  const data = new TextEncoder().encode(name)
  return { tick: 0, order: 0, bytes: [0xff, 0x03, ...variableLength(data.length), ...data] }
}

function trackChunk(events: MidiEvent[]): Uint8Array {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order)
  const data: number[] = []
  let previousTick = 0
  for (const event of events) {
    data.push(...variableLength(event.tick - previousTick))
    for (const byte of event.bytes) data.push(byte)
    previousTick = event.tick
  }
  data.push(0, 0xff, 0x2f, 0)
  return chunk('MTrk', Uint8Array.from(data))
}

function patchEvents(events: MidiEvent[], channel: number, instrument: InstrumentState, mts: boolean): void {
  const fallback = channel === 9 && instrument.programIndex > 127 ? 0 : instrument.programIndex
  const program = Math.max(0, Math.min(127, Math.round(instrument.midiProgram ?? fallback)))
  const bank = Math.max(0, Math.min(16383, Math.round(instrument.midiBank ?? instrument.bank ?? 0)))
  for (const bytes of [[0xb0 | channel, 0, bank >>> 7], [0xb0 | channel, 32, bank & 127], [0xc0 | channel, program]]) {
    events.push({ tick: 0, order: 0, bytes })
  }
  if (channel === 9) return
  const data = mts ? [[100, 3], [6, channel]] : [[100, 0], [6, 2], [38, 0]]
  for (const [control, value] of [[101, 0], ...data, [101, 127], [100, 127]]) {
    events.push({ tick: 0, order: 0, bytes: [0xb0 | channel, control, value] })
  }
}

function exportNotes(track: Track, project: JiProject): ExportNote[] {
  return track.notes.filter(note => !note.muted && !note.ghost && (track.type === 'drum' || (Number.isFinite(note.frequency) && note.frequency > 0)))
    .map(note => {
      const swung = swungNoteRange(note.beat, note.duration, project)
      const start = Math.max(0, Math.round(swung.start * PPQN))
      return { note, start, end: Math.max(start + 1, Math.round(swung.end * PPQN)) }
    }).sort((a, b) => a.start - b.start)
}

function separateDrumHits(sources: Track[], notesByTrack: ReadonlyMap<Track, ExportNote[]>): void {
  const hits = sources.flatMap((track, index) => track.type === 'drum'
    ? notesByTrack.get(track)!.map(hit => ({ hit, index, pitch: drumVoiceForNote(track, hit.note).midi })) : [])
  hits.sort((a, b) => a.hit.start - b.hit.start || a.index - b.index)
  const previous = new Map<number, typeof hits[number]>()
  for (const entry of hits) {
    const { pitch, hit, index } = entry
    const preceding = previous.get(pitch)
    if (preceding) {
      // At equal ticks, an earlier SMF track can be read before a later track's Note Off.
      const trackGap = Number(preceding.index > index)
      const earliest = preceding.hit.start + 1 + trackGap
      hit.start = Math.max(hit.start, earliest)
      hit.end = Math.max(hit.end, hit.start + 1)
      preceding.hit.end = Math.min(preceding.hit.end, hit.start - trackGap)
    }
    previous.set(pitch, entry)
  }
}

function musicalTrack(track: Track, notes: ExportNote[], available: number[], mts: boolean): Uint8Array {
  const events = [trackName(track.name)]
  const add = (tick: number, order: number, ...bytes: number[]) => events.push({ tick, order, bytes })
  const drum = track.type === 'drum'
  const states: Array<{ channel: number; bend: number; active: Map<number, number> }> = []
  const allocate = () => {
    const channel = available.shift()
    if (channel === undefined) throw new Error('轨道“' + track.name + '”无法导出：MIDI 1.0 的 15 个旋律通道已耗尽，请减少轨道或同时发声的独立弯音')
    const state = { channel, bend: 8192, active: new Map<number, number>() }
    states.push(state)
    patchEvents(events, channel, track.instrument, mts)
    return state
  }
  if (drum) patchEvents(events, 9, track.instrument, mts)
  if (!drum && !notes.length) {
    if (available.length) allocate()
    else add(0, 0, 0xff, 0x20, 1, 0)
  }
  for (const { note, start, end } of notes) {
    let channel = 9, pitch: number
    if (drum) pitch = drumVoiceForNote(track, note).midi
    else {
      const exactPitch = 69 + 12 * Math.log2(note.frequency / 440)
      pitch = Math.max(0, Math.min(127, Math.round(exactPitch)))
      const bend = mts ? 8192 : Math.round(8192 + (exactPitch - pitch) * 4096)
      if (bend < 0 || bend > 16383) throw new Error('轨道“' + track.name + '”的音符超出 MIDI 音域和 ±2 半音弯音范围')
      for (const state of states) for (const [key, until] of state.active) if (until <= start) state.active.delete(key)
      // Prefer a sounding channel already at this bend, so an idle channel remains free.
      const state = states.find(item => item.active.size && item.bend === bend && !item.active.has(pitch))
        ?? states.find(item => !item.active.size) ?? allocate()
      channel = state.channel
      if (mts) {
        try {
          const message = createMtsSingleNoteTuning([{ key: pitch, frequency: note.frequency }], { program: channel })
          add(start, 2, message[0], ...variableLength(message.length - 1), ...message.subarray(1))
        } catch {
          throw new Error('轨道“' + track.name + '”的音符超出 MTS 音域')
        }
      } else if (state.bend !== bend) {
        add(start, 2, 0xe0 | channel, bend & 0x7f, bend >>> 7)
        state.bend = bend
      }
      state.active.set(pitch, end)
    }
    const velocity = Math.max(1, Math.min(127, Math.round(note.velocity * 127)))
    add(start, 3, 0x90 | channel, pitch, velocity)
    add(end, 1, 0x80 | channel, pitch, 0)
  }
  return trackChunk(events)
}

export function exportMidi(project: JiProject, { tuningMode = 'pitch-bend' }: MidiExportOptions = {}): Uint8Array {
  const melodicTracks = project.tracks.filter(track => track.type !== 'audio')
  const anySolo = melodicTracks.some(track => track.solo)
  const sources = melodicTracks.filter(track => !track.muted && (!anySolo || track.solo))
  if (!sources.length) throw new Error('没有可导出的轨道')
  if (sources.length >= 65535) throw new Error('轨道数超出 MIDI Format 1 文件上限')

  const tempoMetaEvent = (tick: number, bpm: number): MidiEvent => {
    const microseconds = Math.round(60_000_000 / Math.max(20, Math.min(400, bpm)))
    return { tick, order: 0, bytes: [0xff, 0x51, 3, (microseconds >>> 16) & 255, (microseconds >>> 8) & 255, microseconds & 255] }
  }
  const meterMetaEvent = (tick: number, sig: string): MidiEvent => {
    const { numerator, denominator } = meter(sig)
    // SMF stores the denominator as a power-of-two exponent. Event times stay in quarter notes.
    const lowerPower = Math.floor(Math.log2(denominator))
    const lowerDenominator = 2 ** lowerPower
    const denominatorPower = denominator - lowerDenominator < 2 * lowerDenominator - denominator ? lowerPower : lowerPower + 1
    const clocksPerClick = Math.max(1, Math.round(96 / 2 ** denominatorPower))
    return { tick, order: 0, bytes: [0xff, 0x58, 4, numerator, denominatorPower, clocksPerClick, 8] }
  }
  const meterChanges = meterChangesForProject(project)
  const tempoChanges = tempoChangesForProject(project)
  const conductorEvents: MidiEvent[] = [trackName(project.name)]
  if (!tempoChanges.length || tempoChanges[0].beat > 1e-6) {
    conductorEvents.push(tempoMetaEvent(0, project.bpm))
  }
  for (const change of tempoChanges) {
    conductorEvents.push(tempoMetaEvent(Math.max(0, Math.round(change.beat * PPQN)), change.bpm))
  }
  if (!meterChanges.length || meterChanges[0].beat > 1e-6) {
    conductorEvents.push(meterMetaEvent(0, project.signature))
  }
  for (const change of meterChanges) {
    conductorEvents.push(meterMetaEvent(Math.max(0, Math.round(change.beat * PPQN)), change.signature))
  }
  const conductor = trackChunk(conductorEvents)
  const count = sources.length + 1
  const header = chunk('MThd', Uint8Array.of(0, 1, count >>> 8, count & 255, PPQN >>> 8, PPQN & 255))
  const available = [...CHANNELS], mts = tuningMode === 'mts'
  const notesByTrack = new Map(sources.map(track => [track, exportNotes(track, project)]))
  separateDrumHits(sources, notesByTrack)
  const tracks = new Map<Track, Uint8Array>()
  // Allocate sounding tracks first; empty parts only use channels left over.
  for (const track of sources) {
    if (track.type === 'drum' || notesByTrack.get(track)!.length) {
      tracks.set(track, musicalTrack(track, notesByTrack.get(track)!, available, mts))
    }
  }
  for (const track of sources) if (!tracks.has(track)) tracks.set(track, musicalTrack(track, notesByTrack.get(track)!, available, mts))
  const chunks = [header, conductor, ...sources.map(track => tracks.get(track)!)]
  const result = new Uint8Array(chunks.reduce((size, data) => size + data.length, 0))
  let offset = 0
  for (const data of chunks) { result.set(data, offset); offset += data.length }
  return result
}
