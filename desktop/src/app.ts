import { AudioEngine, retainAudioClipSources } from './audio'
import { NoteViewportIndex } from './viewport-index'
import { barInfoAtBeat, bpmAtBeat, meter, parseSignature, projectBarLines, projectBarsForContent, projectTotalBeats } from './timing'
import { parseTuningInterval } from './xenharmonic'
import defaultProjectText from '../东方旧作音色预制.jidaw?raw'
import { BUNDLED_SOUNDFONTS, setSf2Program, type BundledSoundfontId } from './soundfonts'
import { applyControlBrush, applyControlRamp, CONTROL_LANES, controlLaneSpec, type ControlLaneKind } from './control-lanes'
import { buildChordHarmonicGraph, CHORD_PRESETS, createChordNotes } from './chords'
import { DRUM_KITS, DRUM_VOICES, drumKit, drumVoice, drumVoiceForNote, drumVoiceFromMidi } from './drums'
import { drumLevel, levelText, masterSettings } from './mixer'
import { StudioMixerController } from './mixer-ui'
import { ToolsWindowController, type SelectedNoteAnchor } from './tools-ui'
import { buildChordVoicing } from './tonnetz'
import { AiDrawerController } from './ai-drawer'
import { parseMidi } from './midi'
import { midiImportTracks } from './midi-import'
import { exportMusicXml, parseMusicXml } from './musicxml'
import { exportKbm, exportScl, exportTun, parseKbm, parseScl, parseTun, tuningDefinitionSource } from './tuning-formats'
import { createEffectiveNoteFrequency, indexNoteRelationships, ratioDescendants, recalculateRatioDescendants, resolveFrequencyEdit } from './note-relationships'
import { deserializeProject, normalizeTuningDefinition, sanitizePitchNames, sanitizeProject, sanitizeRegularTemperament, sanitizeSignature, sanitizeTuningSettings, serializeProject, type TuningDefinition } from './project-codec'
import { ProjectStore } from './project-store'
import { BUILTIN_INSTRUMENTS, makeDrumTrack, makeTrack, MIN_NOTE_DURATION, uid } from './project-tracks'
import { exportMidi } from './midi-export'
import { ExportLog, lastExportLog } from './export-log'
import { intervalConnectionAnchors, intervalConnectionStyle, parseRatio, primeLimit, ratioValue, resolveVerticalConnectionOffsets, type VerticalConnectionLayoutItem } from './ratio'
import { DEFAULT_SYNTH_ID, SYNTH_INSTRUMENTS, synthPreset } from './synth'
import { decodeTrackCode, encodeTrackCode, type TrackCodePayload } from './track-code'
import { edoGridPosition, edoHarmonizationActive, generateTwelveToneRatios, intervalQualityMarker, JI_PRESET_NAMES, LEGACY_C4, nearestTunedFrequency, pitchNameForOffset, spelledNotePitch, tuningPitches, customPitchName, tuningFrequencyName, tuningGrid, tuningHarmonizationActive, tuningIntervalRatio, tuningNoteName, tuningPeriod, tuningTonicFrequency, type IntervalQualityMarker } from './tuning'
import { buildPresetScaleNodes, createScaleDefinition, definitionStartBeat, effectiveAllDefinitions, effectiveScaleDefinitions, resolveScaleNodes, SCALE_PRESETS, scaleDefinitionSegments, scaleGuideLinesForDefinition, snapFrequencyAtBeat } from './scale-definitions'
import { defaultRegularTemperament, REGULAR_TEMPERAMENT_NAMES, regularPrimeCents, temperedRatioCents, WELL_TEMPERAMENT_NAMES, wellTemperamentCents } from './temperament'
import type { AudioClip, JiAnnotation, JiNote, JiProject, RatioSpec, RegularTemperament, ScaleDefinition, ScaleDegreeNode, Track, TuningInterval, TuningSystem, WellTemperament } from './types'

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string): T => {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error(`缺少界面元素：${selector}`)
  return element
}
const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value))
const escapeHtml = (value: string) => value.replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!)
const RICH_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'A', 'H1', 'H2', 'H3', 'SPAN', 'FONT'])
function sanitizeRichText(value: string): string {
  const template = document.createElement('template'); template.innerHTML = value.slice(0, 50000)
  const elements = [...template.content.querySelectorAll<HTMLElement>('*')].reverse()
  for (const element of elements) {
    if (!RICH_TAGS.has(element.tagName)) { element.replaceWith(...element.childNodes); continue }
    const href = element.tagName === 'A' ? element.getAttribute('href') || '' : ''
    const color = element.tagName === 'FONT' ? element.getAttribute('color') || '' : ''
    const size = element.tagName === 'FONT' ? element.getAttribute('size') || '' : ''
    const safeStyles: string[] = []
    for (const property of ['color', 'background-color', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-align']) {
      const styleValue = element.style.getPropertyValue(property)
      if (styleValue && !/(url|expression)\s*\(/i.test(styleValue)) safeStyles.push(`${property}:${styleValue}`)
    }
    for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name)
    if (href && /^(https?:|mailto:)/i.test(href)) { element.setAttribute('href', href); element.setAttribute('target', '_blank'); element.setAttribute('rel', 'noreferrer') }
    if (color && /^#[0-9a-f]{3,8}$/i.test(color)) element.setAttribute('color', color)
    if (size && /^[1-7]$/.test(size)) element.setAttribute('size', size)
    if (safeStyles.length) element.setAttribute('style', safeStyles.join(';'))
  }
  return template.innerHTML
}
const INTERVAL_PRESETS: Record<number, Array<[string, string]>> = {
  3: [['9/8', '大全音'], ['4/3', '纯四度'], ['3/2', '纯五度']],
  5: [['10/9', '小全音'], ['6/5', '纯律小三度'], ['5/4', '纯律大三度'], ['8/5', '纯律小六度'], ['5/3', '纯律大六度'], ['9/5', '纯律小七度']],
  7: [['8/7', '七限全音'], ['7/6', '七限小三度'], ['9/7', '七限大三度'], ['7/5', '七限增四度'], ['10/7', '七限减五度'], ['7/4', '谐七度']],
  11: [['12/11', '十一限小二度'], ['11/10', '十一限中二度'], ['11/9', '十一限中三度'], ['14/11', '十一限大三度'], ['11/8', '十一谐音四度'], ['16/11', '十一限减五度'], ['11/7', '十一限小六度'], ['18/11', '十一限中六度'], ['20/11', '十一限中七度'], ['11/6', '十一限大七度']],
  13: [['14/13', '十三限小二度'], ['13/12', '十三限中二度'], ['13/11', '十三限小三度'], ['16/13', '十三限大三度'], ['13/10', '十三限四度'], ['18/13', '十三限增四度'], ['13/9', '十三限减五度'], ['20/13', '十三限五度'], ['13/8', '十三限小六度'], ['22/13', '十三限大六度'], ['24/13', '十三限中七度'], ['13/7', '十三限大七度']],
  17: [['17/8', '第 17 谐音'], ['32/17', '十七限大七度（utonal）']],
  19: [['19/16', '十九限小三度'], ['32/19', '十九限大六度（utonal）']]
}
const PRIME_DEFAULT_RATIOS: Record<number, string> = { 2: '2/1', 3: '3/2', 5: '5/4', 7: '7/4', 11: '11/8', 13: '13/8', 17: '17/8', 19: '19/16' }
const DEFAULT_INTERVAL_RATIOS = new Set(Object.values(PRIME_DEFAULT_RATIOS))
const audio = new AudioEngine()
const DEFAULT_TUNING_KEY = 'ji-daw-default-tuning-v1'

let scalePresetNames: string[] = []

function loadDefaultTuning(): TuningDefinition | null {
  return store.readSetting(DEFAULT_TUNING_KEY, text => normalizeTuningDefinition(JSON.parse(text)))
}

function projectTuningDefinition(target: JiProject): TuningDefinition {
  return {
    version: 1, name: target.tuningName, tonic: target.pitchTonic, system: target.tuningSystem, mode: target.pitchMode,
    edo: target.tuningEdo, harmonizeRatiosToEdo: target.harmonizeRatiosToEdo, intervals: target.tuningIntervals,
    pitchNames: target.pitchNames, pitchRatios: target.tuningSystem === 'preset' ? target.pitchRatios : undefined,
    ...sanitizeTuningSettings(target)
  }
}

function applyTuningDefinition(target: JiProject, definition: TuningDefinition): void {
  const settings = sanitizeTuningSettings(definition)
  target.tuningName = definition.name
  target.jiPreset = settings.jiPreset
  target.wellPreset = settings.wellPreset
  target.regularTemperament = settings.regularTemperament
  target.periodRatio = settings.periodRatio
  target.periodCents = settings.periodCents
  target.referenceHz = settings.referenceHz
  target.keyboardMapping = settings.keyboardMapping
  target.pitchTonic = definition.tonic
  target.tuningSystem = definition.system
  target.tuningEdo = definition.edo
  target.harmonizeRatiosToEdo = definition.harmonizeRatiosToEdo
  target.tuningIntervals = definition.intervals.map(interval => ({ ...interval }))
  target.pitchNames = sanitizePitchNames(definition.pitchNames)
  target.pitchMode = definition.mode
  if (definition.pitchRatios) target.pitchRatios = definition.pitchRatios.map(([n, d]) => [n, d])
  else if (definition.system === 'preset' && !settings.jiPreset) target.pitchRatios = generateTwelveToneRatios(definition.mode)
}

function makeAudioTrack(index: number, fileName: string, path?: string): Track {
  const track = makeTrack(index, fileName.replace(/\.[^.]+$/, '') || `音频 ${index + 1}`)
  track.type = 'audio'
  track.instrument = { kind: 'synth', synthId: DEFAULT_SYNTH_ID, name: '音频', programIndex: 0 }
  track.audioClips = [{ id: uid('audio'), trackId: track.id, name: fileName, path, beat: snap(currentBeat), sourceDuration: 0, gain: 1 }]
  return track
}

const freshDefaultProjects = new WeakSet<JiProject>()

function makeProject(): JiProject {
  const tracks = [makeTrack(0, '和声'), makeTrack(1, '低音'), makeTrack(2, '旋律')]
  const created: JiProject = { version: 2, name: '我的纯律工程', bpm: 120, signature: '4/4', snap: 1, bars: 16, loop: true, metronome: false, swingEnabled: false, swingAmount: 50, pitchRatios: generateTwelveToneRatios('chromatic'), jiPreset: 'duodene', pitchMode: 'chromatic', pitchTonic: 0, tuningSystem: 'preset', tuningEdo: 12, harmonizeRatiosToEdo: false, tuningIntervals: [], scaleDefinitions: [], tracks }
  const defaultTuning = loadDefaultTuning(); if (defaultTuning) applyTuningDefinition(created, defaultTuning)
  return created
}

function makeDefaultProject(): JiProject {
  const created = deserializeProject(defaultProjectText)
  created.scaleDefinitions = []
  for (const track of created.tracks) {
    track.id = uid('track')
    const noteIds = new Map(track.notes.map(note => [note.id, uid('note')]))
    for (const note of track.notes) { note.trackId = track.id; note.parentId = note.parentId ? noteIds.get(note.parentId) ?? note.parentId : undefined; note.id = noteIds.get(note.id)! }
    for (const annotation of track.annotations) { annotation.id = uid('annotation'); annotation.trackId = track.id }
    for (const clip of track.audioClips) { clip.id = uid('audio'); clip.trackId = track.id }
  }
  freshDefaultProjects.add(created)
  return created
}

const store = new ProjectStore(makeDefaultProject, {
  storage: () => window.localStorage,
  onStorageError: () => toast('本机存储写入失败，当前工程仍可编辑并手动保存。', true)
})
let project = store.project
const browserAudioFiles = new Map<string, File>()
const importingAudioTracks = new Set<Track>()

function replaceProject(next: JiProject, preserveHistory = false): void {
  cancelPointerGesture?.()
  editingScaleId = null; activeScaleTrack = null; savedPianoView = null
  store.replace(next, preserveHistory)
  project = store.project
  if (!preserveHistory) retainAudioClipSources(project.tracks, browserAudioFiles)
  importingAudioTracks.clear()
  audio.retainAudioClips(preserveHistory || !window.desktop ? project.tracks : [])
}

let projectPath: string | undefined
let activeTrackId = project.tracks[0].id
let selectedNoteId: string | null = null
let selectedNoteIds = new Set<string>()
let selectedScaleIds = new Set<string>()
let activeTool: 'pen' | 'define' | 'select' | 'text' = 'pen'
let editingScaleId: string | null = null
let activeScaleTrack: Track | null = null
let savedPianoView: { offsetX: number; offsetY: number; scaleX: number; scaleY: number } | null = null
let trackColorDraftTrackId: string | null = null
let controlHeld = false
let showNoteNames = false
let controlLaneOpen = false
let controlLaneHeight = 128
let activeControlLane: ControlLaneKind = 'velocity'
let ccRampPreview: { x1: number; y1: number; x2: number; y2: number } | null = null
let globalPianoMode = false
let selectionBox: { x1: number; y1: number; x2: number; y2: number } | null = null
let currentBeat = 0
let currentNoteDuration = 1
let currentNoteVelocity = .8
type PlaybackFollowMode = 'off' | 'locked' | 'page'
let playbackFollowMode: PlaybackFollowMode = 'off'
let editingAnnotationId: string | null = null
let annotationSelection: Range | null = null
let annotationOriginalHtml = ''
let annotationWasNew = false
let toastTimer = 0
let clipboardNotes: JiNote[] | null = null
let clipboardScales: ScaleDefinition[] | null = null
let clipboardTrackType: Track['type'] = 'instrument'
const view = { offsetX: 80, offsetY: 0, scaleX: 1, scaleY: 1 }
let renderedOffsetX = view.offsetX
let pianoRenderFrame: number | undefined
let movingNotes: { track: Track; notes: ReadonlySet<JiNote> } | undefined
const viewportIndexes = new WeakMap<Track, { notes: JiNote[]; count: number; index: NoteViewportIndex }>()
let globalDisplayTrack: Track | undefined

const trackRows = $('#track-rows')
const overviewScroll = $('#overview-scroll')
const overviewContent = $('#overview-content')
const overviewRuler = $('#overview-ruler')
const overviewLanes = $('#overview-lanes')
const pianoCanvas = $('#piano-canvas')
const pianoSvg = $('#piano-svg') as unknown as SVGSVGElement
const pianoRuler = $('#piano-ruler')
const pianoRulerContent = $('#piano-ruler-content')
const pianoCcLane = $('#piano-cc-lane')
const pianoCcSvg = $('#piano-cc-svg') as unknown as SVGSVGElement
const pianoCcKindSelect = $('#piano-cc-kind') as HTMLSelectElement
pianoCcKindSelect.innerHTML = CONTROL_LANES.map(lane => `<option value="${lane.id}">${lane.label}</option>`).join('')

function beatsPerBar(): number { return meter(project.signature).barLength }
function totalBeats(): number { return projectTotalBeats(project) }
function realActiveTrack(): Track { return project.tracks.find(track => track.id === activeTrackId) ?? project.tracks[0] }
function editingScaleDefinition(): ScaleDefinition | undefined {
  return editingScaleId ? (project.scaleDefinitions ?? []).find(item => item.id === editingScaleId) : undefined
}
function isEditingScaleLattice(): boolean {
  return editingScaleDefinition()?.kind === 'scale'
}
function rebuildActiveScaleTrack(): Track | null {
  const definition = editingScaleDefinition()
  if (!definition || definition.kind !== 'scale') { activeScaleTrack = null; return null }
  const owner = realActiveTrack()
  const tonicHz = definition.tonicHz ?? tuningTonicFrequency(project)
  const resolved = resolveScaleNodes(definition.nodes, tonicHz)
  activeScaleTrack = {
    ...owner,
    id: '__scale_edit__',
    type: 'instrument',
    name: definition.name || '调式定义',
    notes: resolved.map(node => ({
      id: node.id,
      trackId: '__scale_edit__',
      beat: 0,
      duration: 1,
      frequency: node.frequency,
      velocity: .82,
      parentId: node.parentId,
      ratio: node.ratio ? { ...node.ratio } : undefined
    })),
    annotations: [],
    audioClips: []
  }
  return activeScaleTrack
}
function syncActiveScaleDefinition(): void {
  if (!editingScaleId || !activeScaleTrack) return
  const definition = editingScaleDefinition()
  if (!definition || definition.kind !== 'scale') return
  const tonicNote = activeScaleTrack.notes.find(note => !note.parentId)
  if (!tonicNote) return
  const defaultHz = tuningTonicFrequency(project)
  definition.tonicHz = Math.abs(tonicNote.frequency - defaultHz) > 1e-4 ? tonicNote.frequency : undefined
  const rawNodes: ScaleDegreeNode[] = activeScaleTrack.notes
    .filter(note => !note.ghost && (note.id === tonicNote.id || (note.parentId && note.ratio)))
    .map(note => note.id === tonicNote.id
      ? { id: note.id }
      : { id: note.id, parentId: note.parentId, ratio: { ...note.ratio! } })
  const previousNodes = JSON.stringify(definition.nodes)
  const cleaned = createScaleDefinition({ ...definition, nodes: rawNodes })
  definition.nodes = cleaned.nodes
  if (JSON.stringify(definition.nodes) !== previousNodes) {
    delete definition.presetId
    syncScaleEditHeader()
  }
  rebuildActiveScaleTrack()
}
function activeTrack(): Track {
  if (isEditingScaleLattice()) return activeScaleTrack ?? rebuildActiveScaleTrack() ?? realActiveTrack()
  return realActiveTrack()
}
function projectWithEffectiveFrequencies(): JiProject {
  if (!tuningHarmonizationActive(project)) return project
  return {
    ...project,
    tracks: project.tracks.map(track => {
      if ((track.type ?? 'instrument') !== 'instrument') return track
      const frequencyOf = createEffectiveNoteFrequency(track, project)
      return { ...track, notes: track.notes.map(note => ({ ...note, frequency: frequencyOf(note) })) }
    })
  }
}
function auditionNote(track: Track, note: JiNote): Promise<void> {
  const audioTrack = track.id === '__scale_edit__' ? realActiveTrack() : track
  const frequencyOf = track.id === '__scale_edit__' ? (item: JiNote) => item.frequency : createEffectiveNoteFrequency(track, project)
  return audio.audition(audioTrack, { ...note, frequency: frequencyOf(note) })
}
function pianoDisplayTrack(): Track {
  const track = activeTrack()
  if (!globalPianoMode) return track
  globalDisplayTrack ??= {
    ...track, id: '__global-piano__', type: 'instrument', name: '全局钢琴窗', color: '#ffffff', audioClips: [],
    notes: project.tracks.flatMap(owner => (owner.type ?? 'instrument') === 'instrument'
      ? owner.notes.map(note => ({ ...note, color: note.color || owner.color })) : []),
    annotations: []
  }
  globalDisplayTrack.annotations = project.tracks.flatMap(owner => owner.annotations)
  return globalDisplayTrack
}
function viewportIndex(track: Track): NoteViewportIndex {
  let cached = viewportIndexes.get(track)
  if (cached?.notes !== track.notes || cached.count !== track.notes.length) {
    cached = { notes: track.notes, count: track.notes.length, index: new NoteViewportIndex(track.notes) }
    viewportIndexes.set(track, cached)
  }
  return cached.index
}
function visibleNotes(track: Track, left: number, right: number): JiNote[] {
  return viewportIndex(track).notesInView(left, right, movingNotes?.track === track ? movingNotes.notes : undefined)
}
function pianoFrameRender(): void {
  if (pianoRenderFrame !== undefined) return
  pianoRenderFrame = requestAnimationFrame(() => { pianoRenderFrame = undefined; renderPiano() })
}
function findNote(id: string | null): { note: JiNote; track: Track } | null {
  if (!id) return null
  if (editingScaleId && activeScaleTrack) {
    const note = activeScaleTrack.notes.find(item => item.id === id)
    if (note) return { note, track: activeScaleTrack }
  }
  for (const track of project.tracks) { const note = track.notes.find(item => item.id === id); if (note) return { note, track } }
  return null
}
function findAnnotation(id: string | null): { annotation: JiAnnotation; track: Track } | null {
  if (!id) return null
  for (const track of project.tracks) { const annotation = track.annotations.find(item => item.id === id); if (annotation) return { annotation, track } }
  return null
}
function hzToY(hz: number): number { return (Math.log2(20000) - Math.log2(hz)) * 100 }
function yToHz(y: number): number { return 20000 / 2 ** (y / 100) }
function noteName(note: JiNote, track: Track, frequency?: number, pitches?: ReturnType<typeof tuningPitches>, notes = viewportIndex(track).relationships.byId): string {
  return tuningNoteName(note, notes, project, frequency ?? createEffectiveNoteFrequency(track, project, notes)(note), pitches)
}
function renderEdoPosition(selector: string, note: JiNote, frequency: number): void {
  const element = $(selector)
  element.classList.toggle('hidden', !edoHarmonizationActive(project))
  if (!edoHarmonizationActive(project)) { element.textContent = ''; return }
  const position = edoGridPosition(frequency, project)
  const lowerTonic = tuningFrequencyName(position.lowerTonicFrequency, project)
  element.innerHTML = `<strong>${position.edo}-EDO</strong><span>距下方主音 ${lowerTonic}：第 ${position.step} 步</span><small>原始 ${note.frequency.toFixed(3)} Hz</small>`
}
function ratioText(note: JiNote): string { return note.ratio ? `${note.ratio.direction === 'down' ? '↓' : ''}${note.ratio.numerator}/${note.ratio.denominator}` : '' }
function snap(value: number): number { return project.snap ? Math.round(value / project.snap) * project.snap : value }
function snapFrequency(value: number, beat = 0): number {
  return snapFrequencyAtBeat(value, beat, project)
}
function selectOnly(id: string | null): void {
  selectedNoteId = id
  selectedNoteIds = id ? new Set([id]) : new Set()
  selectedScaleIds = new Set()
  if (id) {
    const found = findNote(id)
    if (found) currentNoteVelocity = clamp(.05, found.note.velocity, 1)
  }
  aiDrawer?.refreshContext()
  toolsWindow?.refreshContext()
}
function selectScaleOnly(id: string | null): void {
  selectedNoteId = null
  selectedNoteIds = new Set()
  selectedScaleIds = id ? new Set([id]) : new Set()
  aiDrawer?.refreshContext()
}
function cloneScaleDefinition(definition: ScaleDefinition): ScaleDefinition {
  return {
    ...definition,
    nodes: definition.nodes.map(node => ({ ...node, ratio: node.ratio ? { ...node.ratio } : undefined }))
  }
}
function effectiveTool(): 'pen' | 'define' | 'select' | 'text' {
  if (editingScaleId) return 'pen'
  if (globalPianoMode) return 'text'
  if (activeTrack().type === 'drum' && (activeTool === 'text' || activeTool === 'define')) return controlHeld ? 'select' : 'pen'
  return controlHeld ? 'select' : activeTool
}
function updateToolUi(clearSelectionOnExit = false): void {
  const tool = effectiveTool()
  $('#piano-view').classList.toggle('ctrl-held', controlHeld)
  if (clearSelectionOnExit && pianoCanvas.dataset.tool === 'select' && tool !== 'select') {
    selectOnly(null); selectionBox = null; renderPiano()
  }
  $('#tool-pen').classList.toggle('active', tool === 'pen')
  $('#tool-define').classList.toggle('active', tool === 'define')
  $('#tool-select').classList.toggle('active', tool === 'select')
  $('#tool-text').classList.toggle('active', tool === 'text')
  pianoCanvas.dataset.tool = tool
}
function setControlHeld(held: boolean): void {
  if (controlHeld === held) return
  controlHeld = held
  updateToolUi()
}
function setShowNoteNames(show: boolean): void {
  showNoteNames = show
  $('#piano-view').classList.toggle('show-note-names', showNoteNames)
  const button = $('#piano-note-names')
  button.classList.toggle('active', showNoteNames)
  button.setAttribute('aria-pressed', String(showNoteNames))
  button.title = showNoteNames ? '音名显示：开启（点击关闭）' : '音名显示：关闭（点击开启，按住 Ctrl 临时显示）'
  $<HTMLInputElement>('#settings-note-names').checked = showNoteNames
}
function serialize(): string { return serializeProject(project) }

function download(bytes: Uint8Array, fileName: string, type: string): void {
  const copy = new Uint8Array(bytes.byteLength); copy.set(bytes)
  downloadBlob(new Blob([copy.buffer], { type }), fileName)
}
function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = fileName; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
function projectForScoreExport(): JiProject {
  const tuned = projectWithEffectiveFrequencies()
  return {
    ...tuned,
    tracks: tuned.tracks.map(track => {
      const instrument = track.instrument
      const program = audio.getPrograms(track.id)[instrument.programIndex]
      if (!program) return track
      return { ...track, instrument: { ...instrument, midiProgram: instrument.midiProgram ?? program.program, midiBank: instrument.midiBank ?? program.bank } }
    })
  }
}

async function exportMidiFile(): Promise<void> {
  try {
    const name = project.name || '未命名工程', bytes = exportMidi(projectForScoreExport())
    if (window.desktop) { const result = await window.desktop.saveMidi({ name, bytes }); if (!result) return }
    else download(bytes, `${name}.mid`, 'audio/midi')
    toast('MIDI 已导出')
  }
  catch (error) { toast(`MIDI 导出失败：${error instanceof Error ? error.message : '未知错误'}`, true) }
}

async function exportMp3File(): Promise<void> {
  const button = $('#export-mp3') as HTMLButtonElement
  if (button.disabled) return
  const label = button.textContent || '导出 MP3'
  button.disabled = true
  const controller = new AbortController(), { signal } = controller
  document.querySelector('.mp3-export-status')?.remove()
  const log = new ExportLog(project, projectPath)
  const status = document.createElement('dialog')
  status.className = 'mp3-export-status glass'
  status.setAttribute('aria-label', 'MP3 导出进度与日志')
  status.innerHTML = '<header><strong>导出 MP3</strong><span class="export-elapsed">0 秒</span></header><p role="status" aria-live="polite">准备导出…</p><progress max="1" aria-label="MP3 导出进度"></progress><small class="export-detail">正在检查工程</small><pre class="export-error" hidden></pre><small class="export-log-path"></small><footer><button type="button" data-action="cancel">取消</button><button type="button" data-action="save-log">保存日志</button><button type="button" data-action="relink" hidden>重新定位 SF2</button><button type="button" data-action="close" hidden>关闭</button></footer>'
  const message = status.querySelector('p')!, progress = status.querySelector('progress')!, cancel = status.querySelector<HTMLButtonElement>('[data-action="cancel"]')!
  const detail = status.querySelector<HTMLElement>('.export-detail')!, errors = status.querySelector<HTMLElement>('.export-error')!
  const close = status.querySelector<HTMLButtonElement>('[data-action="close"]')!, relink = status.querySelector<HTMLButtonElement>('[data-action="relink"]')!
  let phase = '准备导出', rendered = 0, encoded = 0, loggedPercent = -1, failed = false
  const started = performance.now()
  const setPhase = (value: string) => { if (!signal.aborted) { phase = value; log.record(value); update() } }
  const update = () => {
    if (signal.aborted) return
    const fraction = Math.min(.99, rendered * .45 + encoded * .5)
    progress.value = fraction
    message.textContent = `${phase} · ${Math.floor(fraction * 100)}%`
    detail.textContent = `音频渲染 ${Math.floor(rendered * 100)}% · MP3 编码 ${Math.floor(encoded * 100)}%`
    const percent = Math.floor(fraction * 10) * 10
    if (percent > loggedPercent) { loggedPercent = percent; log.record('导出进度', { percent, rendered, encoded }) }
  }
  const timer = window.setInterval(() => { status.querySelector('.export-elapsed')!.textContent = `${Math.floor((performance.now() - started) / 1000)} 秒` }, 1000)
  cancel.addEventListener('click', () => { cancel.disabled = true; message.textContent = '正在取消…'; controller.abort() })
  status.addEventListener('cancel', event => { event.preventDefault(); if (!cancel.hidden) cancel.click(); else status.remove() })
  close.addEventListener('click', () => status.remove())
  status.querySelector('[data-action="save-log"]')!.addEventListener('click', () => { void saveExportLog(log.text()) })
  relink.addEventListener('click', async () => {
    relink.disabled = true
    try {
      const missing = project.tracks.find(track => track.instrument.kind === 'sf2' && !audio.hasFont(track.id))
      if (missing) await chooseSf2(missing)
      const remaining = project.tracks.filter(track => track.instrument.kind === 'sf2' && !audio.hasFont(track.id))
      detail.textContent = remaining.length ? `仍有 ${remaining.length} 条轨道需要定位音源` : '音源已恢复，关闭此窗口后可重新导出；保存工程可保留新路径。'
      relink.hidden = !remaining.length
      log.record('重新定位音源', { remaining: remaining.map(track => track.name) })
    } finally { relink.disabled = false }
  })
  document.body.append(status)
  status.showModal()
  log.record('开始导出')
  try {
    // Let the progress window paint before project validation or SF2 parsing.
    await new Promise<void>(resolve => setTimeout(resolve, 30))
    signal.throwIfAborted()
    setPhase('恢复工程音源')
    await restoreFonts(log)
    signal.throwIfAborted()
    const snapshot = structuredClone(projectWithEffectiveFrequencies()), name = snapshot.name || '未命名工程'
    audio.stop(); setPlayState(false); button.textContent = '导出中…'
    const { encodeMp3 } = await import('./mp3-export')
    const chunks = audio.renderChunks(snapshot, { signal, onStatus: setPhase, onProgress: fraction => { rendered = fraction; update() } })
    const blob = await encodeMp3(chunks, { signal, onProgress: fraction => {
      encoded = fraction; phase = fraction < 1 ? '正在编码 MP3' : '正在完成 MP3 编码'; update()
    } })
    signal.throwIfAborted()
    cancel.disabled = true; setPhase('选择位置并保存 MP3')
    if (window.desktop) { const bytes = new Uint8Array(await blob.arrayBuffer()); const result = await window.desktop.saveAudio({ name, bytes }); if (!result) { log.record('用户取消保存'); return }; log.record('MP3 已保存', { path: result.path, bytes: blob.size }) }
    else downloadBlob(blob, `${name}.mp3`)
    log.record('导出成功', { bytes: blob.size })
    toast('MP3 已导出')
  } catch (error) {
    log.error(signal.aborted ? '用户取消导出' : `导出失败：${phase}`, error)
    if (signal.aborted) toast('已取消 MP3 导出')
    else {
      failed = true
      message.textContent = 'MP3 导出失败'
      errors.hidden = false; errors.textContent = `${error instanceof Error ? error.message : String(error)}\n\n失败阶段：${phase}`
      detail.textContent = '详情已保留。可保存日志，修复后重新导出。'
      cancel.hidden = true; close.hidden = false
      relink.hidden = !project.tracks.some(track => track.instrument.kind === 'sf2' && !audio.hasFont(track.id))
      toast(`MP3 导出失败：${error instanceof Error ? error.message : '未知错误'}`, true)
    }
  } finally {
    clearInterval(timer); button.disabled = false; button.textContent = label
    await log.flush()
    if (failed) status.querySelector('.export-log-path')!.textContent = log.path ? `自动日志：${log.path}` : '日志已保留在本机；也可点击“保存日志”导出。'
    else status.remove()
  }
}

async function saveExportLog(text = lastExportLog()): Promise<void> {
  if (!text) { toast('暂无 MP3 导出日志'); return }
  try {
    const name = `${project.name || '未命名工程'}-MP3-export`
    if (window.desktop?.saveDiagnosticLog) { if (!await window.desktop.saveDiagnosticLog({ name, text })) return }
    else downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${name}.log`)
    toast('导出日志已保存')
  } catch (error) { toast(`日志保存失败：${error instanceof Error ? error.message : String(error)}`, true) }
}

function checkpoint(): void { freshDefaultProjects.delete(project); store.checkpoint() }
function commit(message?: string): void {
  if (editingScaleId) { syncActiveScaleDefinition(); renderPiano() }
  store.commit()
  audio.invalidateSchedule()
  showEditedState(message)
}
function showEditedState(message?: string): void {
  document.title = `● ${project.name} — 纯律和音图 DAW`
  if (message) toast(message)
}
function restoreHistory(direction: 'undo' | 'redo'): void {
  cancelPointerGesture?.()
  const undoing = direction === 'undo'
  if (!store[direction]()) return toast(undoing ? '没有可撤销的操作' : '没有可重做的操作')
  const previous = project
  project = store.project
  const previousTracks = new Map(previous.tracks.map(track => [track.id, track.instrument]))
  for (const track of project.tracks) {
    const source = track.instrument, old = previousTracks.get(track.id)
    if (source.kind === 'sf2' && (old?.kind !== 'sf2' || source.path !== old.path || source.bundledId !== old.bundledId || source.name !== old.name)) source.missing = true
  }
  selectOnly(null)
  if (!project.tracks.some(track => track.id === activeTrackId)) activeTrackId = project.tracks[0].id
  if (editingScaleId) {
    if (editingScaleDefinition()) { rebuildActiveScaleTrack(); syncScaleEditHeader() }
    else { editingScaleId = null; activeScaleTrack = null; savedPianoView = null }
  }
  audio.stop(); importingAudioTracks.clear(); audio.retainAudioClips(project.tracks); renderAll(); void restoreAudioClips(); void restoreFonts(); showEditedState(undoing ? '已撤销' : '已重做')
}
function undo(): void { restoreHistory('undo') }
function redo(): void { restoreHistory('redo') }

function renderAll(): void {
  globalDisplayTrack = undefined
  renderOverview(); renderPiano(); renderSettings(); renderGlobalSettings(); renderMixer(); toolsWindow?.refreshContext(); aiDrawer?.refreshContext(); audio.syncTracks(project.tracks, project.bpm, masterSettings(project))
  $('#project-name').value = project.name; $('#bpm-input').value = String(project.bpm); $('#signature-select').value = project.signature
  document.querySelectorAll('.toggle').forEach(button => button.classList.toggle('active', project.loop))
  updatePosition(currentBeat)
}

let mixerSelectedTrackId = ''
const studioMixer = new StudioMixerController({
  getProject: () => project,
  getSelectedTrackId: () => mixerSelectedTrackId || activeTrackId,
  setSelectedTrackId: id => { mixerSelectedTrackId = id },
  drumVoices,
  audio,
  checkpoint,
  commit,
  onTracksChanged: () => { renderOverview(); renderPiano() }
})
function renderMixer(): void { studioMixer.render() }
function openMixer(trackId = activeTrackId): void {
  closePopups(false)
  if (!$('#piano-view').classList.contains('hidden')) closePiano()
  mixerSelectedTrackId = trackId
  activeTrackId = trackId
  studioMixer.open()
  renderOverview()
}
function toggleMixer(): void {
  closePopups(false)
  if (!$('#piano-view').classList.contains('hidden')) { openMixer(activeTrackId); return }
  if (studioMixer.isOpen()) studioMixer.close()
  else openMixer(activeTrackId)
}
$('#open-mixer').addEventListener('click', toggleMixer)
$('#piano-mixer').addEventListener('click', () => openMixer(activeTrackId))

function tonnetzTargetTrack(): Track | undefined {
  const current = activeTrack()
  if (current && (current.type ?? 'instrument') === 'instrument') return current
  return project.tracks.find(track => (track.type ?? 'instrument') === 'instrument')
}

function getSoundingFrequenciesForTools(): number[] {
  const out: number[] = []
  if (audio.playing) {
    const anySolo = project.tracks.some(track => track.solo)
    for (const track of project.tracks) {
      if ((track.type ?? 'instrument') !== 'instrument') continue
      if (anySolo ? !track.solo : track.muted) continue
      const freqOf = createEffectiveNoteFrequency(track, project)
      for (const note of track.notes) {
        if (note.muted) continue
        if (note.beat <= currentBeat && note.beat + note.duration > currentBeat) {
          out.push(freqOf(note))
        }
      }
    }
    return out
  }
  const track = activeTrack()
  if (track && (track.type ?? 'instrument') === 'instrument' && selectedNoteIds.size) {
    const freqOf = track.id === '__scale_edit__' ? (item: JiNote) => item.frequency : createEffectiveNoteFrequency(track, project)
    for (const note of track.notes) {
      if (selectedNoteIds.has(note.id)) out.push(freqOf(note))
    }
  }
  return out
}

function getSelectedAnchorForTools(): SelectedNoteAnchor | null {
  if (globalPianoMode || editingScaleId || selectedNoteIds.size !== 1) return null
  const track = activeTrack()
  if (!track || (track.type ?? 'instrument') !== 'instrument') return null
  const noteId = [...selectedNoteIds][0]
  const note = track.notes.find(item => item.id === noteId)
  if (!note) return null
  const freqOf = createEffectiveNoteFrequency(track, project)
  const frequency = freqOf(note)
  if (!(frequency > 0) || !Number.isFinite(frequency)) return null
  const notesMap = new Map(track.notes.map(item => [item.id, item]))
  const pitches = tuningPitches(project)
  const spelled = spelledNotePitch(note, notesMap, project, frequency, pitches)
  const label = tuningNoteName(note, notesMap, project, frequency, pitches)
  return {
    noteId: note.id,
    trackId: track.id,
    beat: note.beat,
    duration: note.duration,
    frequency,
    step: spelled?.step ?? 'C',
    accidental: spelled?.accidental ?? 0,
    octave: spelled?.octave ?? Math.round(Math.log2(frequency / 440) * 12 + 69) / 12 - 1 | 0,
    label
  }
}

const toolsWindow = new ToolsWindowController({
  getProject: () => project,
  getAudio: () => audio,
  getActiveTrackId: () => activeTrackId,
  getSoundingFrequencies: getSoundingFrequenciesForTools,
  getSelectedAnchor: getSelectedAnchorForTools,
  auditionFrequencies: frequencies => {
    const track = tonnetzTargetTrack()
    if (!track) return
    for (const hz of frequencies) {
      if (!Number.isFinite(hz) || hz < 8 || hz > 24000) continue
      const probe: JiNote = { id: 'tonnetz-probe', trackId: track.id, beat: 0, duration: 1.4, frequency: hz, velocity: .76 }
      void audio.audition(track, probe)
    }
  },
  writeNoteFromTonnetz: (node, anchor) => {
    if (globalPianoMode || editingScaleId) return toast('请切换到普通乐器轨再写入音符', true)
    const track = (anchor && project.tracks.find(t => t.id === anchor.trackId && (t.type ?? 'instrument') === 'instrument')) ?? tonnetzTargetTrack()
    if (!track) return toast('当前工程没有可写入的乐器轨', true)
    if (!node.audible) return toast(`${node.displayName} 超出 8–24000 Hz 有效范围`, true)
    const anchorNote = anchor ? track.notes.find(n => n.id === anchor.noteId) : undefined
    checkpoint()
    if (anchorNote && (node.i !== 0 || node.j !== 0)) {
      const note: JiNote = {
        id: uid('note'), trackId: track.id, beat: anchorNote.beat, duration: anchorNote.duration,
        frequency: node.frequency, velocity: anchorNote.velocity,
        ...(node.ratioFromAnchor ? { parentId: anchorNote.id, ratio: node.ratioFromAnchor } : {})
      }
      track.notes.push(note)
      selectedNoteIds = new Set([anchorNote.id, note.id])
      selectedNoteId = note.id
      renderAll()
      commit(`音网已挂入 ${node.displayName} (${node.ratioText})`)
      return
    }
    const beat = clamp(0, snap(currentBeat), totalBeats() - MIN_NOTE_DURATION)
    const duration = Math.min(currentNoteDuration, totalBeats() - beat)
    const note: JiNote = { id: uid('note'), trackId: track.id, beat, duration, frequency: node.frequency, velocity: currentNoteVelocity }
    track.notes.push(note)
    selectOnly(note.id)
    currentBeat = clamp(0, beat + duration, totalBeats())
    updatePosition(currentBeat)
    renderAll()
    commit(`音网已写入 ${node.displayName}`)
  },
  writeChordFromTonnetz: (chord, genX, genY, anchor) => {
    if (globalPianoMode || editingScaleId) return toast('请切换到普通乐器轨再写入和弦', true)
    const track = (anchor && project.tracks.find(t => t.id === anchor.trackId && (t.type ?? 'instrument') === 'instrument')) ?? tonnetzTargetTrack()
    if (!track) return toast('当前工程没有可写入的乐器轨', true)
    if (!chord.audible) return toast(`${chord.displayName} 含超出 8–24000 Hz 范围的音`, true)
    const anchorNote = anchor ? track.notes.find(n => n.id === anchor.noteId) : undefined
    const containsOrigin = Boolean(anchorNote && chord.vertices.some(v => v.key === '0,0'))
    const voicing = buildChordVoicing(chord, genX, genY, containsOrigin ? '0,0' : undefined)
    if (!voicing) return toast('和弦音程超出精确分数范围，无法写入', true)

    checkpoint()
    if (anchorNote) {
      const beat = anchorNote.beat
      const duration = anchorNote.duration
      const vel = anchorNote.velocity
      if (containsOrigin && voicing.rootNode.key === '0,0') {
        const added: JiNote[] = voicing.links.map(({ node, ratio }) => ({
          id: uid('note'), trackId: track.id, beat, duration,
          frequency: node.frequency, velocity: vel, parentId: anchorNote.id, ratio
        }))
        track.notes.push(...added)
        selectedNoteIds = new Set([anchorNote.id, ...added.map(n => n.id)])
        selectedNoteId = anchorNote.id
        renderAll()
        commit(`音网已从参考音挂入和弦 ${chord.displayName}`)
        return
      }
      const root: JiNote = {
        id: uid('note'), trackId: track.id, beat, duration,
        frequency: voicing.rootNode.frequency, velocity: vel,
        ...(voicing.rootNode.ratioFromAnchor ? { parentId: anchorNote.id, ratio: voicing.rootNode.ratioFromAnchor } : {})
      }
      const children: JiNote[] = voicing.links.map(({ node, ratio }) => ({
        id: uid('note'), trackId: track.id, beat, duration,
        frequency: node.frequency, velocity: vel, parentId: root.id, ratio
      }))
      track.notes.push(root, ...children)
      selectedNoteIds = new Set([root.id, ...children.map(n => n.id)])
      selectedNoteId = root.id
      renderAll()
      commit(`音网已写入和弦 ${chord.displayName}`)
      return
    }

    const beat = clamp(0, snap(currentBeat), totalBeats() - MIN_NOTE_DURATION)
    const duration = Math.min(currentNoteDuration, totalBeats() - beat)
    const root: JiNote = { id: uid('note'), trackId: track.id, beat, duration, frequency: voicing.rootNode.frequency, velocity: currentNoteVelocity }
    const children: JiNote[] = voicing.links.map(({ node, ratio }) => ({
      id: uid('note'), trackId: track.id, beat, duration,
      frequency: node.frequency, velocity: currentNoteVelocity, parentId: root.id, ratio
    }))
    track.notes.push(root, ...children)
    selectedNoteIds = new Set([root.id, ...children.map(n => n.id)])
    selectedNoteId = root.id
    currentBeat = clamp(0, beat + duration, totalBeats())
    updatePosition(currentBeat)
    renderAll()
    commit(`音网已写入和弦 ${chord.displayName}`)
  },
  onToast: (message, isError) => toast(message, isError)
})
document.querySelectorAll<HTMLElement>('[data-tools-toggle]').forEach(btn => {
  btn.addEventListener('click', () => toolsWindow.toggle())
})

const aiDrawer = new AiDrawerController({
  getProject: () => project,
  getActiveTrackId: () => activeTrackId,
  getSelectedNoteIds: () => [...selectedNoteIds],
  setSelectedNoteIds: ids => {
    selectedNoteIds = new Set(ids)
    selectedNoteId = ids[0] ?? null
  },
  checkpoint,
  commit,
  refreshAll: () => {
    for (const track of project.tracks) viewportIndexes.delete(track)
    globalDisplayTrack = undefined
    renderAll()
  },
  toast
})
$('#drum-note-voice').innerHTML = DRUM_VOICES.map(voice => `<option value="${voice.id}">${voice.name}</option>`).join('')
$('#drum-note-voice').addEventListener('change', () => {
  const found = findNote(selectedNoteId); if (!found || found.track.type !== 'drum') return
  const voice = drumVoices(found.track).find(item => item.id === $('#drum-note-voice').value); if (!voice) return
  checkpoint(); found.note.drumId = voice.id; drumVoiceCache.delete(found.track)
  $('#root-note-name').textContent = voice.name; renderPiano(); commit(); void auditionNote(found.track, found.note)
})
pianoCanvas.addEventListener('pointerdown', event => { if ((event.target as HTMLElement).matches('[data-drum-volume]')) checkpoint() })
pianoCanvas.addEventListener('keydown', event => { if ((event.target as HTMLElement).matches('[data-drum-volume]')) checkpoint() })
pianoCanvas.addEventListener('input', event => {
  const input = event.target as HTMLInputElement, id = input.dataset.drumVolume
  if (!id) return
  const track = activeTrack(); track.drumVolumes = { ...track.drumVolumes, [id]: Number(input.value) }
  input.title = `${drumVoice(id).name} ${levelText(Number(input.value))}`
  audio.syncTracks(project.tracks, project.bpm, masterSettings(project)); commit()
})

function instrumentOptions(track: Track): string {
  const value = track.instrument.kind === 'builtin' ? track.instrument.builtinId : track.instrument.kind === 'sf2' ? `sf2-program:${track.instrument.programIndex}` : `synth:${synthPreset(track.instrument.synthId).id}`
  const options: string[] = []
  if (track.type === 'drum') DRUM_KITS.forEach(kit => options.push(`<option value="${kit.id}" ${track.instrument.kind === 'synth' && track.instrument.synthId === kit.id ? 'selected' : ''}>${escapeHtml(kit.name)}</option>`))
  else {
    options.push(...BUILTIN_INSTRUMENTS.map(item => `<option value="${item.id}" ${value === item.id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`))
    const synthGroups: ReadonlyArray<[string, 'xen-solo' | 'xen-pluck' | 'xen-wind' | 'xen-pad' | 'classic' | 'utility']> = [
      ['Xenharmonic 独奏', 'xen-solo'],
      ['Xenharmonic Pluck', 'xen-pluck'],
      ['Xenharmonic 管乐', 'xen-wind'],
      ['Xenharmonic Pad', 'xen-pad'],
      ['经典合成器', 'classic'],
      ['参考 / 采样器', 'utility']
    ]
    for (const [label, category] of synthGroups) {
      options.push(`<optgroup label="${label}">`)
      SYNTH_INSTRUMENTS.filter(item => item.category === category).forEach(item =>
        options.push(`<option value="synth:${item.id}" title="${escapeHtml(item.description)}" ${value === `synth:${item.id}` ? 'selected' : ''}>${escapeHtml(item.name)}</option>`)
      )
      options.push('</optgroup>')
    }
  }
  for (const [id, font] of Object.entries(BUNDLED_SOUNDFONTS)) options.push(`<option value="bundled:${id}">预制 · ${font.fileName}</option>`)
  if (track.instrument.kind === 'sf2') {
    const programs = audio.getPrograms(track.id)
    if (programs.length) programs.forEach((program, index) => options.push(`<option value="sf2-program:${index}" ${index === track.instrument.programIndex ? 'selected' : ''}>${program.bank === 128 ? '鼓组' : 'SF2'} · ${escapeHtml(program.name || `音色 ${index + 1}`)} [${program.bank}:${program.program}]</option>`))
    else options.push(`<option value="sf2-program:${track.instrument.programIndex}" selected>${track.instrument.missing ? '⚠ ' : ''}SF2 · ${escapeHtml(track.instrument.programName || track.instrument.name)}</option>`)
  }
  options.push('<option value="sf2-import">导入 SF2…</option>')
  return options.join('')
}

let overviewBeatWidth = 44

function renderOverviewRuler(): void {
  const { scrollLeft, clientWidth } = overviewScroll
  const leftBeat = (scrollLeft - clientWidth) / overviewBeatWidth
  const rightBeat = (scrollLeft + 2 * clientWidth) / overviewBeatWidth
  const bars = projectBarLines(project)
  const labels: string[] = []
  let prevSig = project.signature
  for (const bar of bars) {
    const changed = bar.bar > 1 && bar.signature !== prevSig
    prevSig = bar.signature
    if (bar.endBeat < leftBeat || bar.startBeat > rightBeat) continue
    const sigTag = changed ? ` (${escapeHtml(bar.signature)})` : ''
    labels.push('<span class="bar-label" style="left:' + bar.startBeat * overviewBeatWidth + 'px">' + String(bar.bar).padStart(2, '0') + sigTag + '</span>')
  }
  overviewRuler.innerHTML = labels.join('')
}

function renderOverview(): void {
  const beatWidth = overviewBeatWidth
  const width = Math.max(overviewScroll.clientWidth, totalBeats() * beatWidth)
  overviewContent.style.width = `${width}px`; overviewContent.style.setProperty('--beat-px', `${beatWidth}px`)
  $('#track-count').textContent = String(project.tracks.length)
  renderOverviewRuler()
  trackRows.innerHTML = project.tracks.map((track, index) => {
    const isAudio = track.type === 'audio'
    const isDrum = track.type === 'drum'
    const sourceControl = isAudio
      ? `<span class="audio-track-source" title="${escapeHtml(track.audioClips[0]?.path || track.audioClips[0]?.name || '音频轨')}">${track.audioClips.some(clip => clip.missing) ? '⚠ ' : ''}${escapeHtml(track.audioClips[0]?.name || '音频轨')}</span>`
      : `<select class="track-instrument" data-action="instrument" title="选择或导入轨道音源">${instrumentOptions(track)}</select>`
    return `<div class="track-row ${track.id === activeTrackId ? 'active' : ''}" data-track-id="${escapeHtml(track.id)}" style="--track-color:${escapeHtml(track.color)};--track-height:${track.height}px">
    <label class="track-color" data-action="color" title="点击自定义轨道颜色"><input type="color" data-action="color" value="${escapeHtml(track.color)}" aria-label="轨道颜色"></label><div class="track-row-body">
      <div class="track-row-main"><span class="track-index">${String(index + 1).padStart(2, '0')}</span>${isAudio ? '<span class="track-kind">AUDIO</span>' : isDrum ? '<span class="track-kind">DRUM</span>' : ''}<input class="track-name-input" data-action="name" value="${escapeHtml(track.name)}">${isAudio ? '' : '<button class="track-export" data-action="export" title="导出轨道码">↗</button>'}<button class="track-export" data-action="mixer" title="混音台">≋</button><button class="remove-track" data-action="remove" title="删除轨道">×</button></div>
      <div class="track-row-controls"><button class="mute-small ${track.muted ? 'active' : ''}" data-action="mute">M</button><button class="solo-small ${track.solo ? 'active' : ''}" data-action="solo">S</button><input class="track-volume" data-action="volume" title="轨道输出增益" aria-label="轨道音量" type="range" min="0" max="1.25" step=".01" value="${track.volume}">${sourceControl}</div>
    </div><span class="track-resize" data-action="resize" title="拖动调整轨道高度"></span></div>`
  }).join('')
  overviewLanes.innerHTML = project.tracks.map(track => {
    if (track.type === 'audio') {
      const clips = track.audioClips.map(clip => {
        const durationBeats = Math.max(.05, Math.max(0, clip.sourceDuration - (clip.offsetSeconds || 0)) * project.bpm / 60)
        return `<div class="overview-audio-clip ${clip.missing ? 'missing' : ''}" data-audio-clip-id="${escapeHtml(clip.id)}" style="left:${clip.beat * beatWidth}px;width:${Math.max(10, durationBeats * beatWidth)}px;--note-color:${escapeHtml(track.color)}" title="${escapeHtml(clip.name)}"><span>${escapeHtml(clip.name)}</span></div>`
      }).join('')
      return `<div class="overview-lane audio-lane" data-track-id="${escapeHtml(track.id)}" style="width:${width}px;--track-height:${track.height}px">${clips}</div>`
    }
    const isDrum = track.type === 'drum'
    const drumRows = isDrum ? drumVoices(track) : []
    const frequencyOf = createEffectiveNoteFrequency(track, project)
    let low = Infinity, high = -Infinity
    for (const note of track.notes) {
      const pitch = Math.log2(frequencyOf(note))
      low = Math.min(low, pitch); high = Math.max(high, pitch)
    }
    const drumRowsById = new Map(drumRows.map((voice, index) => [voice.id, index]))
    const notes = track.notes.map(note => {
      const drum = isDrum ? drumVoiceForNote(track, note) : undefined
      const drumIndex = drum ? drumRowsById.get(drum.id) ?? 0 : 0
      const frequency = frequencyOf(note)
      const relative = isDrum ? 1 - Math.max(0, drumIndex) / Math.max(1, drumRows.length - 1) : Number.isFinite(low) && high > low ? (Math.log2(frequency) - low) / (high - low) : .5
      const top = track.height - 18 - relative * Math.max(20, track.height - 36)
      return `<div class="overview-note ${isDrum ? 'drum-hit' : ''} ${note.ghost ? 'ghost' : ''} ${selectedNoteIds.has(note.id) ? 'selected' : ''}" data-note-id="${escapeHtml(note.id)}" style="left:${note.beat * beatWidth}px;top:${top}px;width:${Math.max(8, note.duration * beatWidth)}px;--note-color:${escapeHtml(drum?.color || note.color || track.color)}"></div>`
    }).join('')
    return `<div class="overview-lane" data-track-id="${escapeHtml(track.id)}" style="width:${width}px;--track-height:${track.height}px">${notes}</div>`
  }).join('')
}

function screenX(beat: number): number { return view.offsetX + beat * 48 * view.scaleX }
function screenY(hz: number): number { return view.offsetY + hzToY(hz) * view.scaleY }
function worldBeat(clientX: number): number { const rect = pianoCanvas.getBoundingClientRect(); return (clientX - rect.left - view.offsetX) / (48 * view.scaleX) }
function worldPitchY(clientY: number): number { const rect = pianoCanvas.getBoundingClientRect(); return (clientY - rect.top - view.offsetY) / view.scaleY }
function renderPianoRuler(): void {
  const parts: string[] = [], margin = innerWidth
  const left = (-margin - view.offsetX) / (48 * view.scaleX), right = (innerWidth + margin - view.offsetX) / (48 * view.scaleX)
  const limit = Math.min(totalBeats(), Math.max(0, right))
  const bars = projectBarLines(project, limit + 8)
  for (const bar of bars) {
    if (bar.endBeat < left) continue
    if (bar.startBeat > limit + 1e-6) break
    const barX = screenX(bar.startBeat)
    if (barX >= -margin && barX <= innerWidth + margin) {
      parts.push(`<span class="ruler-bar" style="left:${barX}px"><b>${bar.bar}</b></span>`)
    }
    const pulseStride = Math.max(1, Math.ceil(4 / (bar.beatLength * 48 * view.scaleX)))
    for (let index = 0; ; index += pulseStride) {
      const beat = bar.startBeat + index * bar.beatLength
      if (beat >= bar.endBeat - 1e-6 || beat > limit + 1e-6) break
      const x = screenX(beat)
      if (x >= -margin && x <= innerWidth + margin) parts.push(`<span class="ruler-beat" style="left:${x}px"></span>`)
    }
  }
  pianoRulerContent.innerHTML = parts.join('')
  pianoRulerContent.style.transform = ''
  $('#piano-ruler-playhead').style.left = `${screenX(currentBeat)}px`
  renderControlLane()
}

function setControlLaneOpen(open: boolean): void {
  controlLaneOpen = open
  const visible = controlLaneOpen && !editingScaleId && !globalPianoMode
  pianoCcLane.classList.toggle('hidden', !visible)
  pianoCcLane.style.setProperty('--cc-lane-height', `${controlLaneHeight}px`)
  const btn = $('#piano-cc-toggle')
  btn.classList.toggle('active', controlLaneOpen)
  btn.setAttribute('aria-pressed', String(controlLaneOpen))
  if (visible) renderControlLane()
}

function ccYForValue(value: number, laneHeight: number, min: number, max: number): number {
  const topPad = 14, bottomPad = 6
  const ratio = clamp(0, (value - min) / Math.max(1e-6, max - min), 1)
  return topPad + (1 - ratio) * Math.max(16, laneHeight - topPad - bottomPad)
}

function ccValueAtClientY(clientY: number, min: number, max: number): number {
  const rect = pianoCcSvg.getBoundingClientRect()
  const topPad = 14, bottomPad = 6
  const usable = Math.max(16, rect.height - topPad - bottomPad)
  const ratio = clamp(0, 1 - (clientY - rect.top - topPad) / usable, 1)
  return min + ratio * (max - min)
}

function renderControlLane(): void {
  const visible = controlLaneOpen && !editingScaleId && !globalPianoMode
  pianoCcLane.classList.toggle('hidden', !visible)
  if (!visible) return
  pianoCcLane.style.setProperty('--cc-lane-height', `${controlLaneHeight}px`)
  const rect = pianoCcSvg.getBoundingClientRect()
  const width = rect.width || innerWidth
  const height = rect.height || Math.max(48, controlLaneHeight - 26)
  const lane = controlLaneSpec(activeControlLane)
  const track = activeTrack()
  const renderMargin = 200
  const leftBeat = (-renderMargin - view.offsetX) / (48 * view.scaleX)
  const rightBeat = (width + renderMargin - view.offsetX) / (48 * view.scaleX)
  const parts: string[] = []
  for (const pct of [0.25, 0.5, 0.75, 1]) {
    const y = ccYForValue(pct, height, 0, 1)
    parts.push(`<line class="cc-grid-h" x1="0" y1="${y}" x2="${width}" y2="${y}"/>`)
  }
  const limit = Math.min(totalBeats(), Math.max(0, rightBeat))
  for (const bar of projectBarLines(project, limit + 8)) {
    if (bar.startBeat < leftBeat - 1e-6) continue
    if (bar.startBeat > limit + 1e-6) break
    const x = screenX(bar.startBeat)
    if (x >= -renderMargin && x <= width + renderMargin) {
      parts.push(`<line class="cc-grid-bar" x1="${x}" y1="0" x2="${x}" y2="${height}"/>`)
    }
  }
  const bottomY = height - 4
  const notes = visibleNotes(track, leftBeat, rightBeat).filter(note => !note.ghost)
  const isDrum = track.type === 'drum'
  const voices = isDrum ? drumVoices(track) : []
  for (const note of notes) {
    const x = screenX(note.beat)
    if (x < -20 || x > width + 20) continue
    const val = lane.get(note)
    const y = ccYForValue(val, height, 0, 1)
    const selected = selectedNoteIds.has(note.id) ? 'selected' : ''
    const drumColor = isDrum ? (voices.find(v => v.id === drumVoiceForNote(track, note).id)?.color ?? track.color) : ''
    const color = escapeHtml(note.color || drumColor || track.color || '#e6e5f0')
    parts.push(`<g data-cc-note="${escapeHtml(note.id)}" style="--cc-color:${color}"><line class="cc-stem ${selected}" x1="${x}" y1="${bottomY}" x2="${x}" y2="${y}"/><rect class="cc-cap ${selected}" x="${x - 4}" y="${y - 2}" width="8" height="4" rx="1.5"/></g>`)
  }
  if (ccRampPreview) {
    parts.push(`<line class="cc-ramp-line" x1="${ccRampPreview.x1}" y1="${ccRampPreview.y1}" x2="${ccRampPreview.x2}" y2="${ccRampPreview.y2}"/>`)
  }
  pianoCcSvg.innerHTML = `<g id="piano-cc-world">${parts.join('')}</g><line id="piano-cc-playhead" class="cc-playhead" x1="${screenX(currentBeat)}" y1="0" x2="${screenX(currentBeat)}" y2="${height}"/>`
}

const drumVoiceCache = new WeakMap<Track, {
  index: NoteViewportIndex
  program: number
  programs?: ReturnType<AudioEngine['getPrograms']>
  voices: ReturnType<AudioEngine['getDrumVoices']>
}>()
function drumVoices(track: Track): ReturnType<AudioEngine['getDrumVoices']> {
  if (track.instrument.kind !== 'sf2') return DRUM_VOICES
  const index = viewportIndex(track), program = track.instrument.programIndex
  const programs = audio.hasFont(track.id) ? audio.getPrograms(track.id) : undefined
  const cached = drumVoiceCache.get(track)
  if (cached?.index === index && cached.programs === programs && cached.program === program) return cached.voices
  const voices = audio.getDrumVoices(track)
  drumVoiceCache.set(track, { index, programs, program, voices })
  return voices
}

const DRUM_ROW_HEIGHT = 48
const DRUM_PAD_WIDTH = 240
function drumRowY(id: unknown, voices = drumVoices(activeTrack())): number {
  const index = Math.max(0, voices.findIndex(voice => voice.id === id))
  return view.offsetY + (index + .5) * DRUM_ROW_HEIGHT * view.scaleY
}
function drumVoiceAt(clientY: number) {
  const rect = pianoCanvas.getBoundingClientRect()
  const index = Math.floor((clientY - rect.top - view.offsetY) / (DRUM_ROW_HEIGHT * view.scaleY))
  return drumVoices(activeTrack())[index]
}
function renderDrumPiano(track: Track): void {
  const voices = drumVoices(track)
  const rect = pianoCanvas.getBoundingClientRect(), width = rect.width || innerWidth, height = rect.height || innerHeight
  renderedOffsetX = view.offsetX
  const parts: string[] = [], gridParts: string[] = [], renderMargin = width
  const leftBeat = ((-renderMargin - view.offsetX) / view.scaleX) / 48 - 1
  const rightBeat = ((width + renderMargin - view.offsetX) / view.scaleX) / 48 + 1
  const { beatLength, barLength } = meter(project.signature)
  const gridStep = project.snap || barLength, firstGrid = Math.floor(leftBeat / gridStep) * gridStep
  for (let index = 0, beat = firstGrid; beat <= rightBeat && index < 4096; index++, beat = firstGrid + index * gridStep) {
    const x = screenX(beat), wholeBeat = Math.abs(beat / beatLength - Math.round(beat / beatLength)) < .0001
    gridParts.push(`<line class="grid-line snap-grid ${wholeBeat ? 'beat' : 'subdivision'}" x1="${x}" y1="0" x2="${x}" y2="${height}"/>`)
  }
  for (const bar of projectBarLines(project, Math.min(totalBeats(), Math.max(0, rightBeat)) + 8)) {
    if (bar.startBeat < leftBeat - 1e-6) continue
    if (bar.startBeat > Math.min(totalBeats(), rightBeat) + 1e-6) break
    const x = screenX(bar.startBeat); if (x >= -renderMargin && x <= width + renderMargin) gridParts.push(`<line class="grid-line bar" x1="${x}" y1="0" x2="${x}" y2="${height}"/>`)
  }
  voices.forEach((voice, index) => {
    const rowHeight = DRUM_ROW_HEIGHT * view.scaleY, top = view.offsetY + index * rowHeight
    if (top > height + rowHeight || top + rowHeight < -rowHeight) return
    parts.push(`<rect class="drum-row ${index % 2 ? 'alternate' : ''}" x="0" y="${top}" width="${width}" height="${rowHeight}"/><line class="drum-row-line" x1="0" y1="${top + rowHeight}" x2="${width}" y2="${top + rowHeight}"/>`)
  })
  parts.push(...gridParts)
  const pixelsPerBeat = 48 * view.scaleX
  for (const note of visibleNotes(track, (-51 - view.offsetX) / pixelsPerBeat, (width + 40 - view.offsetX) / pixelsPerBeat)) {
    const key = drumVoiceForNote(track, note), voice = voices.find(item => item.id === key.id) ?? key, x1 = screenX(note.beat), x2 = Math.max(x1 + 11, screenX(note.beat + note.duration)), y = drumRowY(voice.id, voices)
    if (x2 < -40 || x1 > width + 40 || y < -40 || y > height + 40) continue
    parts.push(`<g data-note-id="${escapeHtml(note.id)}" data-drum-id="${escapeHtml(voice.id)}" style="--note-color:${escapeHtml(note.color || voice.color)};opacity:${clamp(.28, note.velocity, 1)}"><line class="pitch-line drum-pitch-line ${note.muted ? 'muted' : ''} ${selectedNoteIds.has(note.id) ? 'selected' : ''}" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/><line class="note-hit drum-note-hit" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/></g>`)
  }
  if (selectionBox) {
    const x = Math.min(selectionBox.x1, selectionBox.x2), y = Math.min(selectionBox.y1, selectionBox.y2)
    parts.push(`<rect class="selection-marquee" x="${x}" y="${y}" width="${Math.abs(selectionBox.x2 - selectionBox.x1)}" height="${Math.abs(selectionBox.y2 - selectionBox.y1)}"/>`)
  }
  parts.push(`<rect class="drum-pad-rail" x="0" y="0" width="${DRUM_PAD_WIDTH}" height="${height}"/>`)
  voices.forEach((voice, index) => {
    const rowHeight = DRUM_ROW_HEIGHT * view.scaleY, top = view.offsetY + index * rowHeight, centre = top + rowHeight / 2
    if (top > height + rowHeight || top + rowHeight < -rowHeight) return
    parts.push(`<g class="drum-pad" data-drum-pad="${voice.id}" style="--drum-color:${voice.color}"><title>${escapeHtml(`${voice.midi} · ${voice.name}`)}</title><rect x="8" y="${top + 5}" width="${DRUM_PAD_WIDTH - 16}" height="${Math.max(22, rowHeight - 10)}" rx="4"/><text x="18" y="${centre - 5}">${escapeHtml(`${track.instrument.kind === 'sf2' ? `${voice.midi} · ` : ''}${voice.shortName.length > 25 ? voice.shortName.slice(0, 24) + '…' : voice.shortName}`)}</text></g><foreignObject x="15" y="${centre + 3}" width="${DRUM_PAD_WIDTH - 30}" height="22"><div xmlns="http://www.w3.org/1999/xhtml" class="drum-level"><input data-drum-volume="${voice.id}" type="range" min="0" max="2" step=".01" value="${drumLevel(track, voice.id)}" title="${escapeHtml(voice.name)} ${levelText(drumLevel(track, voice.id))}" aria-label="${escapeHtml(voice.name)}音量" /></div></foreignObject>`)
  })
  pianoSvg.innerHTML = `<g id="piano-world">${parts.join('')}</g><line id="piano-playhead" class="play-indicator" x1="${screenX(currentBeat)}" y1="0" x2="${screenX(currentBeat)}" y2="${height}"/>`
  renderPianoRuler()
}

function renderIntervalQualityMarker(
  x: number,
  y: number,
  radius: number,
  ringStroke: number,
  limit: number,
  quality: IntervalQualityMarker
): string {
  const glyphStroke = clamp(1.35, radius * 0.31, 2.2)
  const dotRadius = clamp(1.25, radius * 0.34, 2.6)
  let glyph = ''
  if (quality === 'major') {
    glyph = `<circle class="interval-quality-dot" cx="${x}" cy="${y}" r="${dotRadius}"/>`
  } else if (quality === 'augmented') {
    glyph = `<path class="interval-quality-glyph" stroke-width="${glyphStroke}" d="M ${x - radius} ${y} H ${x + radius} M ${x} ${y - radius} V ${y + radius}"/>`
  } else if (quality === 'diminished') {
    glyph = `<line class="interval-quality-glyph" stroke-width="${glyphStroke}" x1="${x - radius}" y1="${y}" x2="${x + radius}" y2="${y}"/>`
  }
  return `<g class="interval-quality-marker" data-quality="${quality}" data-prime-limit="${limit}"><circle class="interval-quality-ring" cx="${x}" cy="${y}" r="${radius}" stroke-width="${ringStroke}"/>${glyph}</g>`
}

function intervalQualityGeometry(verticalSpan: number, scale: number): { radius: number; ringStroke: number } | null {
  if (verticalSpan < 9.5) return null
  const baseRadius = clamp(3.8, 5.8 * scale, 8)
  const fitRadius = Math.max(3.8, (verticalSpan - 4.5) * 0.46)
  const radius = Math.min(baseRadius, fitRadius)
  const ringStroke = clamp(1.6, radius * 0.35, 2.5)
  return { radius, ringStroke }
}

function renderScaleDefinitionVisual(
  definition: ScaleDefinition,
  beatLength: number,
  projectTonicHz: number,
  width: number,
  height: number,
  renderMargin: number
): string {
  const startBeat = definitionStartBeat(definition, project)
  const barX = screenX(startBeat)
  if (definition.kind === 'meter') {
    if (barX + 300 < -renderMargin || barX - 24 > width + renderMargin) return ''
    const labelY = 92 + (definition.labelOffsetY ?? 0)
    const sigText = escapeHtml(definition.signature || '4/4')
    const selectedClass = selectedScaleIds.has(definition.id) || editingScaleId === definition.id ? 'selected' : ''
    return `<g class="scale-define-visual meter-define-visual ${selectedClass}" data-define-id="${escapeHtml(definition.id)}" data-define-kind="meter"><line class="meter-define-line" x1="${barX}" y1="0" x2="${barX}" y2="${height}"/><text class="scale-define-label meter-define-label" data-define-id="${escapeHtml(definition.id)}" data-define-kind="meter" x="${barX + 5}" y="${labelY}">Define Time signature:<tspan class="scale-define-name"> ${sigText}</tspan></text></g>`
  }
  if (definition.kind === 'tempo') {
    if (barX + 260 < -renderMargin || barX - 24 > width + renderMargin) return ''
    const labelY = 60 + (definition.labelOffsetY ?? 0)
    const bpmVal = Math.round((definition.bpm ?? project.bpm) * 100) / 100
    const bpmText = escapeHtml(String(bpmVal))
    const selectedClass = selectedScaleIds.has(definition.id) || editingScaleId === definition.id ? 'selected' : ''
    return `<g class="scale-define-visual tempo-define-visual ${selectedClass}" data-define-id="${escapeHtml(definition.id)}" data-define-kind="tempo"><line class="tempo-define-line" x1="${barX}" y1="0" x2="${barX}" y2="${height}"/><text class="scale-define-label tempo-define-label" data-define-id="${escapeHtml(definition.id)}" data-define-kind="tempo" x="${barX + 5}" y="${labelY}">Define BPM:<tspan class="scale-define-name"> ${bpmText}</tspan></text></g>`
  }
  const graphWidth = clamp(24, 0.72 * beatLength * 48 * view.scaleX, 64)
  if (barX + graphWidth + 260 < -renderMargin || barX - 24 > width + renderMargin) return ''
  const tonicHz = definition.tonicHz ?? projectTonicHz
  const resolved = resolveScaleNodes(definition.nodes, tonicHz)
  if (!resolved.length) return ''
  const byId = new Map(resolved.map(node => [node.id, node]))
  let minY = Infinity, maxY = -Infinity
  let tonicY = screenY(tonicHz)
  for (const node of resolved) {
    const y = screenY(node.frequency)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (node.isTonic) tonicY = y
  }
  const labelY = minY - 12 + (definition.labelOffsetY ?? 0)
  if (Math.max(maxY, labelY) < -140 || Math.min(minY, labelY) > height + 140) return ''
  const inner: string[] = []
  const hitTop = minY - 26
  const hitHeight = Math.max(40, maxY - hitTop + 12)
  const hitWidth = Math.max(graphWidth + 16, 148)
  inner.push(`<rect class="scale-define-hit" x="${barX - 14}" y="${hitTop}" width="${hitWidth}" height="${hitHeight}" rx="4"/>`)
  for (const node of resolved) {
    if (!node.parentId || !node.ratio) continue
    const parent = byId.get(node.parentId)
    if (!parent) continue
    const style = intervalConnectionStyle(node.ratio)
    const limit = primeLimit(node.ratio)
    const linkWidth = clamp(4, style.width * 0.68, 7)
    const { childX, parentX } = intervalConnectionAnchors(barX, graphWidth, { ...style, width: linkWidth })
    const childY = screenY(node.frequency), parentY = screenY(parent.frequency)
    if (limit === 7 || limit === 11) {
      const half = linkWidth / 2
      inner.push(`<polygon class="scale-define-link-band" points="${childX - half},${childY} ${childX + half},${childY} ${parentX + half},${parentY} ${parentX - half},${parentY}"/>`)
    } else {
      const middleX = (childX + parentX) / 2 + style.middleOffset * clamp(0.45, Math.min(view.scaleX, view.scaleY), 2.2) * 0.65
      const middleY = (childY + parentY) / 2
      const controlX = 2 * middleX - (childX + parentX) / 2
      inner.push(`<path class="scale-define-link" stroke-width="${linkWidth}" d="M ${childX} ${childY} Q ${controlX} ${middleY}, ${parentX} ${parentY}"/>`)
    }
  }
  for (const node of resolved) {
    const y = screenY(node.frequency)
    inner.push(`<line class="scale-define-note ${node.isTonic ? 'tonic' : ''}" x1="${barX}" y1="${y}" x2="${barX + graphWidth}" y2="${y}"/>`)
  }
  inner.push(`<polygon class="scale-define-tonic-mark" points="${barX - 4},${tonicY} ${barX - 12},${tonicY - 5} ${barX - 12},${tonicY + 5}"/>`)
  const labelMarkup = definition.name
    ? `Define scale:<tspan class="scale-define-name"> ${escapeHtml(definition.name)}</tspan>`
    : 'Define scale'
  inner.push(`<text class="scale-define-label" data-define-id="${escapeHtml(definition.id)}" data-define-kind="scale" data-define-bar="${definition.bar}" x="${barX + 2}" y="${labelY}">${labelMarkup}</text>`)
  const selectedClass = selectedScaleIds.has(definition.id) ? 'selected' : ''
  return `<g class="scale-define-visual ${selectedClass}" data-define-id="${escapeHtml(definition.id)}" data-define-kind="scale" data-define-bar="${definition.bar}">${inner.join('')}</g>`
}

function renderPiano(): void {
  if (pianoRenderFrame !== undefined) { cancelAnimationFrame(pianoRenderFrame); pianoRenderFrame = undefined }
  const editingDef = editingScaleDefinition()
  if (editingScaleId && !editingDef) { editingScaleId = null; activeScaleTrack = null }
  const isDefineEdit = Boolean(editingDef)
  const isScaleEdit = editingDef?.kind === 'scale'
  const track = pianoDisplayTrack(); if (!track) return
  $('#piano-view').classList.toggle('global-readonly', !isDefineEdit && globalPianoMode)
  $('#piano-view').classList.toggle('define-edit-mode', isDefineEdit)
  $('#piano-view').classList.toggle('scale-edit-mode', isScaleEdit)
  $('#piano-view').classList.toggle('drum-mode', !isDefineEdit && !globalPianoMode && track.type === 'drum')
  $('#piano-mode-label').classList.toggle('hidden', isDefineEdit || !globalPianoMode)
  $('#scale-edit-bar').classList.toggle('hidden', !isDefineEdit)
  $('#chord-graph-macro').classList.toggle('ready', !isDefineEdit && !globalPianoMode && (track.type ?? 'instrument') === 'instrument' && selectedNoteIds.size >= 2)
  $('#back-to-tracks').textContent = isDefineEdit ? '‹ 返回' : '‹ 编曲'
  $('#active-track-name').textContent = track.name; $('#active-track-dot').style.setProperty('--track-color', track.color)
  pianoSvg.setAttribute('aria-label', isScaleEdit ? '调式定义钢琴窗' : globalPianoMode ? '只读全局钢琴窗，音符不可编辑' : '纯律钢琴窗')
  if (!isDefineEdit && !globalPianoMode && track.type === 'drum') { pianoSvg.setAttribute('aria-label', '鼓轨编辑器'); renderDrumPiano(track); return }
  const rect = pianoCanvas.getBoundingClientRect(); const width = rect.width || innerWidth; const height = rect.height || innerHeight
  renderedOffsetX = view.offsetX
  const parts: string[] = []
  const renderMargin = width
  const leftBeat = ((-renderMargin - view.offsetX) / view.scaleX) / 48 - 1
  const rightBeat = ((width + renderMargin - view.offsetX) / view.scaleX) / 48 + 1
  const { beatLength, barLength } = meter(project.signature)
  const gridStep = project.snap || barLength
  const firstGrid = Math.floor(leftBeat / gridStep) * gridStep
  for (let index = 0, beat = firstGrid; beat <= rightBeat && index < 4096; index++, beat = firstGrid + index * gridStep) {
    const wholeBeat = Math.abs(beat / beatLength - Math.round(beat / beatLength)) < .0001
    const x = screenX(beat); parts.push(`<line class="grid-line snap-grid ${wholeBeat ? 'beat' : 'subdivision'}" x1="${x}" y1="0" x2="${x}" y2="${height}"/>`)
  }
  for (const bar of projectBarLines(project, Math.min(totalBeats(), Math.max(0, rightBeat)) + 8)) {
    if (bar.startBeat < leftBeat - 1e-6) continue
    if (bar.startBeat > Math.min(totalBeats(), rightBeat) + 1e-6) break
    const x = screenX(bar.startBeat); if (x >= -renderMargin && x <= width + renderMargin) parts.push(`<line class="grid-line bar" x1="${x}" y1="0" x2="${x}" y2="${height}"/>`)
  }
  const scalePitches = tuningPitches(project)
  const projectTonicHz = tuningTonicFrequency(project)
  const low = yToHz((height + 10 - view.offsetY) / view.scaleY), high = yToHz((-10 - view.offsetY) / view.scaleY)
  if (isScaleEdit && editingDef) {
    let lastPitchY = Infinity
    for (const pitch of scaleGuideLinesForDefinition(editingDef, projectTonicHz, low, high)) {
      const y = screenY(pitch.frequency)
      if (!pitch.tonic && lastPitchY - y < 2) continue
      lastPitchY = y
      const styleClass = pitch.tonic ? 'tonic-line' : pitch.style === 'solid' ? 'solid-guide' : 'dashed-guide'
      parts.push(`<line class="pitch-guide ${styleClass}" x1="${-renderMargin}" y1="${y}" x2="${width + renderMargin}" y2="${y}"/>`)
    }
  } else {
    const scaleSegments = scaleDefinitionSegments(project, leftBeat, rightBeat)
    if (scaleSegments.length) {
      if (project.tuningSystem !== 'preset' && scaleSegments[0].startBeat > leftBeat) {
        const preX1 = -renderMargin
        const preX2 = Math.min(width + renderMargin, screenX(scaleSegments[0].startBeat))
        if (preX2 > preX1) {
          let lastPitchY = Infinity
          for (const pitch of tuningGrid(project, low, high, scalePitches)) {
            const y = screenY(pitch.frequency)
            if (lastPitchY - y < 2) continue
            lastPitchY = y
            parts.push(`<line class="pitch-guide ${pitch.tonic ? 'tonic-line' : ''}" x1="${preX1}" y1="${y}" x2="${preX2}" y2="${y}"/>`)
          }
        }
      }
      for (const segment of scaleSegments) {
        const x1 = Math.max(-renderMargin, screenX(segment.startBeat))
        const x2 = Math.min(width + renderMargin, screenX(segment.endBeat))
        if (x2 <= x1) continue
        let lastPitchY = Infinity
        for (const pitch of scaleGuideLinesForDefinition(segment.definition, projectTonicHz, low, high)) {
          const y = screenY(pitch.frequency)
          if (!pitch.tonic && lastPitchY - y < 2) continue
          lastPitchY = y
          const styleClass = pitch.tonic ? 'tonic-line' : pitch.style === 'solid' ? 'solid-guide' : 'dashed-guide'
          parts.push(`<line class="pitch-guide ${styleClass}" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/>`)
        }
      }
    } else if (project.tuningSystem !== 'preset') {
      let lastPitchY = Infinity
      for (const pitch of tuningGrid(project, low, high, scalePitches)) {
        const y = screenY(pitch.frequency)
        if (lastPitchY - y < 2) continue
        lastPitchY = y
        parts.push(`<line class="pitch-guide ${pitch.tonic ? 'tonic-line' : ''}" x1="${-renderMargin}" y1="${y}" x2="${width + renderMargin}" y2="${y}"/>`)
      }
    }
    for (const definition of effectiveAllDefinitions(project)) {
      const visual = renderScaleDefinitionVisual(definition, beatLength, projectTonicHz, width, height, renderMargin)
      if (visual) parts.push(visual)
    }
  }
  const pixelsPerBeat = 48 * view.scaleX
  const curveScale = clamp(0.45, Math.min(view.scaleX, view.scaleY), 2.2)
  const noteLeft = (-renderMargin - view.offsetX) / pixelsPerBeat
  const noteRight = (width + renderMargin - view.offsetX) / pixelsPerBeat
  const pitchInView = (y: number) => y >= -50 && y <= height + 50
  if (!isScaleEdit && !globalPianoMode) for (const otherTrack of project.tracks) {
    if (otherTrack.id === track.id || (otherTrack.type ?? 'instrument') !== 'instrument') continue
    const otherIndex = viewportIndex(otherTrack), otherById = otherIndex.relationships.byId
    const otherFrequencyOf = createEffectiveNoteFrequency(otherTrack, project, otherById)
    const otherVisible = visibleNotes(otherTrack, noteLeft, noteRight).filter(note => !note.ghost && pitchInView(screenY(otherFrequencyOf(note))))
    const noteSegments: string[] = [], bandSegments: string[] = []
    const curveSegments = new Map<number, string[]>()
    for (const note of otherIndex.connectedChildren(otherVisible)) {
      if (!note.parentId || !note.ratio || note.ghost) continue
      const parent = otherById.get(note.parentId); if (!parent || parent.ghost) continue
      const style = intervalConnectionStyle(note.ratio), limit = primeLimit(note.ratio)
      const childBaseX = screenX(note.beat), childLength = note.duration * 48 * view.scaleX
      const { childX, parentX } = intervalConnectionAnchors(childBaseX, childLength, style)
      const childY = screenY(otherFrequencyOf(note)), parentY = screenY(otherFrequencyOf(parent))
      if (childBaseX + childLength < -renderMargin - 16 || childBaseX > width + renderMargin + 16 || (childY < -100 && parentY < -100) || (childY > height + 100 && parentY > height + 100)) continue
      if (limit === 7 || limit === 11) {
        const half = style.width / 2
        bandSegments.push(`M ${childX - half} ${childY} L ${childX + half} ${childY} L ${parentX + half} ${parentY} L ${parentX - half} ${parentY} Z`)
      } else {
        const middleX = (childX + parentX) / 2 + style.middleOffset * curveScale, middleY = (childY + parentY) / 2
        const controlX = 2 * middleX - (childX + parentX) / 2
        const segments = curveSegments.get(style.width) ?? []
        segments.push(`M ${childX} ${childY} Q ${controlX} ${middleY}, ${parentX} ${parentY}`); curveSegments.set(style.width, segments)
      }
    }
    for (const note of otherVisible) {
      const x1 = screenX(note.beat), x2 = screenX(note.beat + note.duration), y = screenY(otherFrequencyOf(note))
      if (x2 < -renderMargin || x1 > width + renderMargin || y < -50 || y > height + 50) continue
      noteSegments.push(`M ${x1} ${y} L ${x2} ${y}`)
    }
    if (bandSegments.length) parts.push(`<path class="other-track-interval interval-band" d="${bandSegments.join(' ')}"/>`)
    for (const [strokeWidth, segments] of curveSegments) if (segments.length) parts.push(`<path class="other-track-interval" stroke-width="${strokeWidth}" d="${segments.join(' ')}"/>`)
    if (noteSegments.length) parts.push(`<path class="other-track-note" d="${noteSegments.join(' ')}"/>`)
  }
  const index = viewportIndex(track), { byId, childrenByParent } = index.relationships
  const frequencyOf = isScaleEdit ? (note: JiNote) => note.frequency : createEffectiveNoteFrequency(track, project, byId)
  const visible = visibleNotes(track, noteLeft, noteRight).filter(note => pitchInView(screenY(frequencyOf(note))))
  const markerDefs: string[] = []
  const ghostConnections: string[] = []
  const solidConnections: string[] = []
  let markerMaskId = 0
  interface PendingConnection {
    style: ReturnType<typeof intervalConnectionStyle>
    limit: number
    childX: number
    parentX: number
    childY: number
    parentY: number
    isGhost: boolean
    quality: IntervalQualityMarker | null
    markerGeometry: { radius: number; ringStroke: number } | null
  }
  const pendingConnections: PendingConnection[] = []
  const verticalIndices: number[] = []
  const verticalLayoutItems: VerticalConnectionLayoutItem[] = []
  for (const note of index.connectedChildren(visible)) {
    if (!note.parentId || !note.ratio) continue
    const parent = byId.get(note.parentId); if (!parent) continue
    const style = intervalConnectionStyle(note.ratio), limit = primeLimit(note.ratio)
    const childBaseX = screenX(note.beat), childLength = note.duration * 48 * view.scaleX
    const { childX, parentX } = intervalConnectionAnchors(childBaseX, childLength, style)
    const childY = screenY(frequencyOf(note)), parentY = screenY(frequencyOf(parent))
    if (childBaseX + childLength < -renderMargin - 16 || childBaseX > width + renderMargin + 16 || (childY < -100 && parentY < -100) || (childY > height + 100 && parentY > height + 100)) continue
    const isGhost = Boolean(note.ghost || parent.ghost)
    const quality = intervalQualityMarker(note.ratio)
    const markerGeometry = quality ? intervalQualityGeometry(Math.abs(childY - parentY), view.scaleY) : null
    const isStraightVertical = limit !== 7 && limit !== 11 && style.middleOffset === 0 && Math.abs(childX - parentX) < 1e-3
    const pendingIndex = pendingConnections.length
    pendingConnections.push({ style, limit, childX, parentX, childY, parentY, isGhost, quality, markerGeometry })
    if (isStraightVertical && !isGhost) {
      verticalIndices.push(pendingIndex)
      verticalLayoutItems.push({
        limit,
        baseX: childX,
        noteLeft: childBaseX,
        noteRight: childBaseX + childLength,
        topY: Math.min(childY, parentY),
        bottomY: Math.max(childY, parentY),
        lineWidth: style.width,
        markerY: markerGeometry ? (childY + parentY) / 2 : undefined,
        markerOuterRadius: markerGeometry ? markerGeometry.radius + markerGeometry.ringStroke / 2 : undefined
      })
    }
  }
  if (verticalLayoutItems.length > 1) {
    const resolvedX = resolveVerticalConnectionOffsets(verticalLayoutItems)
    verticalIndices.forEach((pendingIndex, i) => {
      pendingConnections[pendingIndex].childX = resolvedX[i]
      pendingConnections[pendingIndex].parentX = resolvedX[i]
    })
  }
  for (const item of pendingConnections) {
    const { style, limit, childX, parentX, childY, parentY, isGhost, quality, markerGeometry } = item
    const middleX = (childX + parentX) / 2 + style.middleOffset * curveScale
    const middleY = (childY + parentY) / 2
    const controlX = 2 * middleX - (childX + parentX) / 2
    const ghostClass = isGhost ? 'ghost' : ''
    let maskAttr = ''
    if (quality && markerGeometry) {
      const id = `iqm-${++markerMaskId}`
      const pad = Math.max(style.width, markerGeometry.radius + markerGeometry.ringStroke) + 6
      const minX = Math.min(childX, parentX, controlX) - pad
      const maxX = Math.max(childX, parentX, controlX) + pad
      const minY = Math.min(childY, parentY) - pad
      const maxY = Math.max(childY, parentY) + pad
      markerDefs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}"><rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" fill="#fff"/><circle cx="${middleX}" cy="${middleY}" r="${markerGeometry.radius}" fill="#000"/></mask>`)
      maskAttr = ` mask="url(#${id})"`
    }
    const curveMarkup = limit === 7 || limit === 11
      ? (() => {
          const half = style.width / 2
          return `<polygon class="interval-curve interval-band ${ghostClass}" data-prime-limit="${limit}" data-child-anchor="${style.childAnchor}" data-parent-anchor="${style.parentAnchor}" data-middle-offset="${style.middleOffset}" style="--interval-color:${style.color};fill:${style.color};stroke:none"${maskAttr} points="${childX - half},${childY} ${childX + half},${childY} ${parentX + half},${parentY} ${parentX - half},${parentY}"/>`
        })()
      : `<path class="interval-curve ${ghostClass}" data-prime-limit="${limit}" data-child-anchor="${style.childAnchor}" data-parent-anchor="${style.parentAnchor}" data-middle-offset="${style.middleOffset}" style="--interval-color:${style.color}" stroke-width="${style.width}"${maskAttr} d="M ${childX} ${childY} Q ${controlX} ${middleY}, ${parentX} ${parentY}"/>`
    const connectionMarkup = quality && markerGeometry
      ? `<g class="interval-connection ${ghostClass}" data-prime-limit="${limit}" data-quality="${quality}" style="--interval-color:${style.color}">${curveMarkup}${renderIntervalQualityMarker(middleX, middleY, markerGeometry.radius, markerGeometry.ringStroke, limit, quality)}</g>`
      : curveMarkup
    ;(isGhost ? ghostConnections : solidConnections).push(connectionMarkup)
  }
  if (markerDefs.length) parts.push(`<defs>${markerDefs.join('')}</defs>`)
  if (ghostConnections.length) parts.push(...ghostConnections)
  if (solidConnections.length) parts.push(...solidConnections)
  for (const note of visible) {
    const x1 = screenX(note.beat), x2 = screenX(note.beat + note.duration), y = screenY(frequencyOf(note))
    const label = escapeHtml(noteName(note, track, frequencyOf(note), scalePitches, byId))
    const noteColor = escapeHtml(note.color || '#ffffff')
    if (!note.parentId && (isScaleEdit || childrenByParent.has(note.id))) parts.push(`<polygon class="root-marker" style="--note-color:${noteColor}" points="${x1 - 5},${y} ${x1 - 13},${y - 5} ${x1 - 13},${y + 5}"/>`)
    const labelSize = clamp(6, 9 * view.scaleY, 12), labelStroke = clamp(1.25, 2.25 * view.scaleY, 2.75)
    const ratioLabel = note.ratio && !DEFAULT_INTERVAL_RATIOS.has(`${note.ratio.numerator}/${note.ratio.denominator}`)
      ? `<tspan class="ratio-text"> · ${escapeHtml(ratioText(note))}</tspan>` : ''
    parts.push(`<g data-note-id="${escapeHtml(note.id)}" data-ghost="${Boolean(note.ghost)}" style="--note-color:${noteColor}"><line class="pitch-line ${note.muted ? 'muted' : ''} ${note.ghost ? 'ghost' : ''} ${selectedNoteIds.has(note.id) ? 'selected' : ''}" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/><line class="note-hit" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/><text class="piano-label" style="font-size:${labelSize}px;stroke-width:${labelStroke}px" x="${x1 + 5 * clamp(0.6, view.scaleY, 1.5)}" y="${y + labelSize * .34}">${label}${ratioLabel}</text></g>`)
  }
  for (const annotation of track.annotations) {
    const x = screenX(annotation.beat), y = screenY(annotation.frequency)
    if (x < -renderMargin - 260 || x > width + renderMargin || y < -130 || y > height + 20) continue
    const editing = annotation.id === editingAnnotationId
    parts.push(`<foreignObject class="annotation-object" data-annotation-id="${escapeHtml(annotation.id)}" x="${x}" y="${y}" width="260" height="96"><div xmlns="http://www.w3.org/1999/xhtml" class="piano-annotation" data-annotation-id="${escapeHtml(annotation.id)}" ${editing ? 'contenteditable="true" spellcheck="true" data-editing="true"' : ''}>${sanitizeRichText(annotation.html)}</div></foreignObject>`)
  }
  if (selectionBox) {
    const x = Math.min(selectionBox.x1, selectionBox.x2), y = Math.min(selectionBox.y1, selectionBox.y2)
    parts.push(`<rect class="selection-marquee" x="${x}" y="${y}" width="${Math.abs(selectionBox.x2 - selectionBox.x1)}" height="${Math.abs(selectionBox.y2 - selectionBox.y1)}"/>`)
  }
  pianoSvg.innerHTML = `<g id="piano-world">${parts.join('')}</g><line id="piano-playhead" class="play-indicator" x1="${screenX(currentBeat)}" y1="0" x2="${screenX(currentBeat)}" y2="${height}"/>`
  renderPianoRuler()
}

function centrePiano(track: Track): void {
  if (track.type === 'drum') {
    view.scaleX = 1; view.scaleY = 1; view.offsetX = DRUM_PAD_WIDTH + 24
    view.offsetY = Math.max(58, (innerHeight - 61 - drumVoices(track).length * DRUM_ROW_HEIGHT) / 2)
    return
  }
  const frequencyOf = createEffectiveNoteFrequency(track, project)
  const pitches = track.notes.length ? track.notes.map(note => hzToY(frequencyOf(note))).sort((a, b) => a - b) : [hzToY(440)]
  const middle = pitches[Math.floor(pitches.length / 2)]
  view.scaleX = 1; view.scaleY = 1; view.offsetX = 85 - track.notes.reduce((first, note) => Math.min(first, note.beat), 0) * 48; view.offsetY = innerHeight * .47 - middle
}
function openPiano(trackId: string, noteId?: string): void {
  const track = project.tracks.find(item => item.id === trackId)
  if (!track || track.type === 'audio') { if (track) { activeTrackId = track.id; if (studioMixer.isOpen()) { mixerSelectedTrackId = track.id; renderMixer() } } selectOnly(null); renderOverview(); return }
  studioMixer.close()
  editingScaleId = null; activeScaleTrack = null; savedPianoView = null
  globalPianoMode = false; activeTrackId = trackId; selectOnly(noteId ?? null); if (track.type === 'drum' && (activeTool === 'text' || activeTool === 'define')) activeTool = 'pen'; centrePiano(track)
  $('#track-view').classList.add('hidden'); $('#piano-view').classList.remove('hidden'); closePopups(); updateToolUi(false); renderPiano(); renderSettings()
}
function openGlobalPiano(): void {
  const instrumentTracks = project.tracks.filter(track => (track.type ?? 'instrument') === 'instrument')
  if (!instrumentTracks.length) return toast('当前工程没有可显示的有音高乐器轨', true)
  editingScaleId = null; activeScaleTrack = null; savedPianoView = null
  if ((activeTrack().type ?? 'instrument') !== 'instrument') activeTrackId = instrumentTracks[0].id
  globalPianoMode = true; globalDisplayTrack = undefined
  studioMixer.close()
  selectOnly(null); selectionBox = null; centrePiano(pianoDisplayTrack())
  $('#track-view').classList.add('hidden'); $('#piano-view').classList.remove('hidden'); closePopups(); updateToolUi(false); renderPiano()
}
function closePiano(): void {
  cancelPointerGesture?.()
  if (editingScaleId) { closeScaleEditor(); return }
  closePopups(); globalPianoMode = false
  $('#piano-view').classList.add('hidden'); $('#piano-view').classList.remove('global-readonly'); $('#track-view').classList.remove('hidden'); renderOverview()
}

function recalculateChildren(track: Track, parentId: string): void {
  recalculateRatioDescendants(indexNoteRelationships(track.notes), [parentId])
}
function addRootAt(clientX: number, clientY: number): void {
  const track = activeTrack(); checkpoint()
  const rawFrequency = clamp(8, yToHz(worldPitchY(clientY)), 24000)
  const beat = clamp(0, snap(worldBeat(clientX)), totalBeats() - MIN_NOTE_DURATION)
  const note: JiNote = { id: uid('note'), trackId: track.id, beat, duration: Math.min(currentNoteDuration, totalBeats() - beat), frequency: snapFrequency(rawFrequency, beat), velocity: currentNoteVelocity }
  track.notes.push(note); selectOnly(note.id); renderPiano(); commit(); void auditionNote(track, note)
}

let noteMenuAnchor: { menu: HTMLElement; clientX: number; clientY: number } | null = null
function positionNoteMenu(menu: HTMLElement, clientX: number, clientY: number): void {
  const margin = 8, safeTop = 55, safeBottom = 98
  const maxHeight = Math.max(180, innerHeight - safeTop - safeBottom)
  menu.style.maxHeight = `${maxHeight}px`
  const width = menu.offsetWidth || 390, height = Math.min(menu.offsetHeight || 270, maxHeight)
  menu.style.left = `${clamp(margin, clientX - width / 2, Math.max(margin, innerWidth - width - margin))}px`
  menu.style.top = `${clamp(safeTop, clientY - 25, Math.max(safeTop, innerHeight - safeBottom - height))}px`
}
function repositionOpenNoteMenu(): void {
  if (!noteMenuAnchor?.menu.classList.contains('open')) return
  positionNoteMenu(noteMenuAnchor.menu, noteMenuAnchor.clientX, noteMenuAnchor.clientY)
}
function showNoteMenu(noteId: string, clientX: number, clientY: number): void {
  const found = findNote(noteId); if (!found) return
  selectOnly(noteId); renderPiano(); closePopups(false)
  const { note } = found, isDrum = found.track.type === 'drum'
  const isDerived = !isDrum && Boolean(note.parentId && note.ratio)
  const menu = $(isDerived ? '#note-menu' : '#root-menu')
  menu.querySelectorAll<HTMLElement>('[data-chord-menu]').forEach(section => renderChordChoices(section, Number(section.dataset.limit) || 5))
  menu.classList.toggle('drum-menu', isDrum)
  $('#root-hz').contentEditable = isDrum ? 'false' : 'true'
  let drumName = ''
  if (isDrum) {
    const voices = drumVoices(found.track), drum = drumVoiceForNote(found.track, note)
    $('#drum-note-voice').innerHTML = voices.map(voice => `<option value="${voice.id}">${voice.midi} · ${escapeHtml(voice.name)}</option>`).join('')
    $('#drum-note-voice').value = drum.id
    drumName = voices.find(voice => voice.id === drum.id)?.name ?? drum.name
  }
  const frequency = found.track.id === '__scale_edit__' ? note.frequency : createEffectiveNoteFrequency(found.track, project)(note)
  if (isDerived) {
    const frequencyText = frequency.toFixed(3), hzField = $('#note-hz')
    hzField.textContent = frequencyText; hzField.dataset.displayedValue = frequencyText; hzField.dataset.noteId = note.id; $('#note-name-ratio').textContent = `${noteName(note, found.track)} · ${ratioText(note)}`
    renderEdoPosition('#note-edo-position', note, frequency)
    $('#note-volume').value = String(Math.round(note.velocity * 100)); $('#note-mute').classList.toggle('active', Boolean(note.muted)); $('#note-color').value = note.color || '#ffffff'
  } else {
    const frequencyText = frequency.toFixed(3), hzField = $('#root-hz')
    hzField.textContent = frequencyText; hzField.dataset.displayedValue = frequencyText; hzField.dataset.noteId = note.id; $('#root-note-name').textContent = isDrum ? drumName : noteName(note, found.track, frequency)
    renderEdoPosition('#root-edo-position', note, frequency)
    $('#root-volume').value = String(Math.round(note.velocity * 100)); $('#root-mute').classList.toggle('active', Boolean(note.muted)); $('#root-color').value = note.color || '#ffffff'
  }
  menu.classList.add('open'); $('#piano-overlay').style.visibility = 'visible'
  noteMenuAnchor = { menu, clientX, clientY }; positionNoteMenu(menu, clientX, clientY)
  void auditionNote(found.track, note)
}
function annotationEditorElement(): HTMLElement | null {
  return editingAnnotationId ? document.querySelector<HTMLElement>(`.piano-annotation[data-annotation-id="${CSS.escape(editingAnnotationId)}"]`) : null
}
function placeCaretAtPoint(editor: HTMLElement, clientX: number, clientY: number): void {
  const documentWithCaret = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null }
  const range = document.createRange(), position = documentWithCaret.caretPositionFromPoint?.(clientX, clientY)
  if (position && editor.contains(position.offsetNode)) range.setStart(position.offsetNode, position.offset)
  else {
    const pointRange = documentWithCaret.caretRangeFromPoint?.(clientX, clientY)
    if (pointRange && editor.contains(pointRange.startContainer)) range.setStart(pointRange.startContainer, pointRange.startOffset)
    else { range.selectNodeContents(editor); range.collapse(false) }
  }
  range.collapse(true); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range)
}
function hideAnnotationFormat(): void { $('#annotation-format').classList.remove('open'); annotationSelection = null }
function finishInlineAnnotation(render = true): void {
  if (!editingAnnotationId) return
  const found = findAnnotation(editingAnnotationId), track = found?.track, annotation = found?.annotation, editor = annotationEditorElement()
  let finalHtml = sanitizeRichText(editor?.innerHTML ?? annotation?.html ?? '')
  const probe = document.createElement('div'); probe.innerHTML = finalHtml
  const empty = !probe.textContent?.trim()
  const changed = annotationWasNew ? !empty : empty || finalHtml !== annotationOriginalHtml
  if (annotation && track) {
    if (empty) track.annotations = track.annotations.filter(item => item.id !== annotation.id)
    else annotation.html = finalHtml
  }
  editingAnnotationId = null; annotationOriginalHtml = ''; annotationWasNew = false; hideAnnotationFormat()
  if (changed) commit()
  if (render) renderPiano()
}
function openInlineAnnotationEditor(annotationId: string | null, clientX: number, clientY: number): void {
  if (editingAnnotationId === annotationId && annotationId) return
  finishInlineAnnotation(false); closePopups(false)
  audio.stop(); setPlayState(false)
  if (!annotationId) selectOnly(null)
  const found = findAnnotation(annotationId)
  const track = found?.track ?? activeTrack(); let annotation = found?.annotation
  checkpoint(); annotationWasNew = !annotation
  if (!annotation) {
    annotation = {
      id: uid('annotation'), trackId: track.id,
      beat: clamp(0, snap(worldBeat(clientX)), totalBeats()), frequency: clamp(8, yToHz(worldPitchY(clientY)), 24000), html: '<br>'
    }
    track.annotations.push(annotation)
  }
  editingAnnotationId = annotation.id; annotationOriginalHtml = annotationWasNew ? '' : sanitizeRichText(annotation.html)
  hideAnnotationFormat(); renderPiano()
  requestAnimationFrame(() => {
    const editor = annotationEditorElement(); if (!editor) return
    editor.focus(); placeCaretAtPoint(editor, clientX, clientY)
  })
}
function closePopups(clearSelection = false): void {
  finishInlineAnnotation(false)
  document.querySelectorAll('.note-menu,.settings-menu,.scale-menu').forEach(menu => menu.classList.remove('open'))
  document.querySelectorAll('.ratio-preset-panel:not(.chord-presets)').forEach(panel => panel.classList.remove('open'))
  noteMenuAnchor = null
  $('#piano-overlay').style.visibility = 'hidden'
  $('#global-overlay').classList.remove('open')
  if (clearSelection) { selectOnly(null); renderPiano() }
}

