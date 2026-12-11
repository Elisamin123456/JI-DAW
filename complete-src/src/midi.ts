export interface MidiNoteEvent {
  tick: number
  durationTicks: number
  pitch: number
  velocity: number
  channel: number
  program: number
  bendSemitones: number
  bank?: number
  tunedPitch?: number
}

interface MidiPatch {
  channel: number
  program: number
  bank: number
}

export interface MidiTrackData {
  name: string
  notes: MidiNoteEvent[]
  patch?: MidiPatch
}

export interface ParsedMidi {
  format: number
  division: number
  bpm: number
  signature?: string
  tracks: MidiTrackData[]
}

interface EventPosition { tick: number; track: number; order: number }
type TuningEvent = EventPosition & (
  { bank: number; program: number; pitches: Array<[number, number]> }
  | { channelMask: number; offsets: number[] }
)
interface TrackNote extends MidiNoteEvent {
  position: EventPosition
  tuningProgram: number
  tuningBank: number
}
interface RawMidiTrack extends MidiTrackData {
  notes: TrackNote[]
}

const comparePosition = (a: EventPosition, b: EventPosition) => a.tick - b.tick || a.track - b.track || a.order - b.order

class Reader {
  offset = 0
  constructor(readonly bytes: Uint8Array) {}
  remaining(): number { return this.bytes.length - this.offset }
  u8(): number {
    if (this.remaining() < 1) throw new Error('MIDI 文件意外结束')
    return this.bytes[this.offset++]
  }
  u16(): number { return this.u8() * 0x100 + this.u8() }
  u32(): number { return this.u16() * 0x10000 + this.u16() }
  take(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || this.remaining() < length) throw new Error('MIDI 数据块长度无效')
    const value = this.bytes.subarray(this.offset, this.offset + length); this.offset += length; return value
  }
  id(): string { return String.fromCharCode(...this.take(4)) }
}

function variableLength(reader: Reader): number {
  let value = 0
  for (let index = 0; index < 4; index++) {
    const byte = reader.u8(); value = value * 128 + (byte & 0x7f)
    if (!(byte & 0x80)) return value
  }
  throw new Error('MIDI 可变长度数值无效')
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes).replace(/\0+$/g, '').trim()
}

function readMts(data: number[], position: EventPosition): TuningEvent | undefined {
  if ((data[0] !== 0x7e && data[0] !== 0x7f) || data[2] !== 8 || data.at(-1) !== 0xf7 || data.slice(0, -1).some(byte => byte > 127)) return
  const type = data[3]
  if (type === 8 || type === 9) {
    const stride = type === 8 ? 1 : 2
    if (data.length !== 8 + 12 * stride) return
    const channelMask = ((data[4] & 3) << 14) | (data[5] << 7) | data[6]
    const offsets = Array.from({ length: 12 }, (_, key) => {
      const index = 7 + key * stride
      return type === 8 ? (data[index] - 64) / 100 : ((data[index] << 7 | data[index + 1]) - 8192) / 8192
    })
    return { ...position, channelMask, offsets }
  }
  const single = type === 2 || type === 7, bulk = type === 1 || type === 4
  if (!single && !bulk) return
  const hasBank = type === 4 || type === 7
  const bank = hasBank ? data[4] : 0, index = hasBank ? 5 : 4
  const program = data[index], count = single ? data[index + 1] : 128
  const start = index + (single ? 2 : 17), stride = single ? 4 : 3
  if (data.length !== start + count * stride + (bulk ? 2 : 1)) return
  const pitches: Array<[number, number]> = []
  for (let entry = 0; entry < count; entry++) {
    const offset = start + entry * stride
    const key = single ? data[offset] : entry
    const x = offset + Number(single)
    const pitch = data[x] + (data[x + 1] * 128 + data[x + 2]) / 16384
    if (pitch < 128 - 1 / 16384) pitches.push([key, pitch])
  }
  return { ...position, bank, program, pitches }
}

interface MidiMeta {
  tempos: Array<{ tick: number; microseconds: number }>
  signatures: Array<{ tick: number; value: string }>
  tunings: TuningEvent[]
}

