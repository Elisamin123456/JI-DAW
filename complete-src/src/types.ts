import type { AiBridgeIncomingRequest, AiBridgeInfo, AiChatProgressEvent, AiChatRequest, AiChatResponse } from './ai-types'

export type Direction = 'up' | 'down'

export interface RatioSpec {
  numerator: number
  denominator: number
  direction: Direction
}

export interface ScaleDegreeNode {
  id: string
  /** Omitted for the unique tonic root node (1/1); set for derived nodes linked inside the same definition. */
  parentId?: string
  ratio?: RatioSpec
  label?: string
}

export interface ScaleDefinition {
  id: string
  /** Extensible definition discriminator: 'scale' (调式), 'meter' (拍号), or 'tempo' (速度 BPM). */
  kind: 'scale' | 'meter' | 'tempo'
  /** 1-indexed starting bar (>= 1); kept for compatibility with bar-based files. */
  bar: number
  /** Exact starting beat (>= 0, quarter-note units); when set, allows mid-bar placement. */
  beat?: number
  /** Vertical display offset (px) for the "Define:" label to prevent occlusion. */
  labelOffsetY?: number
  /** Optional user-facing name displayed after "Define:". */
  name?: string
  /** Time signature string (e.g. '3/4', '7/8') when kind === 'meter'. */
  signature?: string
  /** Tempo in BPM (20–400) when kind === 'tempo'. */
  bpm?: number
  /** Optional per-definition tonic frequency override (Hz); omits to inherit project tuning tonic Hz. */
  tonicHz?: number
  /** Optional preset identifier if created from a built-in scale preset. */
  presetId?: string
  /** Harmonic tree rooted at the tonic node (1/1); used when kind === 'scale'. */
  nodes: ScaleDegreeNode[]
}

export type DrumVoiceId = 'kick' | 'snare' | 'clap' | 'rim' | 'hat-closed' | 'hat-open' | 'crash' | 'tom-high' | 'tom-mid' | 'tom-low' | `midi-${number}`

export interface JiNote {
  id: string
  trackId: string
  beat: number
  duration: number
  frequency: number
  velocity: number
  muted?: boolean
  /** “移动音程”后保留的原位置参考音；只显示，不参与播放。 */
  ghost?: boolean
  parentId?: string
  ratio?: RatioSpec
  /** 可选的单音显示颜色；未设置时沿用界面默认色。 */
  color?: string
  /** 检查器输入的精确频率在调和时保持有效。 */
  edoPitchOverride?: boolean
  /** 鼓轨中的固定采样；鼓击不参与纯律音高和比例计算。 */
  drumId?: DrumVoiceId
}

export type TuningSystem = 'preset' | 'ratio' | 'well' | 'regular' | 'edo' | 'cents'
export type JiPreset = 'duodene' | 'ptolemy' | 'pythagorean' | 'septimal-ji'
export type WellTemperament = 'werckmeister-iii' | 'kirnberger-iii' | 'vallotti' | 'young-ii'
export type RegularTemperament =
  | { preset: 'quarter-comma' | 'third-comma' | 'two-sevenths-comma' | 'septimal-meantone'; fifthCents: number; steps: number }
  | { preset: 'marvel'; fifthCents: number; thirdCents: number; steps: number }

export interface TuningInterval {
  /** 用户指定的音级标签；为空时使用精确比例或 EDO 步数。 */
  name?: string
  numerator?: number
  denominator?: number
  steps?: number
  cents?: number
  /** 显式音级编号，用于保留 Scala 文件的音级顺序。 */
  scaleDegree?: number
}

export interface KeyboardMapping {
  firstKey: number
  lastKey: number
  middleKey: number
  referenceKey: number
  periodDegree: number
  /** 空表为线性映射，null 为未映射键。 */
  degrees: Array<number | null>
  /** 非周期调律的绝对频率表，按 MIDI 键号排列。 */
  keyFrequencies?: Array<number | null>
}

export interface TuningSettings {
  jiPreset?: JiPreset
  wellPreset?: WellTemperament
  regularTemperament?: RegularTemperament
  periodRatio?: [number, number]
  periodCents?: number
  /** 有键位映射时为参考键频率，否则为调律基音频率。 */
  referenceHz?: number
  keyboardMapping?: KeyboardMapping
}

export interface JiAnnotation {
  id: string
  trackId: string
  beat: number
  frequency: number
  html: string
}

export interface InstrumentState {
  kind: 'builtin' | 'synth' | 'sf2'
  name: string
  builtinId?: string
  synthId?: string
  path?: string
  programIndex: number
  /** MIDI patch numbers are independent of SoundFont preset list indexes. */
  midiProgram?: number
  midiBank?: number
  programName?: string
  bank?: number
  missing?: boolean
  bundledId?: 'pc98' | 'touhou'
}

export interface AudioClip {
  id: string
  trackId: string
  name: string
  path?: string
  /** 音频片段在工程时间轴上的起始拍。 */
  beat: number
  /** 音频文件的原始时长（秒）；改变 BPM 不会拉伸音频。 */
  sourceDuration: number
  offsetSeconds?: number
  gain?: number
  missing?: boolean
}

export interface TrackEqSettings {
  enabled?: boolean
  lowCut?: number
  highCut?: number
  low: number
  lowFreq?: number
  mid: number
  midFreq?: number
  midQ?: number
  high: number
  highFreq?: number
}