function initScaleEditPresetOptions(): void {
  const select = $('#scale-edit-preset') as HTMLSelectElement
  if (select.options.length) return
  select.innerHTML = [
    '<option value="">自定义</option>',
    ...SCALE_PRESETS.map(preset => `<option value="${escapeHtml(preset.id)}">${escapeHtml(preset.name)}</option>`),
    '<option value="__tonic__">仅主音</option>'
  ].join('')
}

function syncScaleEditHeader(): void {
  const definition = editingScaleDefinition()
  if (!definition) return
  initScaleEditPresetOptions()
  document.querySelectorAll<HTMLButtonElement>('#define-editor-kind [data-define-editor-kind]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.defineEditorKind === definition.kind)
  })
  $('#define-scale-fields').classList.toggle('hidden', definition.kind !== 'scale')
  $('#define-meter-fields').classList.toggle('hidden', definition.kind !== 'meter')
  $('#define-tempo-fields').classList.toggle('hidden', definition.kind !== 'tempo')
  $('#scale-edit-name').value = definition.name ?? ''
  const startBeat = definitionStartBeat(definition, project)
  const barInfo = barInfoAtBeat(project, startBeat)
  $('#scale-edit-bar-num').value = String(barInfo.bar)
  const beatInBar = Math.round(((startBeat - barInfo.startBeat) / barInfo.beatLength + 1) * 1000) / 1000
  $('#scale-edit-beat-num').value = String(Math.max(1, beatInBar))
  const presetSelect = $('#scale-edit-preset') as HTMLSelectElement
  presetSelect.value = definition.presetId && SCALE_PRESETS.some(preset => preset.id === definition.presetId) ? definition.presetId : ''
  $('#define-edit-sig').value = definition.signature || barInfo.signature || project.signature
  $('#define-edit-bpm').value = String(Math.round((definition.bpm ?? bpmAtBeat(project, startBeat)) * 100) / 100)
}