function parseTrack(bytes: Uint8Array, division: number, track: number, meta: MidiMeta): RawMidiTrack {
  const reader = new Reader(bytes), notes: TrackNote[] = []
  const channels = Array.from({ length: 16 }, () => ({
    program: 0, bankMsb: 0, bankLsb: 0, bank: 0, bend: 8192, range: 2, cents: 0, rpnMsb: 127, rpnLsb: 127, tuningBank: 0, tuningProgram: 0
  }))
  const open = new Map<number, Array<Omit<TrackNote, 'durationTicks'>>>()
  let tick = 0, runningStatus = 0, name = '', lastTick = 0, order = 0
  let patch: MidiPatch | undefined
  let channelPrefix: number | undefined
  let sysex: number[] | undefined
  const finish = (key: number) => {
    const queue = open.get(key), start = queue?.shift()
    if (!start) return
    notes.push({ ...start, durationTicks: Math.max(1, tick - start.tick) })
    if (!queue?.length) open.delete(key)
  }
  while (reader.remaining() > 0) {
    tick += variableLength(reader); lastTick = Math.max(lastTick, tick)
    const position = { tick, track, order: order++ }
    let status = reader.u8(), firstData: number | undefined
    if (status < 0x80) {
      if (runningStatus < 0x80) throw new Error('MIDI Running Status 无效')
      firstData = status; status = runningStatus
    } else if (status < 0xf0) runningStatus = status
    if (status === 0xff) {
      runningStatus = 0
      const type = reader.u8(), data = reader.take(variableLength(reader))
      if (type === 0x03 && !name) name = text(data)
      else if (type === 0x20 && data.length === 1 && data[0] < 16) channelPrefix = data[0]
      else if (type === 0x51 && data.length === 3) meta.tempos.push({ tick, microseconds: data[0] * 0x10000 + data[1] * 0x100 + data[2] })
      else if (type === 0x58 && data.length >= 2) meta.signatures.push({ tick, value: data[0] + '/' + 2 ** data[1] })
      if (type === 0x2f) break
      continue
    }
    if (status === 0xf0 || status === 0xf7) {
      runningStatus = 0
      const payload = reader.take(variableLength(reader))
      if (status === 0xf0) sysex = []
      const start = status === 0xf7 && !sysex && payload[0] === 0xf0 ? 1 : 0
      if (start) sysex = []
      if (sysex) {
        for (const byte of payload.subarray(start)) sysex.push(byte)
        if (sysex.at(-1) === 0xf7) {
          const tuning = readMts(sysex, position)
          if (tuning) meta.tunings.push(tuning)
          sysex = undefined
        }
      }
      continue
    }
    if (status >= 0xf0) throw new Error('不支持的 MIDI 系统事件：0x' + status.toString(16))
    const command = status & 0xf0, channel = status & 0x0f, state = channels[channel]
    const data1 = firstData ?? reader.u8()
    if (command === 0xc0) {
      state.bank = state.bankMsb * 128 + state.bankLsb
      state.program = data1
      patch ??= { channel, program: data1, bank: state.bank }
      continue
    }
    if (command === 0xd0) continue
    const data2 = reader.u8()
    if (command === 0xe0) { state.bend = data1 | (data2 << 7); continue }
    if (command === 0xb0) {
      if (data1 === 0) state.bankMsb = data2
      else if (data1 === 32) state.bankLsb = data2
      else if (data1 === 101) state.rpnMsb = data2
      else if (data1 === 100) state.rpnLsb = data2
      else if (data1 === 98 || data1 === 99) { state.rpnMsb = 127; state.rpnLsb = 127 }
      else if (state.rpnMsb === 0) {
        if (state.rpnLsb === 0 && data1 === 6) state.range = data2
        if (state.rpnLsb === 0 && data1 === 38) state.cents = data2
        if (state.rpnLsb === 3 && data1 === 6) state.tuningProgram = data2
        if (state.rpnLsb === 4 && data1 === 6) state.tuningBank = data2
      }
      continue
    }
    const key = channel * 128 + data1
    if (command === 0x90 && data2 > 0) {
      const queue = open.get(key) ?? []
      queue.push({ tick, velocity: data2, pitch: data1, channel, program: state.program, bank: state.bank, position,
        bendSemitones: (state.bend - 8192) / 8192 * (state.range + state.cents / 100), tuningProgram: state.tuningProgram, tuningBank: state.tuningBank })
      open.set(key, queue)
    } else if (command === 0x80 || command === 0x90) finish(key)
  }
  tick = lastTick
  for (const queue of open.values()) for (const start of queue) tick = Math.max(tick, start.tick + division)
  for (const key of open.keys()) while (open.has(key)) finish(key)
  notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
  return { name, notes, patch: patch ?? (channelPrefix === undefined ? undefined : { channel: channelPrefix, program: 0, bank: 0 }) }
}

