import type {
  Direction, DrumVoiceId, JiPreset, RegularTemperament, TuningSystem, WellTemperament
} from './types'

export type AiMention =
  | { kind: 'selected-notes' }
  | { kind: 'active-track' }
  | { kind: 'project' }
  | { kind: 'track'; trackId: string; label?: string }

export type AiAction =
  | {
      type: 'add_note'
      ref?: string
      trackId?: string
      beat: number
      duration: number
      frequency?: number
      /** 支持音名/Hz/相对偏移（如 "440", "A4", "C4"）。 */
      pitch?: string
      velocity?: number
      color?: string
      drumId?: DrumVoiceId
    }
  | {
      type: 'add_ratio_note'
      ref?: string
      trackId?: string
      /** 可以是已有音符 ID，或同批次前序指令创建的 "$ref" 别名。 */
      parentId: string
      /** 纯律比值，如 "7/4"、"11/8"、"19/16"、"32/19"。 */
      ratio: string
      direction?: Direction
      beat?: number
      duration?: number
      velocity?: number
      color?: string
    }
  | {
      type: 'add_chord'
      trackId?: string
      /** 可以是已有音符 ID，或同批次 "$ref" 别名。 */
      rootId: string
      /** 泛音列整数数组，如 [4, 5, 6, 7] 或 [4, 5, 6, 7, 9]。 */
      harmonics?: number[]
      /** 可选内置和弦预设 ID，如 "harmonic-seventh"、"just-major"。 */
      presetId?: string
      duration?: number
      velocity?: number
    }
  | {
      type: 'modify_notes'
      noteIds: string[]
      beatDelta?: number
      beat?: number
      duration?: number
      velocity?: number
      frequency?: number
      /** 相对频率比例或微分音偏移（如 "*7/6"、"*19/16"、"+14c"、"+2\\19"）。 */
      pitchDelta?: string
      /** 重新挂载父音（已有音符 ID、"$ref"，或 null 断开父子关系变为独立根音）。 */
      parentId?: string | null
      /** 修改相对父音的纯律比值（如 "7/4"、"11/8"、"19/16"）。 */
      ratio?: string
      direction?: Direction
      color?: string
      muted?: boolean
    }
  | {
      type: 'delete_notes'
      noteIds: string[]
    }
  | {
      type: 'add_track'
      ref?: string
      name: string
      trackType?: 'instrument' | 'drum'
      synthId?: string
      builtinId?: string
      color?: string
    }
  | {
      type: 'set_instrument'
      trackId?: string
      synthId?: string
      builtinId?: string
    }
  | {
      type: 'set_project'
      bpm?: number
      signature?: string
      bars?: number
    }
  | {
      type: 'set_tuning'
      tuningSystem?: TuningSystem
      pitchTonic?: number
      jiPreset?: JiPreset
      wellPreset?: WellTemperament
      regularPreset?: RegularTemperament['preset']
      tuningEdo?: number
      harmonize?: boolean
      referenceHz?: number
    }
  | {
      type: 'set_fx_preset'
      trackId?: string
      presetId: string
    }

export interface AiActionPlan {
  summary?: string
  actions: AiAction[]
}

export interface AiApplyResult {
  applied: number
  createdNoteIds: string[]
  createdTrackIds: string[]
  descriptions: string[]
  warnings: string[]
}

export interface AiContextAliases {
  notes: Record<string, string>
  tracks: Record<string, string>
}

export interface AiContextSnapshot {
  text: string
  aliases: AiContextAliases
  projectSummary: {
    name: string
    bpm: number
    signature: string
    bars: number
    tuningLabel: string
    activeTrackId: string
    selectedNoteIds: string[]
    trackCount: number
  }
}

export type AiProviderMode = 'codex' | 'openai-compatible' | 'gemini'

export interface AiProviderConfig {
  mode: AiProviderMode
  baseUrl: string
  apiKey: string
  model: string
  autoApply: boolean
}

export type AiCodexEffort = 'low' | 'medium' | 'high' | 'xhigh'

export interface AiChatRequest {
  requestId: string
  prompt: string
  systemPrompt: string
  sessionId?: string
  model?: string
  effort?: AiCodexEffort
}

export interface AiChatProgressEvent {
  requestId: string
  status: string
}

export interface AiChatResponse {
  text: string
  sessionId?: string
}

export interface AiBridgeInfo {
  url: string
  token?: string
  enabled: boolean
}

export interface AiBridgeIncomingRequest {
  id: string
  method: 'get-state' | 'apply-actions'
  payload?: unknown
  deadlineAt?: number
}