function centerScaleLatticeView(definition: ScaleDefinition): void {
  const track = rebuildActiveScaleTrack()
  if (!track) return
  centrePiano(track)
  view.scaleX = 1.35; view.scaleY = 1.35
  const tonicHz = definition.tonicHz ?? tuningTonicFrequency(project)
  view.offsetX = Math.max(120, innerWidth * 0.22)
  view.offsetY = innerHeight * 0.48 - hzToY(tonicHz) * view.scaleY
}

function openDefineEditor(definitionId: string): void {
  const definition = (project.scaleDefinitions ?? []).find(item => item.id === definitionId)
  if (!definition) return
  cancelPointerGesture?.()
  closePopups(false)
  audio.stop(); setPlayState(false)
  if (!editingScaleId) savedPianoView = { offsetX: view.offsetX, offsetY: view.offsetY, scaleX: view.scaleX, scaleY: view.scaleY }
  editingScaleId = definition.id
  globalPianoMode = false
  selectionBox = null
  if (definition.kind === 'scale') {
    selectOnly(null)
    centerScaleLatticeView(definition)
  } else {
    activeScaleTrack = null
    selectScaleOnly(definition.id)
  }
  syncScaleEditHeader()
  updateToolUi(false)
  renderPiano()
}

function switchEditingDefineKind(nextKind: 'scale' | 'meter' | 'tempo'): void {
  const definition = editingScaleDefinition()
  if (!definition || definition.kind === nextKind) return
  if (definition.kind === 'scale') syncActiveScaleDefinition()
  const startBeat = definitionStartBeat(definition, project)
  const barInfo = barInfoAtBeat(project, startBeat)
  checkpoint()
  const prevKind = definition.kind
  definition.kind = nextKind
  if (nextKind === 'scale') {
    if (!definition.nodes?.length) {
      const preset = SCALE_PRESETS[0]
      definition.nodes = buildPresetScaleNodes(preset.id)
      definition.presetId = preset.id
      definition.name = definition.name || preset.name
    }
  } else if (nextKind === 'meter') {
    definition.signature = definition.signature || (barInfo.signature === '4/4' ? '3/4' : '4/4')
  } else {
    definition.bpm = definition.bpm ?? bpmAtBeat(project, startBeat)
  }
  project.scaleDefinitions = (project.scaleDefinitions ?? [])
    .filter(item => item.id === definition.id || item.kind !== nextKind || Math.abs(definitionStartBeat(item, project) - startBeat) > 1e-5)
    .sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
  project.bars = projectBarsForContent(project)
  if (nextKind === 'scale') {
    selectOnly(null)
    centerScaleLatticeView(definition)
  } else {
    activeScaleTrack = null
    if (prevKind === 'scale' && savedPianoView) {
      view.offsetX = savedPianoView.offsetX
      view.offsetY = savedPianoView.offsetY
      view.scaleX = savedPianoView.scaleX
      view.scaleY = savedPianoView.scaleY
    }
    selectScaleOnly(definition.id)
  }
  syncScaleEditHeader()
  renderAll()
  commit()
}