function applyMts(tracks: RawMidiTrack[], changes: TuningEvent[]): void {
  if (!changes.length) return
  const active = new Map<number, Map<number, { pitch: number; position: EventPosition }>>()
  const scales = new Map<number, Extract<TuningEvent, { channelMask: number }>>()
  const notes = tracks.flatMap(track => track.notes).sort((a, b) => comparePosition(a.position, b.position))
  changes.sort(comparePosition)
  let index = 0
  for (const note of notes) {
    while (index < changes.length && comparePosition(changes[index], note.position) <= 0) {
      const change = changes[index++]
      if ('channelMask' in change) {
        for (let channel = 0; channel < 16; channel++) {
          if (change.channelMask & (1 << channel)) scales.set(channel, change)
        }
      } else {
        const id = change.bank * 128 + change.program
        const tuning = active.get(id) ?? new Map()
        for (const [key, pitch] of change.pitches) tuning.set(key, { pitch, position: change })
        active.set(id, tuning)
      }
    }
    if (note.channel === 9) continue
    const single = active.get(note.tuningBank * 128 + note.tuningProgram)?.get(note.pitch)
    const scale = scales.get(note.channel)
    note.tunedPitch = scale && (!single || comparePosition(scale, single.position) > 0)
      ? note.pitch + scale.offsets[note.pitch % 12] : single?.pitch
  }
}

export function parseMidi(bytes: Uint8Array): ParsedMidi {
  const reader = new Reader(bytes)
  if (reader.id() !== 'MThd') throw new Error('不是标准 MIDI 文件')
  const headerLength = reader.u32(); if (headerLength < 6) throw new Error('MIDI 头无效')
  const header = new Reader(reader.take(headerLength)), format = header.u16(), trackCount = header.u16(), division = header.u16()
  if (format > 2) throw new Error('不支持的 MIDI 格式：' + format)
  if (division & 0x8000) throw new Error('暂不支持 SMPTE 时间格式的 MIDI')
  if (!division) throw new Error('MIDI PPQN 无效')
  const meta: MidiMeta = { tempos: [], signatures: [], tunings: [] }, tracks: RawMidiTrack[] = []
  while (reader.remaining() >= 8 && tracks.length < trackCount) {
    const id = reader.id(), length = reader.u32(), data = reader.take(length)
    if (id !== 'MTrk') continue
    const track = parseTrack(data, division, tracks.length, meta)
    if (format === 2) applyMts([track], meta.tunings.splice(0))
    tracks.push(track)
  }
  if (!tracks.length || tracks.length !== trackCount) throw new Error('MIDI 轨道数量与文件头不符')
  if (format !== 2) applyMts(tracks, meta.tunings)
  meta.tempos.sort((a, b) => a.tick - b.tick)
  meta.signatures.sort((a, b) => a.tick - b.tick)
  const microseconds = meta.tempos[0]?.microseconds || 500000
  return {
    format, division, bpm: Math.max(20, Math.min(400, 60000000 / microseconds)), signature: meta.signatures[0]?.value,
    tracks: tracks.map(({ name, patch, notes }) => ({
      name, patch, notes: notes.map(({ position, tuningProgram, tuningBank, ...note }) => note)
    }))
  }
}

/** Return a complete real-time MTS SysEx message, including F0 and F7. */
export function createMtsSingleNoteTuning(
  changes: ReadonlyArray<{ key: number; frequency: number }>,
  options: { program?: number; bank?: number; deviceId?: number } = {}
): Uint8Array {
  const { program = 0, bank, deviceId = 127 } = options
  const byte = (value: number) => Number.isInteger(value) && value >= 0 && value <= 127
  if (!byte(program) || !byte(deviceId) || (bank !== undefined && !byte(bank)) || changes.length === 0 || changes.length > 127) throw new Error('MTS 单音调律参数无效')
  const data = [0xf0, 0x7f, deviceId, 8, bank === undefined ? 2 : 7]
  if (bank !== undefined) data.push(bank)
  data.push(program, changes.length)
  for (const { key, frequency } of changes) {
    const pitch = Math.round((69 + 12 * Math.log2(frequency / 440)) * 16384)
    if (!byte(key) || !Number.isFinite(pitch) || pitch < 0 || pitch >= 128 * 16384 - 1) throw new Error('MTS 键号或频率超出范围')
    data.push(key, pitch >>> 14, (pitch >>> 7) & 127, pitch & 127)
  }
  data.push(0xf7)
  return Uint8Array.from(data)
}
