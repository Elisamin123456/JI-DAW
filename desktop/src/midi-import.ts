import { midiDrumVoice } from './drums'
import type { MidiNoteEvent, ParsedMidi } from './midi'
import { makeDrumTrack, makeTrack, uid } from './project-tracks'
import type { Track } from './types'

export function midiImportTracks(midi: ParsedMidi): Track[] {
  const tracks: Track[] = []
  midi.tracks.forEach((source, sourceIndex) => {
    const groups = new Map<string, { channel: number; program: number; bank: number; notes: MidiNoteEvent[] }>()
    for (const note of source.notes) {
      const bank = note.bank ?? 0
      // Format 1 may use several channels for independent bends within one source part.
      const channelGroup = midi.format === 1 && note.channel !== 9 ? 'melodic' : String(note.channel)
      const key = channelGroup + ':' + bank + ':' + note.program
      const group = groups.get(key) ?? { channel: note.channel, program: note.program, bank, notes: [] }
      group.notes.push(note)
      groups.set(key, group)
    }
    if (!groups.size && source.patch) groups.set('empty', { ...source.patch, notes: [] })
    for (const { channel, program, bank, notes } of groups.values()) {
      const baseName = source.name || '轨道 ' + (sourceIndex + 1)
      const name = groups.size === 1 ? baseName : baseName + (channel === 9 ? ' · 鼓组' : ' · Ch ' + (channel + 1))
      const track = channel === 9 ? makeDrumTrack(tracks.length, name) : makeTrack(tracks.length, name)
      track.instrument.midiProgram = program
      track.instrument.midiBank = bank
      if (channel !== 9) {
        track.instrument.programIndex = program
        delete track.instrument.programName
      }
      track.notes = notes.map(note => {
        const voice = channel === 9 ? midiDrumVoice(note.pitch) : undefined
        const midiPitch = voice ? voice.midi : (note.tunedPitch ?? note.pitch) + note.bendSemitones
        return {
          id: uid('note'), trackId: track.id, beat: note.tick / midi.division,
          duration: note.durationTicks / midi.division, frequency: 440 * 2 ** ((midiPitch - 69) / 12),
          velocity: note.velocity / 127, drumId: voice?.id
        }
      })
      tracks.push(track)
    }
  })
  return tracks
}