function createOrOpenScaleEditorAtBeat(rawBeat: number): void {
  const targetBeat = Math.max(0, Math.round(snap(rawBeat) * 1e6) / 1e6)
  const existing = effectiveScaleDefinitions(project).find(item => Math.abs(definitionStartBeat(item, project) - targetBeat) <= 1e-5)
  if (existing) { openDefineEditor(existing.id); return }
  const barInfo = barInfoAtBeat(project, targetBeat)
  const defaultPreset = SCALE_PRESETS[0]
  const created = createScaleDefinition({
    id: uid('scale'),
    kind: 'scale',
    bar: barInfo.bar,
    beat: targetBeat,
    name: defaultPreset.name,
    presetId: defaultPreset.id,
    nodes: buildPresetScaleNodes(defaultPreset.id)
  })
  checkpoint()
  const list = [...(project.scaleDefinitions ?? []).filter(item => item.kind !== 'scale' || Math.abs(definitionStartBeat(item, project) - targetBeat) > 1e-5), created]
    .sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
  project.scaleDefinitions = list
  if (barInfo.bar > project.bars) project.bars = barInfo.bar
  commit(`第 ${barInfo.bar} 小节 · ${defaultPreset.name}`)
  openDefineEditor(created.id)
}

function createOrOpenMeterEditorAtBeat(rawBeat: number): void {
  const safeBeat = Math.max(0, rawBeat)
  const barInfo = barInfoAtBeat(project, safeBeat)
  // 默认吸附到最近小节线，创建后可自由拖动到任意拍位。
  const snapBeat = Math.abs(safeBeat - barInfo.endBeat) < Math.abs(safeBeat - barInfo.startBeat) ? barInfo.endBeat : barInfo.startBeat
  const targetBeat = Math.max(0, Math.round(snapBeat * 1e6) / 1e6)
  const existing = effectiveAllDefinitions(project).find(item => item.kind === 'meter' && Math.abs(definitionStartBeat(item, project) - targetBeat) <= 1e-5)
  if (existing) { openDefineEditor(existing.id); return }
  const targetBar = barInfoAtBeat(project, targetBeat)
  const defaultSig = targetBar.signature === '4/4' ? '3/4' : '4/4'
  const created = createScaleDefinition({
    id: uid('meter'),
    kind: 'meter',
    bar: targetBar.bar,
    beat: targetBeat,
    signature: defaultSig
  })
  checkpoint()
  project.scaleDefinitions = [...(project.scaleDefinitions ?? []).filter(item => item.kind !== 'meter' || Math.abs(definitionStartBeat(item, project) - targetBeat) > 1e-5), created]
    .sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
  project.bars = projectBarsForContent(project)
  renderAll()
  commit(`Define Time signature: ${defaultSig}`)
  openDefineEditor(created.id)
}

function closeScaleEditor(): void {
  if (!editingScaleId) return
  const wasScale = isEditingScaleLattice()
  if (wasScale) syncActiveScaleDefinition()
  closePopups(false)
  editingScaleId = null
  activeScaleTrack = null
  if (wasScale && savedPianoView) {
    view.offsetX = savedPianoView.offsetX
    view.offsetY = savedPianoView.offsetY
    view.scaleX = savedPianoView.scaleX
    view.scaleY = savedPianoView.scaleY
  }
  savedPianoView = null
  selectOnly(null); selectionBox = null
  updateToolUi(false)
  renderPiano()
}

