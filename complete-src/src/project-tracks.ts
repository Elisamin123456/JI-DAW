import { defaultSf2Instrument } from './soundfonts'
import type { Track } from './types'

export const TRACK_COLORS = ['#f2b24d', '#69aef5', '#ab87ef', '#73d398', '#f27992', '#6fd2d9', '#d08bd5']
export const MIN_NOTE_DURATION = 1 / 32

export const BUILTIN_INSTRUMENTS = [
  { id: 'salamander-piano', name: 'Salamander Grand Piano' },
  { id: 'vcsl-strumstick', name: 'VCSL Strumstick' },
  { id: 'vcsl-vibraphone', name: 'VCSL Vibraphone' },
  { id: 'vcsl-ksharp', name: 'VCSL K‑Sharp' },
  { id: 'vcsl-pipeorgan-rode', name: 'VCSL Pipe Organ Rode' }
] as const

export const uid = (prefix: string) => `${prefix}-${crypto.randomUUID()}`

export function makeTrack(index: number, name = `轨道 ${index + 1}`): Track {
  return { id: uid('track'), type: 'instrument', name, color: TRACK_COLORS[index % TRACK_COLORS.length], volume: .8, pan: 0, muted: false, solo: false, height: 78, instrument: defaultSf2Instrument(), notes: [], annotations: [], audioClips: [] }
}

export function makeDrumTrack(index: number, name = '鼓组'): Track {
  const track = makeTrack(index, name)
  track.type = 'drum'
  track.color = '#e58b72'
  track.instrument = defaultSf2Instrument(true)
  return track
}