export interface TrackCompressorSettings {
  enabled: boolean
  threshold: number
  ratio: number
  attack: number
  release: number
  makeup: number
}

export interface TrackDriveSettings {
  enabled: boolean
  amount: number
  tone: number
  mix: number
}

export type DelayDivision = '1/16' | '1/8' | '1/8d' | '1/4' | '1/4d' | '1/3' | '1/2'

export interface TrackDelaySettings {
  enabled: boolean
  sync: boolean
  division: DelayDivision
  timeMs: number
  feedback: number
  damping: number
  pingPong: boolean
  mix: number
}

export type ReverbSpace = 'chamber' | 'hall' | 'air' | 'plate'

export interface TrackReverbSettings {
  enabled?: boolean
  space?: ReverbSpace
  preDelay?: number
  damping?: number
  mix: number
  decay: number
}

export interface MasterSettings {
  volume: number
  limiterEnabled: boolean
  limiterThreshold: number
}

export interface Track {
  id: string
  type?: 'instrument' | 'audio' | 'drum'
  name: string
  color: string
  volume: number
  pan: number
  eq?: TrackEqSettings
  compressor?: TrackCompressorSettings
  drive?: TrackDriveSettings
  delay?: TrackDelaySettings
  reverb?: TrackReverbSettings
  drumVolumes?: Partial<Record<DrumVoiceId, number>>
  muted: boolean
  solo: boolean
  height: number
  instrument: InstrumentState
  notes: JiNote[]
  annotations: JiAnnotation[]
  audioClips: AudioClip[]
}

export interface JiProject extends TuningSettings {
  scaleDefinitions?: ScaleDefinition[]
  version: 2
  name: string
  bpm: number
  signature: string
  snap: number
  bars: number
  loop: boolean
  metronome: boolean
  /** 是否在播放与导出时应用 Swing。 */
  swingEnabled: boolean
  /** Swing 强度：0 为直拍，100 为最强延迟。 */
  swingAmount: number
  /** Swing 作用拍位：默认八分音符（eighth），可选十六分音符（sixteenth）。 */
  swingDivision?: 'eighth' | 'sixteenth'
  tuningName?: string
  /** 十二个半音相对所选主音的纯律比例，从主音到大七度排列。 */
  pitchRatios: Array<[number, number]>
  /** 固定调式十二个音级的自定义名称；空项沿用默认拼写。 */
  pitchNames?: string[]
  /** 决定十二音中哪些音参与音高吸附。 */
  pitchMode: string
  /** 主音的十二平均律音级编号：C=0，C♯=1……B=11。 */
  pitchTonic: number
  /** 固定调式、自由纯律比例或自由 N-EDO。 */
  tuningSystem: TuningSystem
  /** EDO 模式的八度等分数。 */
  tuningEdo: number
  /** 在 EDO 模式下，非破坏地把全部有音高音符投影到完整 N-EDO 格点。 */
  harmonizeRatiosToEdo: boolean
  /** 自由调律的音程列表；基音 1/1（或 0 步）始终隐含存在。 */
  tuningIntervals: TuningInterval[]
  /** 主总线音量与防削波限制保护。 */
  master?: MasterSettings
  tracks: Track[]
}

export interface DesktopFileResult {
  path: string
  name?: string
  companions?: DesktopFileResult[]
  text?: string
  bytes?: Uint8Array | { data: number[] }
}

export interface DesktopBridge {
  openProject(): Promise<DesktopFileResult | null>
  openMidi(): Promise<DesktopFileResult | null>
  openAudio(): Promise<DesktopFileResult | null>
  openTuning(): Promise<DesktopFileResult | null>
  saveMidi(payload: { name: string; bytes: Uint8Array }): Promise<{ path: string } | null>
  saveAudio(payload: { name: string; bytes: Uint8Array }): Promise<{ path: string } | null>
  writeExportLog?(payload: { id: string; text: string }): Promise<{ path: string }>
  saveDiagnosticLog?(payload: { name: string; text: string }): Promise<{ path: string } | null>
  resolveAsset?(payload: { path?: string; name: string; projectPath?: string; kind: 'sf2' | 'audio' }): Promise<{ path: string } | null>
  saveProject(payload: { path?: string; name: string; text: string }): Promise<{ path: string } | null>
  saveMusicXml?(payload: { name: string; text: string }): Promise<{ path: string } | null>
  saveTuning(payload: { name: string; text: string; format?: 'jituning' | 'scl' | 'kbm' | 'tun' }): Promise<{ path: string } | null>
  openSf2(): Promise<DesktopFileResult | null>
  readSf2(path: string): Promise<DesktopFileResult | null>
  readAudio(path: string): Promise<DesktopFileResult | null>
  readBuiltinSound(relativePath: string): Promise<DesktopFileResult | null>
  hasBuiltinSound?: (relativePath: string) => Promise<boolean>
  aiChat?(payload: AiChatRequest): Promise<AiChatResponse>
  aiCancel?(requestId: string): Promise<void>
  onAiChatProgress?(handler: (event: AiChatProgressEvent) => void): () => void
  aiBridgeInfo?(): Promise<AiBridgeInfo>
  onAiBridgeRequest?(handler: (request: AiBridgeIncomingRequest) => void): () => void
  aiBridgeRespond?(response: { id: string; ok: boolean; status?: number; data?: unknown; error?: string }): void
}

declare global {
  interface Window {
    desktop?: DesktopBridge
  }
}