function addRatioChild(parent: JiNote, track: Track, numeratorId: string, denominatorId: string, directionId: string): void {
  try {
    const ratio = parseRatio($(numeratorId).value, $(denominatorId).value, $(directionId).value === 'down' ? 'down' : 'up')
    const frequency = parent.frequency * ratioValue(ratio)
    if (frequency < 8 || frequency > 24000) throw new Error('结果频率超出可播放范围')
    checkpoint(); const child: JiNote = { id: uid('note'), trackId: track.id, parentId: parent.id, ratio, beat: parent.beat, duration: parent.duration, frequency, velocity: parent.velocity }
    track.notes.push(child); selectOnly(child.id); closePopups(); renderPiano(); commit(); void auditionNote(track, child)
  } catch (error) { toast(error instanceof Error ? error.message : '音程比无效', true) }
}
function moveSelectedByRatio(numeratorId: string, denominatorId: string, directionId: string): void {
  const found = findNote(selectedNoteId); if (!found) return
  try {
    const ratio = parseRatio($(numeratorId).value, $(denominatorId).value, $(directionId).value === 'down' ? 'down' : 'up')
    if (editingScaleId) {
      const index = viewportIndex(found.track).relationships
      if (found.note.parentId) {
        const parent = index.byId.get(found.note.parentId)
        if (!parent) return
        const frequency = parent.frequency * ratioValue(ratio)
        if (frequency < 8 || frequency > 24000) throw new Error('结果频率超出可播放范围')
        checkpoint()
        found.note.ratio = ratio
        found.note.frequency = frequency
      } else {
        const frequency = found.note.frequency * ratioValue(ratio)
        if (frequency < 8 || frequency > 24000) throw new Error('结果频率超出可播放范围')
        checkpoint()
        found.note.frequency = frequency
      }
      recalculateRatioDescendants(index, [found.note.id])
      closePopups(); renderPiano(); commit(); void auditionNote(found.track, found.note)
      return
    }
    const frequency = found.note.frequency * ratioValue(ratio)
    if (frequency < 8 || frequency > 24000) throw new Error('结果频率超出可播放范围')
    checkpoint()
    found.note.ghost = true
    const moved: JiNote = { id: uid('note'), trackId: found.track.id, parentId: found.note.id, ratio, beat: found.note.beat, duration: found.note.duration, frequency, velocity: found.note.velocity }
    found.track.notes.push(moved); selectOnly(moved.id)
    closePopups(); renderPiano(); commit(); void auditionNote(found.track, moved)
  } catch (error) { toast(error instanceof Error ? error.message : '音程比无效', true) }
}
function selectedNoteTree(track: Track): Set<string> {
  const ids = new Set(selectedNoteIds)
  if (track.type !== 'drum') {
    for (const child of ratioDescendants(indexNoteRelationships(track.notes), selectedNoteIds)) ids.add(child.id)
  }
  return ids
}
function deleteSelected(): void {
  const track = activeTrack()
  const hasNotes = selectedNoteIds.size > 0
  const hasScales = !editingScaleId && selectedScaleIds.size > 0
  if (!hasNotes && !hasScales) return
  if (editingScaleId) {
    if (!isEditingScaleLattice()) return
    const removable = new Set([...selectedNoteIds].filter(id => track.notes.some(note => note.id === id && note.parentId)))
    if (!removable.size) return toast('主音不可删除', true)
    checkpoint()
    const remove = new Set(removable)
    for (const child of ratioDescendants(indexNoteRelationships(track.notes), removable)) remove.add(child.id)
    track.notes = track.notes.filter(note => !remove.has(note.id)); selectOnly(null); closePopups(); commit()
    return
  }
  checkpoint()
  if (hasNotes) {
    const remove = selectedNoteTree(track)
    track.notes = track.notes.filter(note => !remove.has(note.id))
  }
  if (hasScales) {
    project.scaleDefinitions = (project.scaleDefinitions ?? []).filter(item => !selectedScaleIds.has(item.id))
  }
  selectOnly(null); closePopups(); renderAll(); commit()
}
function selectionSummary(noteCount: number, scaleCount: number): string {
  const parts: string[] = []
  if (noteCount) parts.push(`${noteCount} 个音符`)
  if (scaleCount) parts.push(`${scaleCount} 个定义`)
  return parts.join('、')
}
function generateChordGraphFromSelection(): void {
  if (editingScaleId || globalPianoMode) return
  const track = activeTrack()
  if ((track.type ?? 'instrument') !== 'instrument') return toast('鼓轨不支持生成和音图', true)
  const eligible = track.notes.filter(note => selectedNoteIds.has(note.id) && !note.ghost && Number.isFinite(note.frequency) && note.frequency > 0)
  if (eligible.length < 2) return toast('请先选择至少 2 个和弦音', true)
  checkpoint()
  const result = buildChordHarmonicGraph(track, selectedNoteIds)
  if (!result.linkedCount) return toast('请先选择至少 2 个和弦音', true)
  closePopups(false)
  renderAll()
  commit(result.chordCount > 1 ? `已为 ${result.chordCount} 个和弦生成和音图` : '已生成和音图')
}
function copySelectedNotes(): void {
  const track = activeTrack(), selected = track.notes.filter(note => selectedNoteIds.has(note.id))
  const selectedScales = editingScaleId ? [] : effectiveAllDefinitions(project).filter(item => selectedScaleIds.has(item.id))
  if (!selected.length && !selectedScales.length) return toast('请先选择音符或调式', true)
  clipboardNotes = selected.length ? selected.map(note => ({ ...note, ratio: note.ratio ? { ...note.ratio } : undefined })) : null
  clipboardScales = selectedScales.length ? selectedScales.map(cloneScaleDefinition) : null
  clipboardTrackType = track.type ?? 'instrument'
  closePopups(false); toast(`已复制 ${selectionSummary(selected.length, selectedScales.length)}`)
}
function selectAllNotes(): void {
  const notes = activeTrack().notes
  selectedNoteIds = new Set(notes.map(note => note.id)); selectedNoteId = notes.at(-1)?.id ?? null
  selectedScaleIds = new Set()
  closePopups(false); renderAll()
  if (!notes.length) toast('当前轨道没有音符', true)
}
function cutSelectedNotes(): void {
  const track = activeTrack()
  const remove = selectedNoteTree(track)
  const cutNotes = track.notes.filter(note => remove.has(note.id))
  const cutScales = editingScaleId ? [] : effectiveAllDefinitions(project).filter(item => selectedScaleIds.has(item.id))
  if (!cutNotes.length && !cutScales.length) return toast('请先选择音符或调式', true)
  clipboardNotes = cutNotes.length ? cutNotes.map(note => ({ ...note, ratio: note.ratio ? { ...note.ratio } : undefined })) : null
  clipboardScales = cutScales.length ? cutScales.map(cloneScaleDefinition) : null
  clipboardTrackType = track.type ?? 'instrument'
  checkpoint()
  if (cutNotes.length) track.notes = track.notes.filter(note => !remove.has(note.id))
  if (cutScales.length) project.scaleDefinitions = (project.scaleDefinitions ?? []).filter(item => !selectedScaleIds.has(item.id))
  selectOnly(null)
  closePopups(false); renderAll(); commit(`已剪切 ${selectionSummary(cutNotes.length, cutScales.length)}`)
}
function pasteSelectedNotes(): void {
  const hasNotes = Boolean(clipboardNotes?.length)
  const hasScales = !editingScaleId && Boolean(clipboardScales?.length)
  if (!hasNotes && !hasScales) return toast('剪贴板为空', true)
  const track = activeTrack()
  if (hasNotes && (track.type ?? 'instrument') !== clipboardTrackType) return toast('鼓击与有音高音符不能跨类型粘贴', true)
  const sourceNotes = hasNotes ? clipboardNotes! : []
  const sourceScales = hasScales ? clipboardScales! : []
  const firstNoteBeat = sourceNotes.length ? Math.min(...sourceNotes.map(note => note.beat)) : Infinity
  const lastNoteBeat = sourceNotes.length ? Math.max(...sourceNotes.map(note => note.beat + note.duration)) : 0
  const firstScaleBeat = sourceScales.length ? Math.min(...sourceScales.map(item => definitionStartBeat(item, project))) : Infinity
  const anchorBeat = Math.min(firstNoteBeat, firstScaleBeat)
  const targetBeat = sourceNotes.length
    ? clamp(0, snap(currentBeat), Math.max(0, totalBeats() - (lastNoteBeat - firstNoteBeat)))
    : Math.max(0, snap(currentBeat))
  checkpoint()
  const pastedNotes: JiNote[] = []
  if (sourceNotes.length) {
    const ids = new Map(sourceNotes.map(note => [note.id, uid('note')]))
    for (const note of sourceNotes) {
      const internalParent = note.parentId ? ids.get(note.parentId) : undefined
      pastedNotes.push({ ...note, id: ids.get(note.id)!, trackId: track.id, beat: Math.max(0, targetBeat + note.beat - anchorBeat), parentId: internalParent, ratio: internalParent && note.ratio ? { ...note.ratio } : undefined })
    }
    track.notes.push(...pastedNotes)
  }
  const pastedScales: ScaleDefinition[] = []
  if (sourceScales.length) {
    let nextDefs = [...(project.scaleDefinitions ?? [])]
    for (const scale of sourceScales) {
      const nextBeat = Math.max(0, Math.round((targetBeat + definitionStartBeat(scale, project) - anchorBeat) * 1e6) / 1e6)
      const targetBar = barInfoAtBeat(project, nextBeat).bar
      const copy = createScaleDefinition({
        ...cloneScaleDefinition(scale),
        id: uid(scale.kind === 'meter' ? 'meter' : scale.kind === 'tempo' ? 'tempo' : 'scale'),
        bar: targetBar,
        beat: nextBeat
      })
      nextDefs = nextDefs.filter(item => item.kind !== copy.kind || Math.abs(definitionStartBeat(item, project) - nextBeat) > 1e-5)
      nextDefs.push(copy)
      pastedScales.push(copy)
      if (targetBar > project.bars) project.bars = targetBar
    }
    nextDefs.sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
    project.scaleDefinitions = nextDefs
  }
  selectedNoteIds = new Set(pastedNotes.map(note => note.id))
  selectedNoteId = pastedNotes.at(-1)?.id ?? null
  selectedScaleIds = new Set(pastedScales.map(item => item.id))
  closePopups(false); renderAll(); commit(`已粘贴 ${selectionSummary(pastedNotes.length, pastedScales.length)}`)
}

function updatePosition(beat: number): void {
  const previousBeat = currentBeat
  currentBeat = clamp(0, beat, totalBeats())
  toolsWindow.setPosition(currentBeat)
  const barInfo = barInfoAtBeat(project, currentBeat)
  const positionInBar = Math.max(0, (currentBeat - barInfo.startBeat) / barInfo.beatLength)
  const wholeBeatInBar = Math.floor(positionInBar + 1e-8)
  const bar = barInfo.bar
  const beatNo = wholeBeatInBar + 1
  const tick = Math.max(0, Math.floor((positionInBar - wholeBeatInBar) * 96))
  const barLength = barInfo.barLength
  if ((audio.playing || currentBeat === 0) && !$('#piano-view').classList.contains('hidden')) {
    const pixelsPerBeat = 48 * view.scaleX
    if (playbackFollowMode === 'locked') {
      view.offsetX = pianoCanvas.clientWidth * .25 - currentBeat * pixelsPerBeat
      const shift = view.offsetX - renderedOffsetX
      const world = document.querySelector<SVGGElement>('#piano-world')
      if (!world || Math.abs(shift) >= Math.max(240, pianoCanvas.clientWidth * .48)) renderPiano()
      else {
        world.setAttribute('transform', `translate(${shift} 0)`)
        pianoRulerContent.style.transform = `translateX(${shift}px)`
        const ccWorld = document.querySelector<SVGGElement>('#piano-cc-world')
        if (ccWorld) ccWorld.setAttribute('transform', `translate(${shift} 0)`)
      }
    } else if (playbackFollowMode === 'page' && audio.playing) {
      if (currentBeat + .001 < previousBeat) {
        view.offsetX = 0
        renderPiano()
      } else {
        const leftBeat = -view.offsetX / pixelsPerBeat
        const rightBeat = (pianoCanvas.clientWidth - view.offsetX) / pixelsPerBeat
        const lastBarAtRight = Math.floor((rightBeat - .0001) / barLength) * barLength
        if (lastBarAtRight > leftBeat + .0001 && lastBarAtRight < totalBeats() && currentBeat >= lastBarAtRight) {
          view.offsetX = -lastBarAtRight * pixelsPerBeat
          renderPiano()
        }
      }
    }
  }
  const text = `${String(bar).padStart(3, '0')}:${String(beatNo).padStart(2, '0')}:${String(tick).padStart(3, '0')}`
  $('#overview-position').textContent = text; $('#piano-position').textContent = text
  $('#overview-playhead').style.transform = `translateX(${currentBeat * overviewBeatWidth}px)`
  const line = document.querySelector<SVGLineElement>('#piano-playhead'); if (line) { const x = screenX(currentBeat); line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x)) }
  const ccLine = document.querySelector<SVGLineElement>('#piano-cc-playhead'); if (ccLine) { const x = screenX(currentBeat); ccLine.setAttribute('x1', String(x)); ccLine.setAttribute('x2', String(x)) }
  $('#piano-ruler-playhead').style.left = `${screenX(currentBeat)}px`
}
function cyclePlaybackFollow(): void {
  const modes: PlaybackFollowMode[] = ['off', 'locked', 'page']
  playbackFollowMode = modes[(modes.indexOf(playbackFollowMode) + 1) % modes.length]
  const button = $('#piano-follow')
  const labels: Record<PlaybackFollowMode, { text: string; title: string; toast: string }> = {
    off: { text: '⌖', title: '播放跟随：关闭（点击切换）', toast: '播放跟随已关闭' },
    locked: { text: '锁', title: '播放跟随：光标锁定（点击切换）', toast: '播放跟随：光标锁定' },
    page: { text: '页', title: '播放跟随：按小节翻页（点击切换）', toast: '播放跟随：按小节翻页' }
  }
  const state = labels[playbackFollowMode]
  button.textContent = state.text; button.title = state.title
  button.classList.toggle('active', playbackFollowMode !== 'off')
  button.dataset.followMode = playbackFollowMode
  updatePosition(currentBeat); toast(state.toast)
}
function seekToBeat(beat: number): void { audio.stop(); setPlayState(false); updatePosition(clamp(0, beat, totalBeats())) }
async function togglePlay(): Promise<void> {
  if (audio.playing) { audio.stop(); setPlayState(false); return }
  await playFromCurrentPosition()
}
async function playFromCurrentPosition(): Promise<void> {
  try { setPlayState(true); await audio.play(projectWithEffectiveFrequencies(), currentBeat >= totalBeats() ? 0 : currentBeat, updatePosition, () => setPlayState(false)) }
  catch (error) { setPlayState(false); toast(error instanceof Error ? error.message : '无法播放', true) }
}
function setPlayState(playing: boolean): void {
  for (const selector of ['#overview-play', '#piano-play']) { $(selector).textContent = playing ? 'Ⅱ' : '▶'; $(selector).classList.toggle('playing', playing) }
}
function stopPlayback(): void { audio.stop(); setPlayState(false); updatePosition(0) }

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value && typeof value === 'object' && 'data' in value && Array.isArray((value as { data: unknown }).data)) return Uint8Array.from((value as { data: number[] }).data)
  throw new Error('无法读取二进制数据')
}
async function importAudioTrack(): Promise<void> {
  try {
    const target = project
    let result: { path?: string; name: string; bytes: Uint8Array; file?: File } | null = null
    if (window.desktop) {
      const file = await window.desktop.openAudio()
      if (file?.bytes) result = { path: file.path, name: file.name || '音频', bytes: toBytes(file.bytes) }
    } else {
      const input = $('#fallback-file') as HTMLInputElement; input.accept = 'audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac,.webm'; input.value = ''
      const file = await new Promise<File | null>(resolve => { input.onchange = () => resolve(input.files?.[0] ?? null); input.click() })
      if (file) result = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), file }
    }
    if (!result || target !== project) return
    const track = makeAudioTrack(project.tracks.length, result.name, result.path), clip = track.audioClips[0]
    importingAudioTracks.add(track)
    try { await audio.loadAudioClip(clip, result.bytes) }
    finally { importingAudioTracks.delete(track) }
    if (target !== project) return
    if (result.file) browserAudioFiles.set(clip.id, result.file)
    checkpoint(); project.tracks.push(track); activeTrackId = track.id; selectOnly(null)
    project.bars = projectBarsForContent(project)
    renderAll(); commit(`已导入音频轨：${track.name}`)
  } catch (error) { toast(`音频导入失败：${error instanceof Error ? error.message : '无法解码音频'}`, true) }
}
function applySf2Program(track: Track, index: number, resetView = true): void {
  const program = audio.getPrograms(track.id)[index]; if (!program) return
  audio.selectProgram(track.id, index)
  setSf2Program(track, index, program)
  if (resetView) {
    track.instrument.midiProgram = program.program
    track.instrument.midiBank = program.bank
  }
  if (resetView && activeTrackId === track.id) { closePopups(); centrePiano(track) }
}

async function chooseSf2(track: Track): Promise<void> {
  try {
    let result: { path?: string; name?: string; bytes: Uint8Array } | null = null
    if (window.desktop) { const file = await window.desktop.openSf2(); if (file?.bytes) result = { path: file.path, name: file.name, bytes: toBytes(file.bytes) } }
    else {
      const input = $('#fallback-file') as HTMLInputElement; input.accept = '.sf2'; input.value = ''
      const file = await new Promise<File | null>(resolve => { input.onchange = () => resolve(input.files?.[0] ?? null); input.click() })
      if (file) result = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
    }
    if (!result) return
    if ((result.name ?? '').toLowerCase() === BUNDLED_SOUNDFONTS.pc98.fileName.toLowerCase()) pc98Available = true
    const recovering = track.instrument.kind === 'sf2' && (track.instrument.missing || !audio.hasFont(track.id))
    const targets = recovering ? project.tracks.filter(item => item.instrument.kind === 'sf2' && item.instrument.name === track.instrument.name && (item.instrument.missing || !audio.hasFont(item.id))) : [track]
    checkpoint()
    for (const [index, target] of targets.entries()) {
      const instrument: Track['instrument'] = { kind: 'sf2', name: result.name ?? 'SoundFont', path: result.path, programIndex: recovering ? target.instrument.programIndex : 0, missing: false }
      const candidate = { ...target, instrument }
      const programs = await audio.loadSf2(candidate, result.bytes, result.path, index ? targets[0].id : undefined)
      const byName = recovering ? programs.findIndex(program => program.name === target.instrument.programName) : -1
      const percussion = target.type === 'drum' && !recovering ? programs.findIndex(program => program.bank === 128) : -1
      const programIndex = byName >= 0 ? byName : percussion >= 0 ? percussion : clamp(0, instrument.programIndex, programs.length - 1)
      target.instrument = { ...instrument, programIndex, programName: programs[programIndex]?.name }
      applySf2Program(target, programIndex)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    renderAll(); commit(`已加载 ${track.instrument.name}`)
  } catch (error) { renderAll(); toast(`SF2 加载失败：${error instanceof Error ? error.message : '未知错误'}`, true) }
}
let restoringFonts: Promise<void> | undefined
let restoringProject: JiProject | undefined
let pc98Available: boolean | undefined
let pc98CheckPromise: Promise<boolean> | undefined
let slimSoundfontNotified = false

async function checkPc98Available(): Promise<boolean> {
  if (!window.desktop?.hasBuiltinSound) return true
  try {
    return await window.desktop.hasBuiltinSound(BUNDLED_SOUNDFONTS.pc98.fileName)
  } catch {
    return false
  }
}

function ensurePc98Available(): Promise<boolean> {
  if (pc98Available !== undefined) return Promise.resolve(pc98Available)
  pc98CheckPromise ??= checkPc98Available().then(available => {
    if (pc98Available === undefined) pc98Available = available
    pc98CheckPromise = undefined
    return pc98Available
  })
  return pc98CheckPromise
}

function applySlimFallbackToTrack(track: Track, melodyIndex: number): void {
  if (track.type === 'drum') {
    const kit = DRUM_KITS[0]
    track.instrument = { kind: 'synth', synthId: kit.id, name: kit.name, programIndex: 0 }
    return
  }
  const definition = BUILTIN_INSTRUMENTS[melodyIndex % BUILTIN_INSTRUMENTS.length]
  track.instrument = { kind: 'builtin', builtinId: definition.id, name: definition.name, programIndex: 0 }
}

function isFreshUnsavedBundledPc98Project(target: JiProject): boolean {
  return freshDefaultProjects.has(target)
    && !projectPath
    && target.tracks.length > 0
    && target.tracks.every(track =>
      track.notes.length === 0
      && (track.audioClips?.length ?? 0) === 0
      && track.instrument.kind === 'sf2'
      && track.instrument.bundledId === 'pc98')
}

async function chooseBundledSf2(track: Track, id: BundledSoundfontId): Promise<void> {
  const fileName = BUNDLED_SOUNDFONTS[id].fileName
  try {
    const candidate = { ...track, instrument: { kind: 'sf2' as const, bundledId: id, name: fileName, programIndex: 0 } }
    toast(`正在加载 ${fileName}…`)
    const programs = await audio.loadBundledSf2(candidate)
    if (id === 'pc98') pc98Available = true
    const percussion = track.type === 'drum' ? programs.findIndex(program => program.bank === 128) : -1
    const programIndex = Math.max(0, percussion)
    checkpoint(); track.instrument = { ...candidate.instrument, programIndex, programName: programs[programIndex]?.name, missing: false }
    applySf2Program(track, programIndex)
    renderAll(); commit(`已加载预制音源 ${fileName}`)
  } catch (error) {
    renderAll()
    const raw = error instanceof Error ? error.message : '未知错误'
    const message = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    toast(`${fileName} 加载失败：${message}`, true)
  }
}
function restoreFonts(log?: ExportLog): Promise<void> {
  if (restoringFonts) {
    log?.record('等待当前音源加载完成')
    return restoringProject === project ? restoringFonts : restoringFonts.then(() => restoreFonts(log))
  }
  restoringProject = project
  restoringFonts = restoreFontsNow(project, log).finally(() => { restoringFonts = undefined; restoringProject = undefined })
  return restoringFonts
}
async function restoreFontsNow(target: JiProject, log?: ExportLog): Promise<void> {
  if (target.tracks.some(track => track.instrument.kind === 'sf2' && track.instrument.bundledId === 'pc98')) {
    pc98Available = await checkPc98Available()
    if (!pc98Available && target === project && isFreshUnsavedBundledPc98Project(target)) {
      freshDefaultProjects.delete(target)
      let melodyIndex = 0
      for (const track of target.tracks) {
        applySlimFallbackToTrack(track, track.type === 'drum' ? 0 : melodyIndex++)
      }
      store.flushAutosave()
      renderAll()
      if (!slimSoundfontNotified) {
        slimSoundfontNotified = true
        toast('精简版未内置 PC-98/Touhou 音源，已切换内置乐器；如需使用 SF2，请选“本地 SF2”或放入应用 sound 目录。')
      }
      return
    }
  }
  const files = new Map<string, { path: string; bytes: Uint8Array }>()
  let missingOptionalBundled = false
  for (const track of target.tracks) if (track.instrument.kind === 'sf2') {
    if (target !== project) break
    if (audio.hasFont(track.id) && !track.instrument.missing) continue
    try {
      if (track.instrument.bundledId) {
        const programs = await audio.loadBundledSf2(track)
        if (track.instrument.bundledId === 'pc98') pc98Available = true
        const byName = programs.findIndex(program => program.name === track.instrument.programName)
        const midiProgram = track.instrument.midiProgram
        const midiBank = track.type === 'drum' ? 128 : track.instrument.midiBank ?? 0
        const byPatch = midiProgram === undefined ? -1 : programs.findIndex(program => program.bank === midiBank && program.program === midiProgram)
        track.instrument.programIndex = byName >= 0 ? byName : byPatch >= 0 ? byPatch : clamp(0, track.instrument.programIndex, programs.length - 1)
        applySf2Program(track, track.instrument.programIndex, false)
        continue
      }
      if (!window.desktop) { track.instrument.missing = true; continue }
      const resolved = await window.desktop.resolveAsset?.({ path: track.instrument.path, name: track.instrument.name, projectPath, kind: 'sf2' })
      const path = resolved?.path ?? track.instrument.path
      if (!path) { track.instrument.missing = true; log?.record('SF2 路径缺失', { track: track.name, instrument: track.instrument }); continue }
      log?.record('加载 SF2', { track: track.name, path, programIndex: track.instrument.programIndex })
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      let file = files.get(path)
      if (!file) {
        const value = await window.desktop.readSf2(path)
        if (!value?.bytes) throw new Error('SF2 文件为空')
        file = { path: value.path, bytes: toBytes(value.bytes) }; files.set(path, file)
      }
      const programs = await audio.loadSf2(track, file.bytes, file.path); track.instrument.missing = false; track.instrument.path = file.path
      const byName = programs.findIndex(program => program.name === track.instrument.programName)
      if (byName >= 0) track.instrument.programIndex = byName
      track.instrument.programIndex = clamp(0, track.instrument.programIndex, Math.max(0, programs.length - 1)); applySf2Program(track, track.instrument.programIndex, false)
      log?.record('SF2 已就绪', { track: track.name, programIndex: track.instrument.programIndex, programName: programs[track.instrument.programIndex]?.name })
    } catch (error) {
      track.instrument.missing = true
      if (track.instrument.bundledId) missingOptionalBundled = true
      log?.error(`SF2 加载失败：${track.name}`, error)
    }
  }
  renderAll()
  if (missingOptionalBundled && !log && target === project) {
    toast('当前工程引用的预制 SF2 未安装，请通过“本地 SF2”加载或将对应 .sf2 放入应用 sound 目录。', true)
  }
}
async function restoreAudioClips(): Promise<void> {
  const target = project, path = projectPath
  let changed = false
  for (const track of target.tracks) for (const clip of track.audioClips ?? []) {
    if (target !== project) return
    if (audio.hasAudioClip(clip.id)) {
      if (clip.missing) { clip.missing = false; changed = true }
      continue
    }
    try {
      const browserFile = browserAudioFiles.get(clip.id)
      let bytes: Uint8Array
      if (browserFile) bytes = new Uint8Array(await browserFile.arrayBuffer())
      else if (window.desktop && clip.path) {
        const resolved = await window.desktop.resolveAsset?.({ path: clip.path, name: clip.name, projectPath: path, kind: 'audio' })
        const file = await window.desktop.readAudio(resolved?.path ?? clip.path)
        if (!file?.bytes) throw new Error('音频文件为空')
        clip.path = file.path
        bytes = toBytes(file.bytes)
      } else { clip.missing = true; continue }
      if (target !== project) return
      if (!target.tracks.includes(track) || !track.audioClips.includes(clip)) continue
      await audio.loadAudioClip(clip, bytes); changed = true
    } catch { clip.missing = true; changed = true }
  }
  if (changed && target === project) {
    project.bars = projectBarsForContent(project)
    renderAll()
  }
}

function renderSettings(): void {
  const snapSelect = $<HTMLSelectElement>('#snap-select')
  snapSelect.value = String(project.snap)
  $('#settings-snap').textContent = snapSelect.selectedOptions[0]?.textContent ?? ''
  const metronome = $('#piano-metronome')
  metronome.classList.toggle('active', project.metronome)
  metronome.setAttribute('aria-pressed', String(project.metronome))
}
function openSettings(): void { closePopups(false); renderSettings(); $('#settings-menu').classList.add('open'); $('#piano-overlay').style.visibility = 'visible' }
function renderGlobalSettings(): void {
  $('#global-bpm').value = String(project.bpm); $('#global-signature').value = project.signature; $('#global-bars').value = String(project.bars)
  const swingToggle = $('#global-swing') as HTMLInputElement
  const swingDivision = $('#global-swing-division') as HTMLSelectElement
  const swingAmount = $('#global-swing-amount') as HTMLInputElement
  swingToggle.checked = project.swingEnabled
  swingDivision.value = project.swingDivision === 'sixteenth' ? 'sixteenth' : 'eighth'
  swingDivision.disabled = !project.swingEnabled
  swingAmount.value = String(project.swingAmount)
  swingAmount.disabled = !project.swingEnabled
  $('#global-swing-value').textContent = `${Math.round(project.swingAmount)}%`
}
function openGlobalSettings(): void {
  closePopups(false); renderGlobalSettings(); $('#global-settings-menu').classList.add('open'); $('#global-overlay').classList.add('open')
}
function scaleSystemFromForm(): TuningSystem {
  return $('#scale-system').value as TuningSystem
}

function defaultTonicHz(tonic: number): number {
  return Number((LEGACY_C4 * 2 ** (tonic / 12)).toFixed(3))
}

function renderRegularControls(temperament: RegularTemperament): void {
  $('#scale-regular-preset').value = temperament.preset
  $('#scale-generator-fifth').value = String(temperament.fifthCents)
  $('#scale-generator-third').value = temperament.preset === 'marvel' ? String(temperament.thirdCents) : ''
  $('#scale-chain-steps').value = String(temperament.steps)
}

function regularTemperamentFromForm(): RegularTemperament {
  return sanitizeRegularTemperament({
    preset: $('#scale-regular-preset').value,
    fifthCents: Number($('#scale-generator-fifth').value),
    thirdCents: Number($('#scale-generator-third').value),
    steps: Number($('#scale-chain-steps').value)
  })
}

function updateRegularMapping(): void {
  const temperament = regularTemperamentFromForm()
  const isMarvel = temperament.preset === 'marvel'
  const commas = isMarvel ? '225/224 = 1' : temperament.preset === 'septimal-meantone' ? '81/80 = 1 · 225/224 = 1' : '81/80 = 1'
  $('#scale-third-row').classList.toggle('hidden', !isMarvel)
  const primes = regularPrimeCents(temperament)
  const intervals = ([[3, 2], [5, 4], [7, 4]] as const).map(([numerator, denominator]) => {
    const cents = temperedRatioCents({ numerator, denominator, direction: 'up' }, primes)
    return `${numerator}/${denominator} = ${cents.toFixed(5)}¢`
  })
  $('#scale-regular-mapping').textContent = [`${isMarvel ? 'Rank-3' : 'Rank-2'} · ${commas}`, intervals.join(' · ')].join('\n')
}

let scaleTonicHzTouched = false

function renderScaleMenu(): void {
  scalePresetNames = sanitizePitchNames(project.pitchNames)
  scaleTonicHzTouched = false
  $('#scale-tonic').value = String(project.pitchTonic)
  const hasKeyboardMap = Boolean(project.keyboardMapping)
  $('#scale-tonic-hz').value = !hasKeyboardMap && project.referenceHz !== undefined ? String(project.referenceHz) : ''
  $('#scale-tonic-hz').placeholder = String(hasKeyboardMap ? Number(tuningTonicFrequency(project).toFixed(3)) : defaultTonicHz(project.pitchTonic))
  $('#scale-system').value = project.tuningSystem
  $('#scale-well-preset').value = project.wellPreset ?? 'werckmeister-iii'
  renderRegularControls(project.regularTemperament ?? defaultRegularTemperament())
  const referenceKey = project.keyboardMapping?.referenceKey ?? 69
  const reference = project.referenceHz ?? project.keyboardMapping?.keyFrequencies?.[referenceKey]
  $('#scale-reference-label').textContent = referenceKey === 69 ? 'Reference Hz (A4)' : `Reference Hz (MIDI ${referenceKey})`
  $('#scale-reference-hz').value = reference === undefined ? '' : String(reference)
  $('#scale-reference-hz').placeholder = String(440 * 2 ** ((referenceKey - 69) / 12))
  $('#scale-edo').value = String(project.tuningEdo)
  $('#scale-quick-edo').value = ''
  $<HTMLInputElement>('#scale-harmonize').checked = project.harmonizeRatiosToEdo
  $('#scale-interval-list').innerHTML = project.tuningIntervals.map(interval => tuningIntervalMarkup(project.tuningSystem, interval)).join('')
  updateScaleEditor()
}

function tuningIntervalMarkup(system: TuningSystem, interval?: TuningInterval): string {
  const nameField = '<div class="tuning-name-field"><input data-part="name" value="' + escapeHtml(interval?.name || '') + '" maxlength="80" placeholder="音名（可选）" aria-label="自定义音名"><small data-tuning-name>—</small></div>'
  const help = ' title="可输入 7/4、386.31c 或 11&#92;19"'
  let fields: string
  if (system === 'cents') {
    const value = interval?.numerator !== undefined ? `${interval.numerator}/${interval.denominator}` : interval?.cents ?? ''
    fields = '<input data-part="cents" value="' + value + '" placeholder="100, 386.31, 7/4"' + help + ' aria-label="音分或比值">'
  } else if (interval?.cents !== undefined) fields = '<input data-part="cents" value="' + interval.cents + '"' + help + '><span>¢</span>'
  else if (interval?.steps !== undefined || (system === 'edo' && interval?.numerator === undefined)) {
    fields = '<input data-part="steps" value="' + (interval?.steps ?? 1) + '"' + help + '><span>步</span>'
  } else {
    fields = '<input data-part="n" value="' + (interval?.numerator ?? 3) + '"' + help + '><span>/</span><input data-part="d" type="number" min="1" step="1" value="' + (interval?.denominator ?? 2) + '">'
  }
  return '<div class="tuning-interval-row" data-tuning-row data-degree="' + (interval?.scaleDegree ?? '') + '">' + nameField
    + '<div class="tuning-value-fields">' + fields + '</div><span data-tuning-cents>—</span><button class="tuning-remove" data-action="remove-tuning" title="删除音程">×</button></div>'
}

function readTuningRow(row: HTMLElement, system: TuningSystem, edo: number): TuningInterval {
  const field = (part: string) => row.querySelector<HTMLInputElement>('[data-part="' + part + '"]')?.value
  const name = field('name'), scaleDegree = Number(row.dataset.degree) || undefined
  const numerator = field('n')?.trim(), cents = field('cents'), steps = field('steps')
  const input = numerator !== undefined && /^\d+$/.test(numerator) ? numerator + '/' + field('d') : numerator ?? cents ?? steps ?? ''
  const interval = parseTuningInterval(input, cents === undefined && (steps !== undefined || system === 'edo') ? edo : undefined, tuningPeriod(project))
  return { name, scaleDegree, ...(interval ?? { cents: NaN }) }
}

function updateScaleEditor(): void {
  const system = scaleSystemFromForm()
  const custom = system === 'ratio' || system === 'edo' || system === 'cents'
  const tonic = Number($('#scale-tonic').value)
  const preservesMapPlaceholder = Boolean(project.keyboardMapping) && system === project.tuningSystem && !scaleTonicHzTouched
  $('#scale-tonic-hz').placeholder = String(preservesMapPlaceholder ? Number(tuningTonicFrequency(project).toFixed(3)) : defaultTonicHz(tonic))
  $('#scale-tonic-hz-group').classList.toggle('hidden', system === 'cents')
  $('#scale-well-panel').classList.toggle('hidden', system !== 'well')
  $('#scale-regular-panel').classList.toggle('hidden', system !== 'regular')
  $('#scale-custom-panel').classList.toggle('hidden', !custom)
  $('#scale-harmonize-row').classList.toggle('hidden', system === 'preset')
  $('#scale-reference-row').classList.toggle('hidden', system !== 'cents')
  $('#scale-edo-row').classList.toggle('hidden', system !== 'edo')
  $('#scale-root-name').value = scalePresetNames[0] || ''
  $('#scale-root-name').placeholder = pitchNameForOffset(tonic, 0)
  $('#scale-root-value').textContent = system === 'edo' ? '0 步' : system === 'cents' ? '0¢' : '1/1'
  if (system === 'well') {
    const cents = wellTemperamentCents($('#scale-well-preset').value as WellTemperament)
    $('#scale-well-list').innerHTML = cents.map((pitch, index) =>
      `<div class="tuning-preview-item"><output>${pitchNameForOffset(tonic, index)}</output><span>${pitch.toFixed(5)}¢</span></div>`).join('')
  } else if (system === 'regular') {
    updateRegularMapping()
  } else if (custom) {
    updateCustomTuningNames()
  }
}

function updateCustomTuningNames(): void {
  const system = scaleSystemFromForm(), tonic = Number($('#scale-tonic').value)
  const edo = clamp(2, Math.round(Number($('#scale-edo').value) || 12), 9999)
  document.querySelectorAll<HTMLElement>('#scale-interval-list [data-tuning-row]').forEach(row => {
    const interval = readTuningRow(row, system, edo), period = tuningPeriod(project)
    const value = tuningIntervalRatio(interval, edo, period)
    const valid = Number.isFinite(value) && value > 0 && (interval.scaleDegree !== undefined || (value > 1 && value < period))
    row.querySelector<HTMLElement>('[data-tuning-name]')!.textContent = valid ? customPitchName(tonic, interval, system === 'edo' ? 'edo' : 'ratio', edo, period) : '无效音程'
    row.querySelector<HTMLElement>('[data-tuning-cents]')!.textContent = valid ? `${(1200 * Math.log2(value)).toFixed(1)}¢` : '—'
  })
}

function addTuningInterval(): void {
  const system = scaleSystemFromForm(), list = $('#scale-interval-list')
  if (list.children.length >= 512) return toast('一个调律表最多包含 512 个音程', true)
  let interval: TuningInterval | undefined
  if (system === 'edo') {
    const edo = clamp(2, Math.round(Number($('#scale-edo').value) || 12), 9999)
    const used = new Set([...list.querySelectorAll<HTMLElement>('[data-tuning-row]')].map(row => readTuningRow(row, system, edo).steps))
    const steps = Array.from({ length: edo - 1 }, (_unused, index) => index + 1).find(value => !used.has(value))
    if (!steps) return toast('该 EDO 的所有步数都已添加', true)
    interval = { steps }
  } else if (system === 'cents') {
    const period = tuningPeriod(project)
    const cents = [...list.querySelectorAll<HTMLElement>('[data-tuning-row]')].map(row => {
      const value = tuningIntervalRatio(readTuningRow(row, system, 12), 12, period)
      return 1200 * Math.log2(value)
    }).filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b)
    const first = cents[0] ?? 1200 * Math.log2(period)
    interval = { cents: first > 100 ? 100 : first / 2 }
  } else {
    const defaults: Array<[number, number]> = [[16, 15], [9, 8], [6, 5], [5, 4], [4, 3], [45, 32], [3, 2], [8, 5], [5, 3], [7, 4], [15, 8]]
    const used = new Set([...list.querySelectorAll<HTMLElement>('[data-tuning-row]')].map(row => {
      const { numerator, denominator } = readTuningRow(row, system, 12)
      return `${numerator}/${denominator}`
    }))
    const ratio = defaults.find(([numerator, denominator]) => !used.has(`${numerator}/${denominator}`)) || [3, 2]
    interval = { numerator: ratio[0], denominator: ratio[1] }
  }
  list.insertAdjacentHTML('beforeend', tuningIntervalMarkup(system, interval)); updateCustomTuningNames()
}
function openScaleMenu(): void {
  const fromTrackView = !$('#track-view').classList.contains('hidden')
  closePopups(false); renderScaleMenu(); $('#scale-menu').classList.add('open')
  if (fromTrackView) $('#global-overlay').classList.add('open'); else $('#piano-overlay').style.visibility = 'visible'
}

function tuningDefinitionFromForm(): TuningDefinition {
  const system = scaleSystemFromForm(), tonic = Number($('#scale-tonic').value)
  const mode = project.pitchMode || 'chromatic', edo = clamp(2, Math.round(Number($('#scale-edo').value) || 12), 9999)
  const harmonizeRatiosToEdo = system === 'preset' ? false : $<HTMLInputElement>('#scale-harmonize').checked
  const usesIntervals = system === 'ratio' || system === 'edo' || system === 'cents'
  const intervals = usesIntervals ? [...document.querySelectorAll<HTMLElement>('#scale-interval-list [data-tuning-row]')].map(row => readTuningRow(row, system, edo)) : []
  const settings = sanitizeTuningSettings(project)
  const jiPreset = system === 'preset' ? project.jiPreset : undefined
  const wellPreset = $('#scale-well-preset').value as WellTemperament
  const regularTemperament = regularTemperamentFromForm()
  if (system === 'regular') {
    const generators = ['#scale-generator-fifth']
    if (regularTemperament.preset === 'marvel') generators.push('#scale-generator-third')
    const validGenerators = generators.every(id => {
      const value = Number($(id).value)
      return value > 0 && value < 1200
    })
    const steps = $('#scale-chain-steps')
    if (!validGenerators || !steps.value || !steps.checkValidity()) {
      throw new Error('生成元须大于 0¢ 并小于 1200¢，链长度须为 2–128 的整数')
    }
  }
  if (system === 'cents') {
    const input = $('#scale-reference-hz')
    const referenceHz = Number(input.value || input.placeholder)
    if (!input.checkValidity() || !(referenceHz > 0)) throw new Error('参考频率须大于 0 Hz')
    const existing = settings.keyboardMapping
    const oldReference = settings.referenceHz ?? existing?.keyFrequencies?.[existing.referenceKey] ?? undefined
    const usesNewReference = (input.value ? referenceHz : undefined) !== oldReference
    const exactTable = existing?.keyFrequencies
    const period = tuningPeriod(project)
    const replacesExactTable = exactTable && (intervals.length !== project.tuningIntervals.length || intervals.some((interval, index) =>
      tuningIntervalRatio(interval, edo, period) !== tuningIntervalRatio(project.tuningIntervals[index], project.tuningEdo, period)))
    if (project.tuningSystem !== 'cents' || usesNewReference || replacesExactTable) {
      const mapping = existing ?? { firstKey: 0, lastKey: 127, middleKey: 60 + tonic, referenceKey: 69, periodDegree: 0, degrees: [] }
      if (exactTable) {
        const old = exactTable[mapping.referenceKey]!
        mapping.keyFrequencies = intervals.length ? undefined : exactTable.map(hz => hz === null ? null : hz * referenceHz / old)
      }
      settings.referenceHz = referenceHz
      settings.keyboardMapping = mapping
    }
  } else {
    if (system !== project.tuningSystem) {
      delete settings.referenceHz
      delete settings.keyboardMapping
    }
    const rawTonicHz = $('#scale-tonic-hz').value.trim()
    if (rawTonicHz) {
      const tonicHz = Number(rawTonicHz)
      if (!Number.isFinite(tonicHz) || tonicHz < 8 || tonicHz > 24000) throw new Error('主音频率须在 8–24000 Hz 之间')
      settings.referenceHz = tonicHz
      if (scaleTonicHzTouched) delete settings.keyboardMapping
    } else if (scaleTonicHzTouched || !settings.keyboardMapping) {
      delete settings.referenceHz
      if (scaleTonicHzTouched) delete settings.keyboardMapping
    }
  }
  if (system === 'well' || system === 'regular') {
    delete settings.periodRatio
    delete settings.periodCents
  }
  const samePreset = system === project.tuningSystem
    && (system !== 'well' || wellPreset === project.wellPreset)
    && (system !== 'regular' || regularTemperament.preset === project.regularTemperament?.preset)
  return normalizeTuningDefinition({
    ...settings, version: 1, name: samePreset ? project.tuningName : undefined, tonic, system, mode, edo,
    harmonizeRatiosToEdo, intervals, pitchNames: scalePresetNames, jiPreset,
    wellPreset, regularTemperament, pitchRatios: system === 'preset' && !jiPreset ? project.pitchRatios : undefined
  })
}

function commitTuningChange(message?: string): void {
  renderAll()
  commit(message)
  if ($('#overview-play').classList.contains('playing')) void playFromCurrentPosition()
}

function applyScaleForm(): void {
  try { const definition = tuningDefinitionFromForm(); checkpoint(); applyTuningDefinition(project, definition); closePopups(); commitTuningChange('调律表已应用') }
  catch (error) { toast(error instanceof Error ? error.message : '调律表无效', true) }
}

type TuningFileFormat = 'jituning' | 'scl' | 'kbm' | 'tun'

async function exportTuning(): Promise<void> {
  try {
    const definition = tuningDefinitionFromForm()
    const systemNames: Record<TuningSystem, string> = {
      preset: definition.jiPreset ? JI_PRESET_NAMES[definition.jiPreset] : 'Custom JI',
      ratio: 'Custom JI',
      well: WELL_TEMPERAMENT_NAMES[definition.wellPreset ?? 'werckmeister-iii'],
      regular: REGULAR_TEMPERAMENT_NAMES[definition.regularTemperament?.preset ?? 'quarter-comma'],
      edo: definition.edo + '-EDO',
      cents: 'Free Cents'
    }
    const systemName = systemNames[definition.system]
    const name = definition.name || systemName
    const format = ($('#scale-export-format') as HTMLSelectElement).value as TuningFileFormat
    const tuning = tuningDefinitionSource(definition, definition.pitchRatios ?? project.pitchRatios)
    const text = format === 'scl' ? exportScl(tuning, name) : format === 'kbm' ? exportKbm(tuning)
      : format === 'tun' ? exportTun(tuning, name)
        : JSON.stringify({ ...definition, name: definition.name || pitchNameForOffset(definition.tonic, 0) + ' ' + systemName }, null, 2)
    if (window.desktop) {
      const result = await window.desktop.saveTuning({ name, format, text })
      if (!result) return
    } else {
      downloadBlob(new Blob([text], { type: format === 'jituning' ? 'application/json' : 'text/plain' }), name + '.' + format)
    }
    toast('调律表已导出')
  } catch (error) { toast(error instanceof Error ? error.message : '调律表无效', true) }
}

async function pickBrowserFiles(accept: string, multiple = false): Promise<File[]> {
  const input = $('#fallback-file') as HTMLInputElement
  input.accept = accept
  input.multiple = multiple
  input.value = ''
  try {
    return await new Promise<File[]>(resolve => {
      input.onchange = () => resolve(Array.from(input.files ?? []))
      input.oncancel = () => resolve([])
      input.click()
    })
  } finally {
    input.onchange = null
    input.oncancel = null
    input.multiple = false
  }
}

async function importTuning(): Promise<void> {
  try {
    let files: Array<{ name: string; text: string }>
    if (window.desktop) {
      const file = await window.desktop.openTuning()
      if (!file) return
      files = [file, ...(file.companions ?? [])].map(item => ({ name: item.name ?? item.path, text: item.text ?? '' }))
    } else {
      const picked = await pickBrowserFiles('.jituning,.json,.scl,.kbm,.tun', true)
      files = await Promise.all(picked.map(async file => ({ name: file.name, text: await file.text() })))
    }
    if (!files.length) return
    const scl = files.find(file => /\.scl$/i.test(file.name)), kbm = files.find(file => /\.kbm$/i.test(file.name))
    if (files.length > 1 && (files.length !== 2 || !scl || !kbm)) throw new Error('请选择一个调律文件，或同时选择一组 SCL 和 KBM')
    const [file] = files
    let definition = scl ? parseScl(scl.text) : kbm ? tuningDefinitionFromForm()
      : /\.tun$/i.test(file.name) ? parseTun(file.text) : normalizeTuningDefinition(JSON.parse(file.text))
    if (kbm) definition = normalizeTuningDefinition({ ...definition, ...parseKbm(kbm.text) })
    checkpoint(); applyTuningDefinition(project, definition); renderScaleMenu(); commitTuningChange('已导入调律表' + (definition.name ? '：' + definition.name : ''))
  } catch (error) { toast('调律表导入失败：' + (error instanceof Error ? error.message : '文件无效'), true) }
}

function setDefaultTuning(): void {
  try {
    const definition = tuningDefinitionFromForm()
    checkpoint(); applyTuningDefinition(project, definition); commitTuningChange()
    if (store.writeSetting(DEFAULT_TUNING_KEY, JSON.stringify(definition))) toast('已应用并设为新工程默认调律表')
  } catch (error) { toast(error instanceof Error ? error.message : '调律表无效', true) }
}

async function saveProject(): Promise<void> {
  try {
    project.name = $('#project-name').value.trim() || '未命名工程'
    if (window.desktop) { const result = await window.desktop.saveProject({ path: projectPath, name: project.name, text: serialize() }); if (!result) return; projectPath = result.path }
    else { const blob = new Blob([serialize()], { type: 'application/json' }), url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = `${project.name}.jidaw`; link.click(); URL.revokeObjectURL(url) }
    store.dirty = false; document.title = `${project.name} — 纯律和音图 DAW`; toast('工程已保存')
  } catch (error) { toast(error instanceof Error ? error.message : '保存失败', true) }
}
async function openProject(): Promise<void> {
  try {
    let text = '', path: string | undefined
    if (window.desktop) { const file = await window.desktop.openProject(); if (!file?.text) return; text = file.text; path = file.path }
    else {
      const input = $('#fallback-file') as HTMLInputElement; input.accept = '.jidaw,.json'; input.value = ''
      const file = await new Promise<File | null>(resolve => { input.onchange = () => resolve(input.files?.[0] ?? null); input.click() }); if (!file) return; text = await file.text()
    }
    const opened = deserializeProject(text)
    for (const track of opened.tracks) {
      if (track.instrument.kind === 'sf2') track.instrument.missing = true
      for (const clip of track.audioClips) clip.missing = true
    }
    audio.stop(); replaceProject(opened); projectPath = path; activeTrackId = project.tracks[0].id; selectOnly(null); currentBeat = 0
    renderAll(); await Promise.all([restoreFonts(), restoreAudioClips()]); document.title = `${project.name} — 纯律和音图 DAW`; toast('工程已打开')
  } catch (error) { toast(`打开失败：${error instanceof Error ? error.message : '文件无效'}`, true) }
}

async function importScore(): Promise<void> {
  try {
    if (store.dirty && !await confirmAction('导入乐谱', '导入乐谱将替换当前工程。')) return
    let bytes: Uint8Array, fileName: string
    if (window.desktop) {
      const file = await window.desktop.openMidi()
      if (!file?.bytes) return
      bytes = toBytes(file.bytes); fileName = file.name || file.path
    } else {
      const [file] = await pickBrowserFiles('.mid,.midi,.musicxml,.xml,audio/midi,application/vnd.recordare.musicxml+xml')
      if (!file) return
      bytes = new Uint8Array(await file.arrayBuffer()); fileName = file.name
    }
    const xml = /\.(musicxml|xml)$/i.test(fileName)
    const score = xml ? parseMusicXml(decodeMusicXml(bytes)) : null
    const midi = score ? null : parseMidi(bytes)
    const tracks = score?.tracks ?? midiImportTracks(midi!)
    if (!tracks.length) throw new Error('文件中没有可导入的轨道')
    const imported = makeProject()
    const tuning = projectTuningDefinition(project)
    applyTuningDefinition(imported, { ...tuning, harmonizeRatiosToEdo: false })
    imported.name = score?.name || fileName.replace(/\.(mid|midi|musicxml|xml)$/i, '') || '乐谱工程'
    imported.bpm = score?.bpm ?? midi!.bpm
    imported.signature = sanitizeSignature(score?.signature ?? midi?.signature)
    imported.tracks = tracks
    imported.bars = projectBarsForContent(imported, score?.bars ?? 0)
    checkpoint()
    audio.stop(); replaceProject(imported, true); projectPath = undefined; activeTrackId = project.tracks[0].id; selectOnly(null); currentBeat = 0; currentNoteDuration = 1; currentNoteVelocity = .8
    renderAll(); commit('已导入 ' + tracks.length + ' 条 ' + (xml ? 'MusicXML' : 'MIDI') + ' 轨道'); await restoreFonts()
  } catch (error) { toast('乐谱导入失败：' + (error instanceof Error ? error.message : '文件无效'), true) }
}

function decodeMusicXml(bytes: Uint8Array): string {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) return new TextDecoder('utf-16le').decode(bytes)
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) return new TextDecoder('utf-16be').decode(bytes)
  return new TextDecoder().decode(bytes)
}

async function exportMusicXmlFile(): Promise<void> {
  try {
    const name = project.name || '未命名工程', text = exportMusicXml(projectForScoreExport())
    if (window.desktop?.saveMusicXml) {
      const result = await window.desktop.saveMusicXml({ name, text })
      if (!result) return
    } else {
      downloadBlob(new Blob([text], { type: 'application/vnd.recordare.musicxml+xml' }), name + '.musicxml')
    }
    toast('MusicXML 已导出')
  } catch (error) { toast('MusicXML 导出失败：' + (error instanceof Error ? error.message : '未知错误'), true) }
}

function trackCodeDialog(): HTMLDialogElement { return $('#track-code-dialog') as HTMLDialogElement }

async function openTrackCodeExport(track: Track): Promise<void> {
  try {
    const code = await encodeTrackCode(project, track)
    $('#track-code-title').textContent = `轨道码 · ${track.name}`
    const field = $('#track-code-value') as HTMLTextAreaElement
    field.value = code; field.readOnly = true
    $('#track-code-import').classList.add('hidden'); $('#track-code-copy').classList.remove('hidden')
    const dialog = trackCodeDialog(); if (!dialog.open) dialog.showModal()
    field.select()
  } catch (error) { toast(`轨道码生成失败：${error instanceof Error ? error.message : '未知错误'}`, true) }
}

function openTrackCodeImport(): void {
  $('#track-code-title').textContent = '导入轨道码'
  const field = $('#track-code-value') as HTMLTextAreaElement
  field.value = ''; field.readOnly = false
  $('#track-code-import').classList.remove('hidden'); $('#track-code-copy').classList.add('hidden')
  const dialog = trackCodeDialog(); if (!dialog.open) dialog.showModal()
  requestAnimationFrame(() => field.focus())
}

function projectFromTrackCode(payload: TrackCodePayload): JiProject {
  const base = makeProject(), context = payload.context || base
  const source = payload.track
  const rawTrack: Track = {
    id: uid('track'), type: source.type === 'drum' ? 'drum' : 'instrument', name: source.name, color: source.color, volume: source.volume, pan: source.pan,
    muted: false, solo: false, height: 78, instrument: source.instrument, eq: source.eq, reverb: source.reverb, drumVolumes: source.drumVolumes,
    notes: source.notes, annotations: source.annotations || [], audioClips: []
  }
  return sanitizeProject({
    ...base, ...sanitizeTuningSettings(context), jiPreset: context.jiPreset, name: source.name || '轨道码', bpm: context.bpm, signature: context.signature,
    snap: context.snap, bars: context.bars, swingEnabled: context.swingEnabled, swingAmount: context.swingAmount,
    ...(context.swingDivision === 'sixteenth' ? { swingDivision: 'sixteenth' as const } : {}), pitchRatios: context.pitchRatios,
    pitchMode: context.pitchMode, pitchTonic: context.pitchTonic, tuningSystem: context.tuningSystem,
    tuningEdo: context.tuningEdo, harmonizeRatiosToEdo: context.harmonizeRatiosToEdo,
    tuningIntervals: context.tuningIntervals, pitchNames: context.pitchNames,
    ...(context.scaleDefinitions !== undefined ? { scaleDefinitions: context.scaleDefinitions } : {}),
    tracks: [rawTrack]
  })
}

async function importTrackCode(): Promise<void> {
  const code = ($('#track-code-value') as HTMLTextAreaElement).value.trim()
  if (!code) return toast('请粘贴轨道码', true)
  try {
    const payload = await decodeTrackCode(code)
    if (store.dirty && !await confirmAction('导入轨道码', '导入轨道码将替换当前工程。')) return
    audio.stop(); replaceProject(projectFromTrackCode(payload))
    projectPath = undefined; activeTrackId = project.tracks[0].id; selectOnly(null); currentBeat = 0; currentNoteDuration = 1; currentNoteVelocity = .8
    trackCodeDialog().close(); renderAll(); void restoreFonts(); commit('轨道码已导入')
  } catch (error) { toast(`轨道码导入失败：${error instanceof Error ? error.message : '内容无效'}`, true) }
}

async function copyTrackCode(): Promise<void> {
  const field = $('#track-code-value') as HTMLTextAreaElement
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(field.value)
    else { field.select(); document.execCommand('copy') }
    toast('轨道码已复制')
  } catch { field.select(); document.execCommand('copy'); toast('轨道码已复制') }
}

function toast(message: string, error = false): void {
  const element = $('#toast'); element.textContent = message; element.style.borderColor = error ? '#b14a60' : '#ffffff25'; element.classList.add('show')
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => element.classList.remove('show'), 2500)
}
function confirmAction(title: string, message: string): Promise<boolean> {
  const dialog = $('#confirm-dialog') as unknown as HTMLDialogElement; $('#confirm-title').textContent = title; $('#confirm-message').textContent = message; dialog.showModal()
  return new Promise(resolve => {
    const finish = (value: boolean) => { dialog.close(); $('#confirm-ok').onclick = null; $('#confirm-cancel').onclick = null; resolve(value) }
    $('#confirm-ok').onclick = () => finish(true); $('#confirm-cancel').onclick = () => finish(false)
  })
}

let cancelPointerGesture: (() => void) | undefined
function trackPointerGesture(start: PointerEvent, move: (event: PointerEvent) => void, up: (event: PointerEvent) => void, onCancel: () => void): void {
  cancelPointerGesture?.()
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const cleanup = () => { controller.abort(); cancelPointerGesture = undefined }
  const cancel = () => { cleanup(); onCancel() }
  cancelPointerGesture = cancel
  document.addEventListener('pointermove', event => { if (event.pointerId === start.pointerId) move(event) }, options)
  document.addEventListener('pointerup', event => {
    if (event.pointerId !== start.pointerId) return
    cleanup(); up(event)
  }, options)
  document.addEventListener('pointercancel', event => { if (event.pointerId === start.pointerId) cancel() }, options)
  window.addEventListener('blur', cancel, options)
}

// 多轨入口交互
trackRows.addEventListener('click', async event => {
  const target = event.target as HTMLElement, row = target.closest<HTMLElement>('[data-track-id]'); if (!row) return
  const track = project.tracks.find(item => item.id === row.dataset.trackId); if (!track) return
  activeTrackId = track.id; const action = target.closest<HTMLElement>('[data-action]')?.dataset.action
  if (action === 'mixer') { openMixer(track.id); return }
  if (action === 'resize' || action === 'instrument' || action === 'name' || action === 'volume' || action === 'color') return
  if (action === 'export') { await openTrackCodeExport(track); return }
  if (action === 'mute' || action === 'solo') { checkpoint(); track[action === 'mute' ? 'muted' : 'solo'] = !track[action === 'mute' ? 'muted' : 'solo']; renderAll(); commit(); return }
  if (action === 'remove') {
    if (project.tracks.length === 1) return toast('至少保留一条轨道', true)
    if ((track.notes.length || track.audioClips.length) && !await confirmAction('删除轨道', `“${track.name}”中的内容也会删除。`)) return
    checkpoint(); project.tracks = project.tracks.filter(item => item.id !== track.id); activeTrackId = project.tracks[0].id; audio.retainAudioClips([...project.tracks, ...importingAudioTracks]); renderAll(); commit(); return
  }
  if (studioMixer.isOpen()) { mixerSelectedTrackId = track.id; renderMixer() }
  renderOverview(); aiDrawer?.refreshContext()
})
trackRows.addEventListener('pointerdown', event => {
  const target = event.target as HTMLElement, action = target.closest<HTMLElement>('[data-action]')?.dataset.action
  if (action === 'volume') { checkpoint(); return }
  if (action !== 'resize') return
  const row = target.closest<HTMLElement>('[data-track-id]'), track = project.tracks.find(item => item.id === row?.dataset.trackId); if (!track) return
  event.preventDefault(); event.stopPropagation(); const startY = event.clientY, startHeight = track.height; let moved = false
  const move = (moveEvent: PointerEvent) => {
    if (!moved) {
      if (Math.abs(moveEvent.clientY - startY) <= 2) return
      checkpoint(); moved = true
    }
    track.height = clamp(56, startHeight + moveEvent.clientY - startY, 280); renderOverview()
  }
  const finish = () => { if (moved) commit() }
  trackPointerGesture(event, move, finish, finish)
})
trackRows.addEventListener('keydown', event => {
  if ((event.target as HTMLElement).matches('[data-action="volume"]') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) checkpoint()
})
trackRows.addEventListener('input', event => {
  const input = event.target as HTMLInputElement, row = input.closest<HTMLElement>('[data-track-id]'), track = project.tracks.find(item => item.id === row?.dataset.trackId); if (!track) return
  if (input.dataset.action === 'volume') { track.volume = Number(input.value); audio.syncTracks(project.tracks, project.bpm, masterSettings(project)); commit(); return }
  if (input.dataset.action === 'color' && /^#[0-9a-f]{6}$/i.test(input.value)) {
    if (trackColorDraftTrackId !== track.id) { checkpoint(); trackColorDraftTrackId = track.id }
    track.color = input.value
    globalDisplayTrack = undefined
    row?.style.setProperty('--track-color', track.color)
    const lane = overviewLanes.querySelector<HTMLElement>(`.overview-lane[data-track-id="${CSS.escape(track.id)}"]`)
    if (lane) lane.querySelectorAll<HTMLElement>('.overview-note,.overview-audio-clip').forEach(el => {
      const note = track.notes.find(item => item.id === el.dataset.noteId)
      if (!note?.color) el.style.setProperty('--note-color', track.color)
    })
    if (studioMixer.isOpen()) renderMixer()
  }
})
trackRows.addEventListener('change', async event => {
  const input = event.target as HTMLInputElement | HTMLSelectElement, row = input.closest<HTMLElement>('[data-track-id]'), track = project.tracks.find(item => item.id === row?.dataset.trackId); if (!track) return
  if (input.dataset.action === 'color' && /^#[0-9a-f]{6}$/i.test(input.value)) {
    if (trackColorDraftTrackId !== track.id) checkpoint()
    trackColorDraftTrackId = null
    track.color = input.value
    renderAll(); commit('轨道颜色已更新'); return
  }
  if (input.dataset.action === 'name') { checkpoint(); track.name = input.value.trim() || track.name; commit(); renderOverview(); aiDrawer?.refreshContext(); return }
  if (input.dataset.action !== 'instrument') return
  activeTrackId = track.id
  if (input.value.startsWith('bundled:')) { const id = input.value.slice(8) as BundledSoundfontId; if (Object.hasOwn(BUNDLED_SOUNDFONTS, id)) await chooseBundledSf2(track, id); return }
  if (track.type === 'drum' && DRUM_KITS.some(kit => kit.id === input.value)) {
    const kit = drumKit(input.value)
    checkpoint()
    for (const note of track.notes) note.drumId = drumVoiceFromMidi(drumVoiceForNote(track, note).midi).id
    track.instrument = { kind: 'synth', synthId: kit.id, name: kit.name, programIndex: 0 }
    renderAll(); commit(`已切换为${kit.name}`); return
  }
  if (input.value === 'sf2-import') { await chooseSf2(track); renderOverview(); return }
  if (input.value.startsWith('sf2-program:')) {
    if (track.instrument.kind !== 'sf2' || !audio.hasFont(track.id)) return renderOverview()
    const index = Number(input.value.split(':')[1]), program = audio.getPrograms(track.id)[index]; if (!program) return renderOverview()
    checkpoint(); applySf2Program(track, index)
    renderAll(); commit(`已切换为 ${program.name || `SF2 音色 ${index + 1}`}`); return
  }
  checkpoint()
  if (input.value.startsWith('synth:')) {
    const definition = synthPreset(input.value.slice(6))
    track.instrument = { kind: 'synth', synthId: definition.id, name: definition.name, programIndex: 0 }
  }
  else {
    const definition = BUILTIN_INSTRUMENTS.find(item => item.id === input.value)
    if (!definition) return renderOverview()
    track.instrument = { kind: 'builtin', builtinId: definition.id, name: definition.name, programIndex: 0 }
  }
  renderAll(); commit(`已切换为${track.instrument.name}`)
})
overviewLanes.addEventListener('click', event => {
  const noteElement = (event.target as HTMLElement).closest<HTMLElement>('[data-note-id]'), lane = (event.target as HTMLElement).closest<HTMLElement>('[data-track-id]'); if (!lane) return
  const trackId = lane.dataset.trackId!
  const track = project.tracks.find(item => item.id === trackId)
  if (!track) return
  if (track.type === 'audio') { activeTrackId = track.id; selectOnly(null); renderOverview(); return }
  if ((event.ctrlKey || event.metaKey) && noteElement?.dataset.noteId) {
    if (activeTrackId !== trackId) selectOnly(null)
    activeTrackId = trackId
    const id = noteElement.dataset.noteId
    if (selectedNoteIds.has(id)) selectedNoteIds.delete(id); else selectedNoteIds.add(id)
    selectedNoteId = [...selectedNoteIds].at(-1) ?? null
    renderOverview(); aiDrawer?.refreshContext(); return
  }
  openPiano(trackId, noteElement?.dataset.noteId)
})
overviewScroll.addEventListener('scroll', () => { trackRows.scrollTop = overviewScroll.scrollTop; renderOverviewRuler() })
overviewRuler.addEventListener('pointerdown', event => {
  event.preventDefault(); event.stopPropagation(); const rect = overviewScroll.getBoundingClientRect()
  seekToBeat((event.clientX - rect.left + overviewScroll.scrollLeft) / overviewBeatWidth)
})
function zoomOverviewTimeline(event: WheelEvent): void {
  event.preventDefault()
  const rect = overviewScroll.getBoundingClientRect()
  const mouseX = event.clientX - rect.left
  const beatUnderMouse = (mouseX + overviewScroll.scrollLeft) / overviewBeatWidth
  const next = clamp(14, overviewBeatWidth * Math.exp(-event.deltaY * .0012), 140)
  if (Math.abs(next - overviewBeatWidth) < 1e-4) return
  overviewBeatWidth = next
  renderOverview()
  overviewScroll.scrollLeft = Math.max(0, beatUnderMouse * overviewBeatWidth - mouseX)
  updatePosition(currentBeat)
}
overviewRuler.addEventListener('wheel', zoomOverviewTimeline, { passive: false })
overviewScroll.addEventListener('wheel', event => {
  if (event.altKey || event.ctrlKey || event.metaKey) zoomOverviewTimeline(event)
}, { passive: false })
$('#add-track').addEventListener('click', async () => { const hasPc98 = await ensurePc98Available(); checkpoint(); const track = makeTrack(project.tracks.length); if (!hasPc98) applySlimFallbackToTrack(track, 0); project.tracks.push(track); activeTrackId = track.id; renderAll(); commit(); void restoreFonts() })
$('#add-drum-track').addEventListener('click', async () => { const hasPc98 = await ensurePc98Available(); checkpoint(); const track = makeDrumTrack(project.tracks.length); if (!hasPc98) applySlimFallbackToTrack(track, 0); project.tracks.push(track); activeTrackId = track.id; renderAll(); commit(hasPc98 ? '已建立 PC-98 鼓轨' : '已建立内置鼓轨'); void restoreFonts() })
$('#import-audio-track').addEventListener('click', importAudioTrack)

function makeDrumNote(track: Track, drumId: unknown, beat: number, velocity = currentNoteVelocity): JiNote {
  const voice = drumVoice(drumId)
  return {
    id: uid('note'), trackId: track.id, drumId: voice.id, beat,
    duration: Math.max(MIN_NOTE_DURATION, Math.min(currentNoteDuration, totalBeats() - beat)),
    frequency: 440 * 2 ** ((voice.midi - 69) / 12), velocity
  }
}
function addDrumAt(clientX: number, clientY: number): void {
  const track = activeTrack(), rect = pianoCanvas.getBoundingClientRect(), voice = drumVoiceAt(clientY)
  if (track.type !== 'drum' || !voice || clientX - rect.left < DRUM_PAD_WIDTH) return
  const beat = clamp(0, snap(worldBeat(clientX)), totalBeats() - MIN_NOTE_DURATION)
  checkpoint()
  const note = makeDrumNote(track, voice.id, beat)
  track.notes.push(note); selectOnly(note.id); void auditionNote(track, note)
  renderPiano(); commit()
}
function handleDrumPad(event: PointerEvent): boolean {
  const target = event.target as HTMLElement
  if (target.closest('[data-drum-volume]')) { event.stopPropagation(); return true }
  const pad = target.closest<SVGGElement>('[data-drum-pad]')
  if (!pad?.dataset.drumPad) return false
  event.preventDefault(); event.stopPropagation()
  void auditionNote(activeTrack(), makeDrumNote(activeTrack(), pad.dataset.drumPad, 0, .92))
  return true
}

// 钢琴窗：点击添加、拖动编辑、拖动空白平移、滚轮缩放
pianoCanvas.addEventListener('pointerdown', event => {
  if (event.button !== 0) return
  cancelPointerGesture?.()
  const annotationElement = (event.target as HTMLElement).closest<HTMLElement>('[data-annotation-id]')
  const noteElement = (event.target as HTMLElement).closest<SVGGElement>('[data-note-id]')
  if (annotationElement) {
    event.stopPropagation()
    if (effectiveTool() === 'text') {
      const annotationId = annotationElement.dataset.annotationId || null
      if (annotationId !== editingAnnotationId) { event.preventDefault(); openInlineAnnotationEditor(annotationId, event.clientX, event.clientY) }
    } else event.preventDefault()
    return
  }
  if (globalPianoMode) {
    event.preventDefault(); event.stopPropagation()
    const startX = event.clientX, startY = event.clientY, originalX = view.offsetX, originalY = view.offsetY
    let panning = false
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY
      if (Math.abs(dx) + Math.abs(dy) > 4) panning = true
      if (panning) { pianoCanvas.classList.add('panning'); view.offsetX = originalX + dx; view.offsetY = originalY + dy; pianoFrameRender() }
    }
    const up = (upEvent: PointerEvent) => {
      pianoCanvas.classList.remove('panning')
      if (!panning) openInlineAnnotationEditor(null, upEvent.clientX, upEvent.clientY)
    }
    trackPointerGesture(event, move, up, () => pianoCanvas.classList.remove('panning'))
    return
  }
  if (activeTrack().type === 'drum' && handleDrumPad(event)) return
  const defineLabel = !editingScaleId ? (event.target as HTMLElement).closest<SVGElement>('.scale-define-label[data-define-id]') : null
  if (defineLabel?.dataset.defineId && effectiveTool() !== 'define' && effectiveTool() !== 'text') {
    event.preventDefault(); event.stopPropagation()
    const id = defineLabel.dataset.defineId
    if (effectiveTool() === 'select') {
      if (selectedScaleIds.has(id)) selectedScaleIds.delete(id); else selectedScaleIds.add(id)
      renderPiano(); return
    }
    if (!selectedScaleIds.has(id)) selectScaleOnly(id)
    renderPiano()
    const movingDefs = effectiveAllDefinitions(project).filter(item => selectedScaleIds.has(item.id))
    const originalBeats = new Map(movingDefs.map(item => [item.id, definitionStartBeat(item, project)]))
    const originalOffsetsY = new Map(movingDefs.map(item => [item.id, item.labelOffsetY ?? 0]))
    const startX = event.clientX, startY = event.clientY
    let moved = false, saved = false
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true
      if (!moved) return
      const rawBeatDelta = dx / (48 * view.scaleX)
      const snappedDelta = project.snap ? Math.round(rawBeatDelta / project.snap) * project.snap : rawBeatDelta
      const minOriginal = Math.min(...originalBeats.values())
      const clampedBeatDelta = Math.max(-minOriginal, Math.round(snappedDelta * 1e6) / 1e6)
      if (!saved && (clampedBeatDelta !== 0 || Math.abs(dy) >= 2)) { checkpoint(); saved = true }
      if (!saved) return
      for (const item of movingDefs) {
        const nextBeat = Math.max(0, Math.round((originalBeats.get(item.id)! + clampedBeatDelta) * 1e6) / 1e6)
        item.beat = nextBeat
        item.bar = barInfoAtBeat(project, nextBeat).bar
        const nextOffsetY = Math.round((originalOffsetsY.get(item.id)! + dy) * 10) / 10
        if (Math.abs(nextOffsetY) > 0.5) item.labelOffsetY = nextOffsetY
        else delete item.labelOffsetY
      }
      pianoFrameRender()
    }
    const up = () => {
      if (!saved) return
      const movedIds = new Set(movingDefs.map(item => item.id))
      const occupied = new Set(movingDefs.map(item => `${item.kind}:${Math.round(definitionStartBeat(item, project) * 1e6)}`))
      project.scaleDefinitions = (project.scaleDefinitions ?? [])
        .filter(item => movedIds.has(item.id) || !occupied.has(`${item.kind}:${Math.round(definitionStartBeat(item, project) * 1e6)}`))
        .sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
      project.bars = projectBarsForContent(project)
      renderAll(); commit()
    }
    trackPointerGesture(event, move, up, () => { if (saved) { renderAll(); commit() } })
    return
  }
  if (effectiveTool() === 'text') { event.preventDefault(); event.stopPropagation(); openInlineAnnotationEditor(null, event.clientX, event.clientY); return }
  if (effectiveTool() === 'define') {
    event.preventDefault(); event.stopPropagation()
    const defineElement = (event.target as HTMLElement).closest<SVGElement>('[data-define-id]')
    const startX = event.clientX, startY = event.clientY, originalX = view.offsetX, originalY = view.offsetY
    let panning = false
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY
      if (Math.abs(dx) + Math.abs(dy) > 4) panning = true
      if (panning) { pianoCanvas.classList.add('panning'); view.offsetX = originalX + dx; view.offsetY = originalY + dy; pianoFrameRender() }
    }
    const up = (upEvent: PointerEvent) => {
      pianoCanvas.classList.remove('panning')
      if (panning) return
      if (defineElement?.dataset.defineId) { openDefineEditor(defineElement.dataset.defineId); return }
      const clickedBeat = Math.max(0, worldBeat(upEvent.clientX))
      createOrOpenScaleEditorAtBeat(clickedBeat)
    }
    trackPointerGesture(event, move, up, () => pianoCanvas.classList.remove('panning'))
    return
  }
  if (effectiveTool() === 'select') {
    event.preventDefault(); event.stopPropagation()
    const rect = pianoCanvas.getBoundingClientRect(), startX = event.clientX - rect.left, startY = event.clientY - rect.top
    let moved = false
    selectionBox = { x1: startX, y1: startY, x2: startX, y2: startY }
    const move = (moveEvent: PointerEvent) => {
      const x = moveEvent.clientX - rect.left, y = moveEvent.clientY - rect.top
      if (Math.abs(x - startX) + Math.abs(y - startY) > 3) moved = true
      selectionBox = { x1: startX, y1: startY, x2: x, y2: y }; pianoFrameRender()
    }
    const up = (upEvent: PointerEvent) => {
      const x = upEvent.clientX - rect.left, y = upEvent.clientY - rect.top
      if (moved) {
        const left = Math.min(startX, x), right = Math.max(startX, x), top = Math.min(startY, y), bottom = Math.max(startY, y)
        const selectionTrack = activeTrack(), frequencyOf = createEffectiveNoteFrequency(selectionTrack, project, viewportIndex(selectionTrack).relationships.byId)
        const pixelsPerBeat = 48 * view.scaleX
        const voices = selectionTrack.type === 'drum' ? drumVoices(selectionTrack) : []
        const hits = visibleNotes(selectionTrack, (left - view.offsetX) / pixelsPerBeat, (right - view.offsetX) / pixelsPerBeat).filter(note => {
          const y = selectionTrack.type === 'drum' ? drumRowY(drumVoiceForNote(selectionTrack, note).id, voices) : screenY(frequencyOf(note))
          return y >= top && y <= bottom && screenX(note.beat + note.duration) >= left && screenX(note.beat) <= right
        }).map(note => note.id)
        for (const id of hits) selectedNoteIds.add(id)
        selectedNoteId = hits.at(-1) ?? selectedNoteId
        if (!editingScaleId && selectionTrack.type !== 'drum') {
          for (const label of pianoSvg.querySelectorAll<SVGTextElement>('.scale-define-label[data-define-id]')) {
            const box = label.getBoundingClientRect()
            const lx1 = box.left - rect.left, lx2 = box.right - rect.left
            const ly1 = box.top - rect.top, ly2 = box.bottom - rect.top
            if (lx2 >= left && lx1 <= right && ly2 >= top && ly1 <= bottom) {
              selectedScaleIds.add(label.dataset.defineId!)
            }
          }
        }
      } else if (noteElement?.dataset.noteId) {
        const id = noteElement.dataset.noteId
        selectedNoteIds.add(id); selectedNoteId = id
        const picked = activeTrack().notes.find(item => item.id === id)
        if (picked) currentNoteVelocity = clamp(.05, picked.velocity, 1)
      }
      selectionBox = null; renderPiano(); aiDrawer?.refreshContext(); toolsWindow?.refreshContext()
    }
    trackPointerGesture(event, move, up, () => { selectionBox = null; renderPiano() }); return
  }
  if (noteElement && (!editingScaleId || isEditingScaleLattice())) {
    event.preventDefault(); event.stopPropagation(); const track = activeTrack(), note = track.notes.find(item => item.id === noteElement.dataset.noteId); if (!note) return
    if (isEditingScaleLattice()) { showNoteMenu(note.id, event.clientX, event.clientY); return }
    if (selectedNoteIds.has(note.id)) selectedNoteId = note.id
    else selectOnly(note.id)
    renderPiano()
    const startX = event.clientX, startY = event.clientY, originalBeat = note.beat, originalDuration = note.duration
    const lineStart = screenX(note.beat), lineEnd = screenX(note.beat + note.duration)
    const pointerX = event.clientX - pianoCanvas.getBoundingClientRect().left
    const mode = Math.abs(pointerX - lineStart) <= Math.min(12, (lineEnd - lineStart) / 3) ? 'head' : Math.abs(pointerX - lineEnd) <= Math.min(12, (lineEnd - lineStart) / 3) ? 'tail' : 'body'
    const selectedNotes = track.notes.filter(item => selectedNoteIds.has(item.id))
    const selectedIds = new Set(selectedNotes.map(item => item.id)), timeIds = new Set(selectedIds)
    const noteIndex = viewportIndex(track).relationships
    if (track.type !== 'drum') for (const child of ratioDescendants(noteIndex, selectedIds)) timeIds.add(child.id)
    const timeNotes = track.notes.filter(item => timeIds.has(item.id))
    const drumRows = track.type === 'drum' ? drumVoices(track) : []
    const drumRowsById = new Map(drumRows.map((voice, index) => [voice.id, index]))
    const originalDrumRows = selectedNotes.map(item => drumRowsById.get(drumVoiceForNote(track, item).id) ?? 0)
    const originalStates = new Map(timeNotes.map(item => [item.id, { beat: item.beat, duration: item.duration, frequency: item.frequency, drumId: item.drumId }]))
    const pitchRoots = selectedNotes.filter(item => !item.parentId)
    const shifted = $('#shift-mode').checked ? track.notes.filter(item => item.beat > originalBeat && !timeIds.has(item.id)) : []
    const shiftedBeats = new Map(shifted.map(item => [item.id, item.beat])); let moved = false, saved = false
    const editedNotes = new Set([...timeNotes, ...shifted])
    const finishDrag = () => { movingNotes = undefined; viewportIndexes.delete(track) }
    const endBeat = totalBeats()
    let minimum = -Infinity, maximum = Infinity
    for (const [id, { beat, duration }] of originalStates) {
      const selected = selectedIds.has(id)
      if (mode === 'tail') {
        if (!selected) continue
        minimum = Math.max(minimum, MIN_NOTE_DURATION - duration)
        maximum = Math.min(maximum, endBeat - beat - duration)
      } else {
        minimum = Math.max(minimum, -beat)
        maximum = Math.min(maximum, mode === 'head' && selected ? duration - MIN_NOTE_DURATION : endBeat - beat - duration)
      }
    }
    for (const item of shifted) {
      const beat = shiftedBeats.get(item.id)!
      minimum = Math.max(minimum, -beat)
      maximum = Math.min(maximum, endBeat - beat - item.duration)
    }
    let appliedDelta = 0
    const applyHorizontalDelta = (requestedDelta: number) => {
      appliedDelta = clamp(minimum, requestedDelta, Math.max(minimum, maximum))
      if (mode === 'tail') for (const item of selectedNotes) item.duration = originalStates.get(item.id)!.duration + appliedDelta
      else if (mode === 'head') for (const item of timeNotes) {
        const original = originalStates.get(item.id)!
        item.beat = original.beat + appliedDelta
        if (selectedIds.has(item.id)) item.duration = original.duration - appliedDelta
      }
      else for (const item of timeNotes) item.beat = originalStates.get(item.id)!.beat + appliedDelta
      for (const item of shifted) item.beat = (shiftedBeats.get(item.id) ?? item.beat) + appliedDelta
    }
    const move = (moveEvent: PointerEvent) => {
      const dxBeats = (moveEvent.clientX - startX) / (48 * view.scaleX), dyWorld = (moveEvent.clientY - startY) / view.scaleY
      if (Math.abs(moveEvent.clientX - startX) + Math.abs(moveEvent.clientY - startY) > 3) moved = true
      if (!moved) return
      if (!saved) { checkpoint(); movingNotes = { track, notes: editedNotes }; saved = true }
      applyHorizontalDelta(dxBeats)
      if (mode === 'body' && track.type === 'drum') {
        const delta = clamp(-Math.min(...originalDrumRows), Math.round(dyWorld / DRUM_ROW_HEIGHT), drumRows.length - 1 - Math.max(...originalDrumRows))
        selectedNotes.forEach((item, index) => {
          item.drumId = delta ? drumRows[originalDrumRows[index] + delta].id : originalStates.get(item.id)!.drumId
        })
      }
      else if (mode === 'body') {
        for (const root of pitchRoots) {
          const original = originalStates.get(root.id)!
          root.frequency = clamp(8, yToHz(hzToY(original.frequency) + dyWorld), 24000)
        }
        recalculateRatioDescendants(noteIndex, pitchRoots.map(root => root.id))
      }
      pianoFrameRender()
    }
    const up = (upEvent: PointerEvent) => {
      if (!moved) return showNoteMenu(note.id, upEvent.clientX, upEvent.clientY)
      const snappedDelta = mode === 'tail'
        ? Math.max(project.snap || MIN_NOTE_DURATION, snap(originalDuration + appliedDelta)) - originalDuration
        : snap(originalBeat + appliedDelta) - originalBeat
      applyHorizontalDelta(snappedDelta)
      if (mode === 'body' && track.type !== 'drum') {
        for (const root of pitchRoots) {
          if (root.edoPitchOverride && root.frequency === originalStates.get(root.id)!.frequency) continue
          root.frequency = snapFrequency(root.frequency, root.beat)
          delete root.edoPitchOverride
        }
        recalculateRatioDescendants(noteIndex, pitchRoots.map(root => root.id))
      }
      if (mode === 'tail' || mode === 'head') currentNoteDuration = note.duration
      finishDrag(); renderPiano(); commit()
    }
    trackPointerGesture(event, move, up, () => { if (saved) { finishDrag(); renderPiano(); commit() } }); return
  }
  const startX = event.clientX, startY = event.clientY, originalX = view.offsetX, originalY = view.offsetY; let panning = false
  const move = (moveEvent: PointerEvent) => {
    const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY
    if (Math.abs(dx) + Math.abs(dy) > 4) panning = true
    if (panning) { pianoCanvas.classList.add('panning'); view.offsetX = originalX + dx; view.offsetY = originalY + dy; pianoFrameRender() }
  }
  const up = (upEvent: PointerEvent) => {
    pianoCanvas.classList.remove('panning')
    if (!panning && !editingScaleId) { if (activeTrack().type === 'drum') addDrumAt(upEvent.clientX, upEvent.clientY); else addRootAt(upEvent.clientX, upEvent.clientY) }
  }
  trackPointerGesture(event, move, up, () => pianoCanvas.classList.remove('panning'))
})
pianoCanvas.addEventListener('dblclick', event => {
  if (globalPianoMode || editingScaleId || activeTrack().type === 'drum') return
  const target = (event.target as HTMLElement).closest<SVGElement>('[data-define-id]')
  if (!target?.dataset.defineId) return
  event.preventDefault(); event.stopPropagation()
  openDefineEditor(target.dataset.defineId)
})
function zoomPianoTimeline(clientX: number, deltaY: number): void {
  const rect = pianoCanvas.getBoundingClientRect(), x = clientX - rect.left
  const oldX = view.scaleX, nextX = clamp(.2, oldX * Math.exp(-deltaY * .001), 6)
  const worldX = (x - view.offsetX) / oldX
  view.scaleX = nextX
  view.offsetX = x - worldX * nextX
  pianoFrameRender()
}
pianoCanvas.addEventListener('wheel', event => {
  event.preventDefault(); finishInlineAnnotation(false); const rect = pianoCanvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top
  if (event.altKey) { zoomPianoTimeline(event.clientX, event.deltaY); return }
  if (activeTrack().type === 'drum' && !globalPianoMode && !event.ctrlKey && !event.metaKey) {
    const delta = event.deltaY * (event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? rect.height : 1)
    if (event.shiftKey) view.offsetX -= delta
    else view.offsetY = clamp(Math.min(58, rect.height - drumVoices(activeTrack()).length * DRUM_ROW_HEIGHT * view.scaleY - 24), view.offsetY - delta, 58)
    pianoFrameRender(); return
  }
  const factor = Math.exp(-event.deltaY * .001)
  if (event.shiftKey) {
    const oldY = view.scaleY, nextY = clamp(.45, oldY * factor, 2.6), worldY = (y - view.offsetY) / oldY
    view.scaleY = nextY; view.offsetY = y - worldY * nextY; pianoFrameRender(); return
  }
  const oldX = view.scaleX, oldY = view.scaleY
  const nextX = clamp(.2, oldX * factor, 6), nextY = clamp(.45, oldY * factor, 2.6)
  const worldX = (x - view.offsetX) / oldX, worldY = (y - view.offsetY) / oldY
  view.scaleX = nextX; view.scaleY = nextY
  view.offsetX = x - worldX * nextX; view.offsetY = y - worldY * nextY
  pianoFrameRender()
}, { passive: false })
pianoRuler.addEventListener('wheel', event => {
  event.preventDefault(); event.stopPropagation(); finishInlineAnnotation(false)
  zoomPianoTimeline(event.clientX, event.deltaY)
}, { passive: false })
pianoRuler.addEventListener('pointerdown', event => {
  event.preventDefault(); event.stopPropagation()
  if (effectiveTool() === 'define' && !editingScaleId && !globalPianoMode && activeTrack().type !== 'drum') {
    createOrOpenMeterEditorAtBeat(Math.max(0, worldBeat(event.clientX)))
    return
  }
  seekToBeat(worldBeat(event.clientX))
})

// 钢琴窗内联文本注释；仅在拖选文字后显示格式栏。
function syncInlineAnnotation(): void {
  const editor = annotationEditorElement(); if (!editor || !editingAnnotationId) return
  const found = findAnnotation(editingAnnotationId); if (!found) return
  found.annotation.html = editor.innerHTML; store.dirty = true
}
function updateAnnotationFormat(): void {
  const editor = annotationEditorElement(), selection = getSelection(), format = $('#annotation-format')
  if (!editor || !selection?.rangeCount || selection.isCollapsed || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) {
    if (annotationSelection && format.contains(document.activeElement)) return
    return hideAnnotationFormat()
  }
  const range = selection.getRangeAt(0), rect = range.getBoundingClientRect()
  if (!rect.width && !rect.height) return hideAnnotationFormat()
  annotationSelection = range.cloneRange(); format.classList.add('open')
  const width = format.offsetWidth || 190, height = format.offsetHeight || 38
  format.style.left = `${clamp(8, rect.left + rect.width / 2 - width / 2, Math.max(8, innerWidth - width - 8))}px`
  const below = rect.bottom + 8, above = rect.top - height - 8
  format.style.top = `${above >= 54 ? above : clamp(54, below, innerHeight - height - 70)}px`
}
function restoreAnnotationSelection(): void {
  const editor = annotationEditorElement(); if (!editor || !annotationSelection) return
  editor.focus(); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(annotationSelection)
}
pianoCanvas.addEventListener('input', event => {
  if (!(event.target as HTMLElement).closest('.piano-annotation[data-editing="true"]')) return
  syncInlineAnnotation(); updateAnnotationFormat()
})
pianoCanvas.addEventListener('keyup', event => {
  if (!(event.target as HTMLElement).closest('.piano-annotation[data-editing="true"]')) return
  if (event.key === 'Escape') { event.preventDefault(); finishInlineAnnotation(); return }
  updateAnnotationFormat()
})
pianoCanvas.addEventListener('mouseup', event => {
  if ((event.target as HTMLElement).closest('.piano-annotation[data-editing="true"]')) requestAnimationFrame(updateAnnotationFormat)
})
document.addEventListener('selectionchange', () => requestAnimationFrame(updateAnnotationFormat))
document.querySelectorAll<HTMLButtonElement>('#annotation-format [data-rich-command]').forEach(button => {
  button.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation() })
  button.addEventListener('click', event => {
    event.stopPropagation(); restoreAnnotationSelection(); document.execCommand(button.dataset.richCommand || '', false); syncInlineAnnotation(); updateAnnotationFormat()
  })
})
$('#annotation-color').addEventListener('pointerdown', event => event.stopPropagation())
$('#annotation-color').addEventListener('input', event => {
  event.stopPropagation(); restoreAnnotationSelection(); document.execCommand('foreColor', false, $('#annotation-color').value); syncInlineAnnotation(); updateAnnotationFormat()
})
document.addEventListener('pointerdown', event => {
  if (!editingAnnotationId) return
  const target = event.target as HTMLElement
  if (target.closest('#annotation-format,.piano-annotation[data-editing="true"]')) return
  finishInlineAnnotation()
})

// 音符菜单
function renderChordChoices(section: HTMLElement, limit = 5): void {
  section.innerHTML = `<div class="interval-caption second-caption">一键和弦</div><div class="ratio-quick">${[3, 5, 7, 11].map(value => `<button type="button" data-chord-limit="${value}" class="${value === limit ? 'selected' : ''}">${value}</button>`).join('')}</div><div class="ratio-preset-panel chord-presets open">${CHORD_PRESETS.filter(chord => chord.limit === limit).map(chord => `<button type="button" data-chord="${chord.id}"><strong>${chord.harmonics.join(':')}</strong><span>${chord.name}</span></button>`).join('')}</div>`
  section.dataset.limit = String(limit)
}
document.querySelectorAll<HTMLElement>('[data-chord-menu]').forEach(section => {
  renderChordChoices(section)
  section.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('button'); if (!button) return
    if (button.dataset.chordLimit) { renderChordChoices(section, Number(button.dataset.chordLimit)); requestAnimationFrame(repositionOpenNoteMenu); return }
    const chord = CHORD_PRESETS.find(item => item.id === button.dataset.chord), found = findNote(selectedNoteId)
    if (!chord || !found) return
    try {
      const notes = createChordNotes(found.note, found.track, chord, () => uid('note'))
      if (!notes.length) return toast('和弦音已存在')
      checkpoint(); found.track.notes.push(...notes)
      closePopups(); renderAll(); commit(`已添加${chord.name} · ${chord.harmonics.join(':')}`)
    } catch (error) { toast(error instanceof Error ? error.message : '无法添加和弦', true) }
  })
})
document.querySelectorAll('.audition-button').forEach(button => button.addEventListener('click', () => { const found = findNote(selectedNoteId); if (found) void auditionNote(found.track, found.note) }))
$('#piano-overlay').addEventListener('pointerdown', () => {
  if (document.activeElement === $('#root-hz')) commitFrequencyEdit('#root-hz')
  else if (document.activeElement === $('#note-hz')) commitFrequencyEdit('#note-hz')
  closePopups(true)
}); document.querySelectorAll('.close-popup').forEach(button => button.addEventListener('click', () => closePopups()))
$('#root-add-ratio').addEventListener('click', () => { const found = findNote(selectedNoteId); if (found) addRatioChild(found.note, found.track, '#root-numerator', '#root-denominator', '#root-direction') })
$('#root-move-ratio').addEventListener('click', () => moveSelectedByRatio('#root-move-numerator', '#root-move-denominator', '#root-move-direction'))
$('#note-move-ratio').addEventListener('click', () => moveSelectedByRatio('#note-move-numerator', '#note-move-denominator', '#note-move-direction'))
$('#note-extend-ratio').addEventListener('click', () => { const found = findNote(selectedNoteId); if (found) addRatioChild(found.note, found.track, '#extend-numerator', '#extend-denominator', '#extend-direction') })
const ratioTargetFields: Record<string, [string, string]> = {
  root: ['#root-numerator', '#root-denominator'], 'root-move': ['#root-move-numerator', '#root-move-denominator'],
  'note-move': ['#note-move-numerator', '#note-move-denominator'], 'note-add': ['#extend-numerator', '#extend-denominator']
}
function fillPresetRatio(target: string, ratio: string): void {
  const ids = ratioTargetFields[target]; if (!ids) return
  const [numerator, denominator] = ratio.split('/'); $(ids[0]).value = numerator; $(ids[1]).value = denominator
}
document.querySelectorAll<HTMLButtonElement>('.ratio-quick [data-prime]').forEach(button => button.addEventListener('click', () => {
  const group = button.closest<HTMLElement>('.ratio-quick')!, target = group.dataset.target || '', prime = Number(button.dataset.prime)
  document.querySelectorAll('.ratio-preset-panel:not(.chord-presets)').forEach(panel => panel.classList.remove('open'))
  group.querySelectorAll('button').forEach(item => item.classList.toggle('selected', item === button))
  const defaultRatio = PRIME_DEFAULT_RATIOS[prime]; if (defaultRatio) fillPresetRatio(target, defaultRatio)
  if (prime === 2) { requestAnimationFrame(repositionOpenNoteMenu); return }
  const panel = document.querySelector<HTMLElement>(`.ratio-preset-panel[data-for="${target}"]`); if (!panel) return
  panel.innerHTML = (INTERVAL_PRESETS[prime] || []).map(([ratio, name]) => `<button class="${ratio === defaultRatio ? 'selected' : ''}" data-preset-ratio="${ratio}"><strong>${ratio}</strong><span>${name}</span></button>`).join('')
  panel.classList.add('open'); requestAnimationFrame(repositionOpenNoteMenu)
  panel.querySelectorAll<HTMLButtonElement>('[data-preset-ratio]').forEach(preset => preset.addEventListener('click', () => {
    fillPresetRatio(target, preset.dataset.presetRatio!); panel.classList.remove('open'); requestAnimationFrame(repositionOpenNoteMenu)
  }))
}))
$('#root-delete').addEventListener('click', deleteSelected); $('#note-delete').addEventListener('click', deleteSelected)
for (const selector of ['#root-copy', '#copy-note', '#overview-copy']) $(selector).addEventListener('click', copySelectedNotes)
for (const selector of ['#paste-note', '#overview-paste']) $(selector).addEventListener('click', pasteSelectedNotes)
function commitFrequencyEdit(fieldSelector: '#root-hz' | '#note-hz'): void {
  const field = $(fieldSelector), found = findNote(field.dataset.noteId || selectedNoteId); if (!found || found.track.type === 'drum') return
  const entered = field.textContent?.trim() || ''
  if (entered === field.dataset.displayedValue) return
  const index = viewportIndex(found.track).relationships
  const edit = resolveFrequencyEdit(found.note, found.track, index, project, entered)
  if (edit.error) {
    field.textContent = field.dataset.displayedValue || ''
    return toast(edit.error === 'input' ? '请输入 8–24000 Hz 范围内的频率、音分偏移、比值或 EDO 偏移'
      : '调整后根音频率超出 8–24000 Hz', true)
  }
  checkpoint()
  edit.root.frequency = edit.frequency
  if (edit.exact) edit.root.edoPitchOverride = true
  else if (tuningHarmonizationActive(project)) delete edit.root.edoPitchOverride
  recalculateRatioDescendants(index, [edit.root.id]); renderPiano(); commit()
  const frequency = createEffectiveNoteFrequency(found.track, project)(found.note), text = frequency.toFixed(3)
  field.textContent = text; field.dataset.displayedValue = text
  if (found.note.parentId && found.note.ratio) {
    $('#note-name-ratio').textContent = `${noteName(found.note, found.track)} · ${ratioText(found.note)}`
    renderEdoPosition('#note-edo-position', found.note, frequency)
  } else {
    $('#root-note-name').textContent = noteName(found.note, found.track)
    renderEdoPosition('#root-edo-position', found.note, frequency)
  }
}
for (const selector of ['#root-hz', '#note-hz'] as const) {
  $(selector).setAttribute('inputmode', 'text')
  $(selector).title = '频率（Hz）、+14c、*3/2 或 +2\\19'
  $(selector).addEventListener('blur', () => commitFrequencyEdit(selector))
  $(selector).addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); commitFrequencyEdit(selector); $(selector).blur() }
    else if (event.key === 'Escape') { event.preventDefault(); $(selector).textContent = $(selector).dataset.displayedValue || ''; $(selector).blur() }
  })
}
function bindVolume(inputId: string): void { $(inputId).addEventListener('change', () => { const found = findNote(selectedNoteId); if (!found) return; checkpoint(); found.note.velocity = Number($(inputId).value) / 100; currentNoteVelocity = clamp(.05, found.note.velocity, 1); found.note.muted = false; renderPiano(); commit() }) }
bindVolume('#root-volume'); bindVolume('#note-volume')
function bindMute(buttonId: string): void { $(buttonId).addEventListener('click', () => { const found = findNote(selectedNoteId); if (!found) return; checkpoint(); found.note.muted = !found.note.muted; $(buttonId).classList.toggle('active', Boolean(found.note.muted)); renderPiano(); commit() }) }
bindMute('#root-mute'); bindMute('#note-mute')
function bindNoteColor(inputId: string, resetId: string): void {
  $(inputId).addEventListener('change', () => { const found = findNote(selectedNoteId); if (!found) return; checkpoint(); found.note.color = $(inputId).value; renderAll(); commit('音符颜色已更新') })
  $(resetId).addEventListener('click', () => { const found = findNote(selectedNoteId); if (!found) return; checkpoint(); delete found.note.color; $(inputId).value = '#ffffff'; renderAll(); commit('已恢复默认音符颜色') })
}
bindNoteColor('#root-color', '#root-color-reset'); bindNoteColor('#note-color', '#note-color-reset')

// 设置与运输栏
for (const selector of ['#signature-select', '#global-signature']) {
  const input = $(selector)
  input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur() })
  input.addEventListener('change', () => {
    const signature = parseSignature(input.value)
    if (!signature) {
      input.value = project.signature
      return toast('拍号须为 分子/分母，范围为 1–255 / 1–128', true)
    }
    const value = `${signature.numerator}/${signature.denominator}`
    if (value === project.signature) { input.value = value; return }
    checkpoint()
    project.signature = value
    project.bars = projectBarsForContent(project)
    if (audio.playing) { audio.stop(); setPlayState(false) }
    renderAll(); commit()
  })
}
$('#snap-select').addEventListener('change', () => {
  checkpoint(); project.snap = Number($('#snap-select').value); renderSettings(); renderPiano(); commit()
})
$('#piano-metronome').addEventListener('click', () => {
  checkpoint(); project.metronome = !project.metronome; audio.setMetronome(project.metronome); renderSettings(); commit()
})
$('#piano-note-names').addEventListener('click', () => setShowNoteNames(!showNoteNames))
$('#piano-cc-toggle').addEventListener('click', () => setControlLaneOpen(!controlLaneOpen))
$('#piano-cc-close').addEventListener('click', () => setControlLaneOpen(false))
pianoCcKindSelect.addEventListener('change', () => { activeControlLane = pianoCcKindSelect.value as ControlLaneKind; renderControlLane() })
$('#piano-cc-resize').addEventListener('pointerdown', event => {
  event.preventDefault(); event.stopPropagation()
  const startY = event.clientY, startHeight = controlLaneHeight
  const move = (moveEvent: PointerEvent) => {
    const next = startHeight + (startY - moveEvent.clientY)
    if (next < 48) { setControlLaneOpen(false); return }
    controlLaneOpen = true
    controlLaneHeight = clamp(84, Math.round(next), Math.min(340, Math.round(innerHeight * 0.45)))
    setControlLaneOpen(true)
  }
  trackPointerGesture(event, move, () => {}, () => {})
})
pianoCcSvg.addEventListener('contextmenu', event => event.preventDefault())
pianoCcSvg.addEventListener('wheel', event => {
  if (!event.altKey) return
  event.preventDefault(); event.stopPropagation()
  zoomPianoTimeline(event.clientX, event.deltaY)
}, { passive: false })
pianoCcSvg.addEventListener('pointerdown', event => {
  if (editingScaleId || globalPianoMode) return
  event.preventDefault(); event.stopPropagation()
  const lane = controlLaneSpec(activeControlLane)
  const track = activeTrack()
  const rect = pianoCcSvg.getBoundingClientRect()
  const hitTol = Math.max(0.08, 12 / (48 * view.scaleX))
  const isRamp = event.button === 2
  const startBeat = worldBeat(event.clientX)
  const startVal = ccValueAtClientY(event.clientY, lane.min, lane.max)
  const startX = event.clientX - rect.left, startY = event.clientY - rect.top
  const baseline = new Map(track.notes.map(note => [note.id, lane.get(note)]))
  let saved = false
  let lastBeat = startBeat
  const readout = $('#piano-cc-readout')
  const ensureCheckpoint = () => { if (!saved) { checkpoint(); saved = true } }
  if (!isRamp) {
    ensureCheckpoint()
    applyControlBrush(track.notes, lane, startBeat, startBeat, startVal, hitTol, selectedNoteIds)
    if (activeControlLane === 'velocity') currentNoteVelocity = clamp(.05, startVal, 1)
    readout.textContent = lane.format(startVal)
    renderControlLane()
  } else {
    ccRampPreview = { x1: startX, y1: startY, x2: startX, y2: startY }
    readout.textContent = lane.format(startVal)
    renderControlLane()
  }
  const move = (moveEvent: PointerEvent) => {
    const curBeat = worldBeat(moveEvent.clientX)
    const curVal = ccValueAtClientY(moveEvent.clientY, lane.min, lane.max)
    readout.textContent = lane.format(curVal)
    if (activeControlLane === 'velocity') currentNoteVelocity = clamp(.05, curVal, 1)
    if (isRamp) {
      ensureCheckpoint()
      ccRampPreview = { x1: startX, y1: startY, x2: moveEvent.clientX - rect.left, y2: moveEvent.clientY - rect.top }
      applyControlRamp(track.notes, lane, startBeat, startVal, curBeat, curVal, hitTol, selectedNoteIds, baseline)
    } else {
      ensureCheckpoint()
      applyControlBrush(track.notes, lane, lastBeat, curBeat, curVal, hitTol, selectedNoteIds)
      lastBeat = curBeat
    }
    renderControlLane()
    if (track.type === 'drum') renderPiano()
  }
  const finish = () => {
    ccRampPreview = null
    readout.textContent = ''
    if (saved) { renderPiano(); commit() }
    else renderControlLane()
  }
  trackPointerGesture(event, move, finish, finish)
})
const noteNamesSetting = $<HTMLInputElement>('#settings-note-names')
noteNamesSetting.addEventListener('change', () => setShowNoteNames(noteNamesSetting.checked))
$('#settings-reset-view').addEventListener('click', () => { centrePiano(activeTrack()); renderPiano(); closePopups(false) })
$('#global-settings').addEventListener('click', openGlobalSettings); $('#global-overlay').addEventListener('pointerdown', () => closePopups(false)); $('#global-scale').addEventListener('click', openScaleMenu)
$('#global-bpm').addEventListener('change', () => { const value = Number($('#global-bpm').value); if (value < 20 || value > 400) return toast('BPM 范围为 20–400', true); checkpoint(); project.bpm = value; project.bars = projectBarsForContent(project); renderAll(); commit() })
$('#global-bars').addEventListener('change', () => {
  const bars = Math.round(Number($('#global-bars').value) || project.bars)
  if (!Number.isSafeInteger(bars)) {
    $('#global-bars').value = String(project.bars)
    return toast('工程小节数超出可表示范围', true)
  }
  checkpoint(); project.bars = projectBarsForContent(project, bars); renderAll(); commit()
})
function commitSwingChange(): void {
  renderGlobalSettings()
  commit()
  if (audio.playing) void playFromCurrentPosition()
}
$('#global-swing').addEventListener('change', () => { checkpoint(); project.swingEnabled = ($('#global-swing') as HTMLInputElement).checked; commitSwingChange() })
$('#global-swing-division').addEventListener('change', () => {
  checkpoint()
  const division = ($('#global-swing-division') as HTMLSelectElement).value
  if (division === 'sixteenth') project.swingDivision = 'sixteenth'
  else delete project.swingDivision
  commitSwingChange()
})
$('#global-swing-amount').addEventListener('input', () => { $('#global-swing-value').textContent = `${Math.round(Number($('#global-swing-amount').value))}%` })
$('#global-swing-amount').addEventListener('change', () => { checkpoint(); project.swingAmount = clamp(0, Number($('#global-swing-amount').value), 100); commitSwingChange() })
$('#scale-apply').addEventListener('click', applyScaleForm); $('#scale-import').addEventListener('click', importTuning); $('#scale-export').addEventListener('click', exportTuning); $('#scale-default').addEventListener('click', setDefaultTuning)
$('#scale-tonic').addEventListener('change', updateScaleEditor)
$('#scale-tonic-hz').addEventListener('input', () => { scaleTonicHzTouched = true })
$('#scale-tonic-hz-reset').addEventListener('click', () => { scaleTonicHzTouched = true; $('#scale-tonic-hz').value = ''; updateScaleEditor() })
$('#scale-edo').addEventListener('input', () => { $('#scale-quick-edo').value = $('#scale-edo').value; updateCustomTuningNames() })
$('#scale-quick-edo').addEventListener('change', () => {
  const quick = $('#scale-quick-edo').value
  if (quick) { $('#scale-edo').value = quick; updateCustomTuningNames() }
})
$('#scale-root-name').addEventListener('input', () => { scalePresetNames[0] = $('#scale-root-name').value })
function reloadTuningRows(): void {
  const system = scaleSystemFromForm()
  const intervals = system === project.tuningSystem || ((system === 'ratio' || system === 'cents') && (project.tuningSystem === 'ratio' || project.tuningSystem === 'cents'))
    ? project.tuningIntervals : []
  $('#scale-interval-list').innerHTML = intervals.map(interval => tuningIntervalMarkup(system, interval)).join('')
  updateScaleEditor()
}
$('#scale-system').addEventListener('change', reloadTuningRows)
$('#scale-well-preset').addEventListener('change', updateScaleEditor)
$('#scale-regular-preset').addEventListener('change', () => {
  renderRegularControls(defaultRegularTemperament($('#scale-regular-preset').value as RegularTemperament['preset']))
  updateRegularMapping()
})
for (const id of ['#scale-generator-fifth', '#scale-generator-third', '#scale-chain-steps']) $(id).addEventListener('input', updateRegularMapping)
$('#scale-add-interval').addEventListener('click', addTuningInterval)
$('#scale-interval-list').addEventListener('input', updateCustomTuningNames); $('#scale-interval-list').addEventListener('click', event => { const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action="remove-tuning"]'); if (!button) return; button.closest('[data-tuning-row]')?.remove(); updateCustomTuningNames() })
$('#piano-settings').addEventListener('click', openSettings); $('#back-to-tracks').addEventListener('click', closePiano); $('#open-global-piano').addEventListener('click', openGlobalPiano)
$('#tool-pen').addEventListener('click', () => { activeTool = 'pen'; updateToolUi() })
$('#tool-define').addEventListener('click', () => { activeTool = 'define'; updateToolUi() })
$('#tool-select').addEventListener('click', () => { activeTool = 'select'; updateToolUi() })
$('#tool-text').addEventListener('click', () => { activeTool = 'text'; updateToolUi() })
$('#define-editor-kind').addEventListener('click', event => {
  const kind = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-define-editor-kind]')?.dataset.defineEditorKind
  if (kind === 'scale' || kind === 'meter' || kind === 'tempo') switchEditingDefineKind(kind)
})
function applyDefineMeterEdit(): void {
  const definition = editingScaleDefinition()
  if (!definition || definition.kind !== 'meter') return
  const parsed = parseSignature($('#define-edit-sig').value)
  if (!parsed) { syncScaleEditHeader(); return toast('拍号须为 分子/分母，范围为 1–255 / 1–128', true) }
  const value = `${parsed.numerator}/${parsed.denominator}`
  checkpoint()
  definition.signature = value
  project.bars = projectBarsForContent(project)
  if (audio.playing) { audio.stop(); setPlayState(false) }
  syncScaleEditHeader(); renderAll(); commit(`Define Time signature: ${value}`)
}
$('#define-edit-sig').addEventListener('change', applyDefineMeterEdit)
$('#define-edit-sig').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); applyDefineMeterEdit() } })
$('#define-meter-fields').addEventListener('click', event => {
  const preset = (event.target as HTMLElement).closest<HTMLElement>('[data-meter-preset]')?.dataset.meterPreset
  if (!preset) return
  $('#define-edit-sig').value = preset
  applyDefineMeterEdit()
})
function applyDefineTempoEdit(): void {
  const definition = editingScaleDefinition()
  if (!definition || definition.kind !== 'tempo') return
  const value = Number($('#define-edit-bpm').value)
  if (!Number.isFinite(value) || value < 20 || value > 400) { syncScaleEditHeader(); return toast('BPM 范围为 20–400', true) }
  const rounded = Math.round(value * 100) / 100
  checkpoint()
  definition.bpm = rounded
  project.bars = projectBarsForContent(project)
  if (audio.playing) { audio.stop(); setPlayState(false) }
  syncScaleEditHeader(); renderAll(); commit(`Define BPM: ${rounded}`)
}
$('#define-edit-bpm').addEventListener('change', applyDefineTempoEdit)
$('#define-edit-bpm').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); applyDefineTempoEdit() } })
$('#define-tempo-fields').addEventListener('click', event => {
  const preset = (event.target as HTMLElement).closest<HTMLElement>('[data-bpm-preset]')?.dataset.bpmPreset
  if (!preset) return
  $('#define-edit-bpm').value = preset
  applyDefineTempoEdit()
})
$('#scale-edit-name').addEventListener('change', () => {
  const definition = editingScaleDefinition(); if (!definition) return
  checkpoint()
  const value = $('#scale-edit-name').value.trim()
  if (value) definition.name = value
  else delete definition.name
  commit()
})
function updateEditingScalePosition(): void {
  const definition = editingScaleDefinition(); if (!definition) return
  const bar = Math.round(Number($('#scale-edit-bar-num').value))
  const beatInBar = Number($('#scale-edit-beat-num').value)
  if (!Number.isSafeInteger(bar) || bar < 1) { syncScaleEditHeader(); return toast('小节须大于等于 1', true) }
  if (!Number.isFinite(beatInBar) || beatInBar < 1) { syncScaleEditHeader(); return toast('拍位须大于等于 1', true) }
  const bars = projectBarLines({ ...project, bars: Math.max(project.bars, bar) })
  const info = bars[bar - 1] ?? bars[bars.length - 1]
  const nextBeat = Math.max(0, Math.round((info.startBeat + (beatInBar - 1) * info.beatLength) * 1e6) / 1e6)
  checkpoint()
  project.scaleDefinitions = (project.scaleDefinitions ?? []).filter(item => item.id === definition.id || item.kind !== definition.kind || Math.abs(definitionStartBeat(item, project) - nextBeat) > 1e-5)
  definition.bar = bar
  definition.beat = nextBeat
  project.scaleDefinitions.sort((a, b) => definitionStartBeat(a, project) - definitionStartBeat(b, project))
  project.bars = projectBarsForContent(project, Math.max(project.bars, bar))
  if (audio.playing && (definition.kind === 'meter' || definition.kind === 'tempo')) { audio.stop(); setPlayState(false) }
  syncScaleEditHeader(); renderAll(); commit()
}
$('#scale-edit-bar-num').addEventListener('change', updateEditingScalePosition)
$('#scale-edit-beat-num').addEventListener('change', updateEditingScalePosition)
$('#scale-edit-preset').addEventListener('change', () => {
  const definition = editingScaleDefinition(); if (!definition || definition.kind !== 'scale') return
  const value = $('#scale-edit-preset').value
  if (!value) return
  checkpoint()
  if (value === '__tonic__') {
    definition.nodes = [{ id: 'tonic' }]
    delete definition.presetId
  } else {
    const preset = SCALE_PRESETS.find(item => item.id === value) ?? SCALE_PRESETS[0]
    const previousPreset = SCALE_PRESETS.find(item => item.id === definition.presetId)
    definition.nodes = buildPresetScaleNodes(preset.id)
    definition.presetId = preset.id
    if (!definition.name || (previousPreset && definition.name === previousPreset.name)) {
      definition.name = preset.name
      $('#scale-edit-name').value = preset.name
    }
  }
  rebuildActiveScaleTrack()
  selectOnly(null)
  closePopups(false)
  commit()
})
$('#scale-edit-delete').addEventListener('click', () => {
  const definition = editingScaleDefinition(); if (!definition) return
  const kindLabel = definition.kind === 'meter' ? '拍号' : definition.kind === 'tempo' ? '速度' : '调式'
  checkpoint()
  project.scaleDefinitions = (project.scaleDefinitions ?? []).filter(item => item.id !== definition.id)
  project.bars = projectBarsForContent(project)
  if (audio.playing && (definition.kind === 'meter' || definition.kind === 'tempo')) { audio.stop(); setPlayState(false) }
  closeScaleEditor()
  renderAll()
  commit(`已删除${kindLabel}定义`)
})
$('#piano-follow').addEventListener('click', cyclePlaybackFollow)
for (const selector of ['#overview-play', '#piano-play']) $(selector).addEventListener('click', togglePlay)
for (const selector of ['#overview-stop', '#piano-stop']) $(selector).addEventListener('click', stopPlayback)
for (const selector of ['#overview-loop', '#piano-loop']) $(selector).addEventListener('click', () => { checkpoint(); project.loop = !project.loop; renderAll(); commit() })
$('#piano-undo').addEventListener('click', undo); $('#undo-button').addEventListener('click', undo); $('#redo-button').addEventListener('click', redo)
$('#chord-graph-macro').addEventListener('click', generateChordGraphFromSelection)

// 工程与全局设置
$('#save-project').addEventListener('click', saveProject); $('#open-project').addEventListener('click', openProject); $('#import-midi').addEventListener('click', importScore); $('#export-midi').addEventListener('click', () => { $('#score-export-picker').removeAttribute('open'); void exportMidiFile() }); $('#export-musicxml').addEventListener('click', () => { $('#score-export-picker').removeAttribute('open'); void exportMusicXmlFile() }); $('#export-mp3').addEventListener('click', exportMp3File)
$('#save-export-log').addEventListener('click', () => { void saveExportLog() })
$('#import-track-code').addEventListener('click', openTrackCodeImport)
$('#track-code-close').addEventListener('click', () => trackCodeDialog().close())
$('#track-code-copy').addEventListener('click', copyTrackCode)
$('#track-code-import').addEventListener('click', importTrackCode)
async function newProject(useDefault: boolean): Promise<void> {
  $('#new-project-picker').removeAttribute('open')
  if (store.dirty && !await confirmAction('新建工程', '当前未保存的修改将被清空。')) return
  audio.stop(); setPlayState(false)
  const created = useDefault ? makeDefaultProject() : makeProject()
  freshDefaultProjects.add(created)
  replaceProject(created)
  activeTrackId = project.tracks[0].id; selectOnly(null); projectPath = undefined
  currentBeat = 0; currentNoteDuration = 1; currentNoteVelocity = .8; globalPianoMode = false
  closePopups(); $('#track-view').classList.remove('hidden'); $('#piano-view').classList.add('hidden')
  renderAll(); commit(useDefault ? '已新建东方旧作音色预制工程' : '已新建空白工程')
  await Promise.all([restoreFonts(), restoreAudioClips()])
}
$('#new-project').addEventListener('click', () => { void newProject(false) })
$('#new-default-project').addEventListener('click', () => { void newProject(true) })
document.addEventListener('pointerdown', event => { for (const id of ['#new-project-picker', '#score-export-picker']) { const picker = $(id); if (!picker.contains(event.target as Node)) picker.removeAttribute('open') } })
document.addEventListener('pointerdown', event => {
  if (event.button !== 0) return
  if (!selectedNoteIds.size && !selectedScaleIds.size) return
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('#piano-canvas,#overview-lanes,#piano-cc-lane,#tools-window,#ai-drawer,.note-menu,.settings-menu,.scale-menu,.annotation-format,dialog')) return
  if (target.closest('button,input,select,textarea,label,summary,a')) return
  selectOnly(null)
  selectionBox = null
  renderPiano()
  renderOverview()
}, true)
$('#project-name').addEventListener('change', () => { checkpoint(); project.name = $('#project-name').value.trim() || '未命名工程'; commit() })
$('#bpm-input').addEventListener('change', () => { const value = Number($('#bpm-input').value); if (value < 20 || value > 400) { $('#bpm-input').value = String(project.bpm); return toast('BPM 范围为 20–400', true) } checkpoint(); project.bpm = value; project.bars = projectBarsForContent(project); renderAll(); commit() })

document.addEventListener('keydown', event => {
  setControlHeld(event.key === 'Control' || event.ctrlKey)
  if (event.key === 'Control') return
  const editing = ['INPUT', 'SELECT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName) || (event.target as HTMLElement).isContentEditable
  if (event.key === 'Escape') {
    const hasOpenPopup = Boolean(document.querySelector('.note-menu.open,.settings-menu.open,.scale-menu.open'))
    closePopups(true)
    if (!hasOpenPopup && toolsWindow.isOpen()) {
      if (toolsWindow.isCustomizingShape()) { toolsWindow.cancelCustomization(); return }
      toolsWindow.close(); return
    }
    if (!hasOpenPopup && !$('#track-view').classList.contains('hidden') && studioMixer.isOpen()) studioMixer.close()
    return
  }
  if ((!editing || (event.target as HTMLElement).matches('#tools-window select')) &&
    !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 't') {
    event.preventDefault()
    if (!event.repeat) toolsWindow.toggle()
    return
  }
  if (editing) return
  if (event.code === 'Space') { event.preventDefault(); togglePlay() }
  if (globalPianoMode) {
    if (event.ctrlKey && event.key.toLowerCase() === 's') { event.preventDefault(); saveProject() }
    if (event.ctrlKey && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo() }
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') deleteSelected()
  if (!event.ctrlKey && event.key.toLowerCase() === 'p') { activeTool = 'pen'; updateToolUi() }
  if (!event.ctrlKey && event.key.toLowerCase() === 'd') { activeTool = 'define'; updateToolUi() }
  if (!event.ctrlKey && event.key.toLowerCase() === 'v') { activeTool = 'select'; updateToolUi() }
  if (!event.ctrlKey && event.key.toLowerCase() === 'n') { activeTool = 'text'; updateToolUi() }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'g' && !$('#piano-view').classList.contains('hidden')) { event.preventDefault(); generateChordGraphFromSelection() }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelectedNotes() }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); selectAllNotes() }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') { event.preventDefault(); cutSelectedNotes() }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') { event.preventDefault(); pasteSelectedNotes() }
  if (event.ctrlKey && event.key.toLowerCase() === 's') { event.preventDefault(); saveProject() }
  if (event.ctrlKey && event.key.toLowerCase() === 'o') { event.preventDefault(); openProject() }
  if (event.ctrlKey && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo() }
})
document.addEventListener('keyup', event => setControlHeld(event.ctrlKey))
window.addEventListener('blur', () => setControlHeld(false))
document.addEventListener('visibilitychange', () => { if (document.hidden) setControlHeld(false) })
new ResizeObserver(() => repositionOpenNoteMenu()).observe($('#root-menu'))
new ResizeObserver(() => repositionOpenNoteMenu()).observe($('#note-menu'))
window.addEventListener('resize', () => { renderOverview(); renderPiano(); repositionOpenNoteMenu() })
window.addEventListener('beforeunload', event => { store.flushAutosave(); if (store.dirty) { event.preventDefault(); event.returnValue = '' } })

updateToolUi(); renderAll(); void ensurePc98Available(); void Promise.all([restoreFonts(), restoreAudioClips()])
