import {
  applyAiActions, buildAiContextSnapshot, buildAiSystemPrompt, describeAiActions, extractAiActionPlan
} from './ai-commands'
import type {
  AiActionPlan, AiApplyResult, AiCodexEffort, AiContextAliases, AiMention, AiProviderMode
} from './ai-types'
import type { JiProject, Track } from './types'

const PROVIDER_STORAGE_KEY = 'ji-daw-ai-provider-v2'
const API_TIMEOUT_MS = 90_000

interface StoredProviderConfig {
  mode: AiProviderMode
  codexModel: string
  codexEffort: AiCodexEffort
  baseUrl: string
  geminiApiKey: string
  openaiApiKey: string
  openaiKeyOrigin: string
  geminiModel: string
  openaiModel: string
  autoApply: boolean
}

interface ApplyTargetContext {
  project: JiProject
  activeTrackId: string
  selectedNoteIds: string[]
  aliases?: AiContextAliases
}

function summarizePlanImpact(plan: AiActionPlan): { added: number; modified: number; deleted: number; other: number } {
  let added = 0, modified = 0, deleted = 0, other = 0
  for (const action of plan.actions) {
    if (action.type === 'add_note' || action.type === 'add_ratio_note') added++
    else if (action.type === 'add_chord') added += Math.max(1, (action.harmonics?.length ?? 4) - 1)
    else if (action.type === 'modify_notes') modified += Math.max(1, action.noteIds.length)
    else if (action.type === 'delete_notes') deleted += action.noteIds.length
    else other++
  }
  return { added, modified, deleted, other }
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  mentions?: string[]
  plan?: AiActionPlan | null
  planDescriptions?: string[]
  planError?: string
  applied?: boolean
  applySummary?: string
  target?: ApplyTargetContext
}

export interface AiDrawerHost {
  getProject: () => JiProject
  getActiveTrackId: () => string
  getSelectedNoteIds: () => string[]
  setSelectedNoteIds: (ids: string[]) => void
  checkpoint: () => void
  commit: (message?: string) => void
  refreshAll: () => void
  toast: (message: string, isError?: boolean) => void
}

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function urlOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).origin.toLowerCase()
  } catch {
    return trimmed.toLowerCase()
  }
}

function defaultProviderConfig(): StoredProviderConfig {
  const hasDesktopCodex = typeof window !== 'undefined' && Boolean(window.desktop?.aiChat)
  const baseUrl = 'https://api.openai.com/v1'
  return {
    mode: hasDesktopCodex ? 'codex' : 'gemini',
    codexModel: 'gpt-6.3-astra',
    codexEffort: 'medium',
    baseUrl,
    geminiApiKey: '',
    openaiApiKey: '',
    openaiKeyOrigin: urlOrigin(baseUrl),
    geminiModel: 'gemini-2.5-flash',
    openaiModel: 'gpt-4o-mini',
    autoApply: false
  }
}

function loadProviderConfig(): StoredProviderConfig {
  const fallback = defaultProviderConfig()
  try {
    const raw = localStorage.getItem(PROVIDER_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<StoredProviderConfig>
    const mode: AiProviderMode = parsed.mode === 'codex' || parsed.mode === 'openai-compatible' || parsed.mode === 'gemini'
      ? parsed.mode : fallback.mode
    const effectiveMode = mode === 'codex' && !window.desktop?.aiChat ? 'gemini' : mode
    const codexModel = typeof parsed.codexModel === 'string' ? parsed.codexModel.trim() : fallback.codexModel
    const codexEffort: AiCodexEffort = parsed.codexEffort === 'low' || parsed.codexEffort === 'medium' || parsed.codexEffort === 'high' || parsed.codexEffort === 'xhigh'
      ? parsed.codexEffort : fallback.codexEffort
    const baseUrl = typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl.trim() : fallback.baseUrl
    const currentOrigin = urlOrigin(baseUrl)
    const savedOrigin = typeof parsed.openaiKeyOrigin === 'string' ? parsed.openaiKeyOrigin : ''
    const openaiApiKey = typeof parsed.openaiApiKey === 'string' && (!savedOrigin || savedOrigin === currentOrigin)
      ? parsed.openaiApiKey : ''
    return {
      mode: effectiveMode,
      codexModel,
      codexEffort,
      baseUrl,
      geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey : '',
      openaiApiKey,
      openaiKeyOrigin: currentOrigin,
      geminiModel: typeof parsed.geminiModel === 'string' && parsed.geminiModel.trim() ? parsed.geminiModel.trim() : fallback.geminiModel,
      openaiModel: typeof parsed.openaiModel === 'string' && parsed.openaiModel.trim() ? parsed.openaiModel.trim() : fallback.openaiModel,
      autoApply: Boolean(parsed.autoApply)
    }
  } catch {
    return fallback
  }
}

function saveProviderConfig(config: StoredProviderConfig): void {
  try { localStorage.setItem(PROVIDER_STORAGE_KEY, JSON.stringify(config)) } catch { /* ignore quota */ }
}

function mentionKey(mention: AiMention): string {
  return mention.kind === 'track' ? `track:${mention.trackId}` : mention.kind
}

function existingNoteIds(project: JiProject, ids: readonly string[]): string[] {
  if (!ids.length) return []
  const valid = new Set<string>()
  for (const track of project.tracks) {
    for (const note of track.notes) valid.add(note.id)
  }
  return ids.filter(id => valid.has(id))
}

export class AiDrawerController {
  private drawer: HTMLElement
  private messagesEl: HTMLElement
  private chipsEl: HTMLElement
  private quickBarEl: HTMLElement
  private inputEl: HTMLTextAreaElement
  private sendBtn: HTMLButtonElement
  private mentionMenuEl: HTMLElement
  private settingsEl: HTMLElement
  private pasteBoxEl: HTMLElement
  private bridgeStatusEl: HTMLElement

  private config: StoredProviderConfig = loadProviderConfig()
  private mentions: AiMention[] = [{ kind: 'active-track' }]
  private messages: ChatMessage[] = []
  private historyForApi: Array<{ role: 'user' | 'assistant'; content: string }> = []
  private codexSessionId: string | undefined
  private activeRequestId: string | null = null
  private activeAbort: AbortController | null = null
  private thinkingTimer: number | null = null
  private thinkingMessageId: string | null = null
  private thinkingBaseText = ''
  private thinkingStartedAt = 0
  private mentionPopupOpen = false
  private mentionIndex = 0
  private mentionFilter = ''
  private busy = false
  private requestSeq = 0
  private msgSeq = 1
  private projectEpoch = 1
  private lastProjectRef: JiProject
  private lastBridgeAliases: AiContextAliases | undefined

  constructor(private host: AiDrawerHost) {
    this.lastProjectRef = host.getProject()
    this.drawer = document.querySelector<HTMLElement>('#ai-drawer')!
    this.messagesEl = document.querySelector<HTMLElement>('#ai-messages')!
    this.chipsEl = document.querySelector<HTMLElement>('#ai-mention-chips')!
    this.quickBarEl = document.querySelector<HTMLElement>('#ai-quick-mentions')!
    this.inputEl = document.querySelector<HTMLTextAreaElement>('#ai-input')!
    this.sendBtn = document.querySelector<HTMLButtonElement>('#ai-send')!
    this.mentionMenuEl = document.querySelector<HTMLElement>('#ai-mention-menu')!
    this.settingsEl = document.querySelector<HTMLElement>('#ai-settings-panel')!
    this.pasteBoxEl = document.querySelector<HTMLElement>('#ai-paste-panel')!
    this.bridgeStatusEl = document.querySelector<HTMLElement>('#ai-bridge-status')!

    this.bindEvents()
    this.renderSettings()
    this.renderContextBar()
    this.renderMessages()
    void this.initDesktopBridge()
  }

  get open(): boolean {
    return this.drawer.classList.contains('open')
  }

  toggle(force?: boolean): void {
    const next = force ?? !this.open
    this.drawer.classList.toggle('open', next)
    document.body.classList.toggle('ai-drawer-open', next)
    document.querySelectorAll<HTMLElement>('[data-ai-toggle]').forEach(btn => {
      btn.classList.toggle('active', next)
      btn.setAttribute('aria-expanded', String(next))
    })
    if (next) {
      this.syncProjectEpoch()
      this.renderContextBar()
      this.renderMessages()
      this.resizeInput()
      this.inputEl.focus()
    } else {
      this.closeMentionPopup()
    }
  }

  private syncProjectEpoch(): void {
    const current = this.host.getProject()
    if (current === this.lastProjectRef) return
    this.lastProjectRef = current
    this.projectEpoch++
    this.lastBridgeAliases = undefined
    this.cancelInFlight()
    this.historyForApi = []
    this.codexSessionId = undefined
    this.mentions = this.mentions.filter(item => item.kind !== 'track' || current.tracks.some(t => t.id === item.trackId))
  }

  /** 当钢琴窗选区、激活轨道或当前工程变化时由外部调用，实时同步上下文并隔离旧工程会话。 */
  refreshContext(): void {
    const changedProject = this.host.getProject() !== this.lastProjectRef
    this.syncProjectEpoch()
    if (!this.open) return
    this.renderContextBar()
    if (changedProject) this.renderMessages()
  }

  /** 供本地 Antigravity HTTP Bridge 与抽屉内部共用的实时工程状态读取。 */
  getLiveBridgeState(): {
    projectEpoch: number
    snapshot: ReturnType<typeof buildAiContextSnapshot>
    activeTrackId: string
    selectedNoteIds: string[]
    systemPrompt: string
  } {
    this.syncProjectEpoch()
    const project = this.host.getProject()
    const activeTrackId = this.host.getActiveTrackId()
    const selectedNoteIds = existingNoteIds(project, this.host.getSelectedNoteIds())
    const mentions: AiMention[] = [
      { kind: 'project' },
      { kind: 'active-track' },
      ...(selectedNoteIds.length ? [{ kind: 'selected-notes' as const }] : [])
    ]
    const snapshot = buildAiContextSnapshot(project, activeTrackId, selectedNoteIds, mentions)
    this.lastBridgeAliases = snapshot.aliases
    return {
      projectEpoch: this.projectEpoch,
      snapshot,
      activeTrackId,
      selectedNoteIds,
      systemPrompt: buildAiSystemPrompt()
    }
  }

  /** 供本地 Antigravity HTTP Bridge 与抽屉按钮共用的安全事务性应用入口（自动入撤销栈，防串工程/串轨/污染重做栈）。 */
  applyPlanToProject(plan: AiActionPlan, target?: ApplyTargetContext): AiApplyResult {
    this.syncProjectEpoch()
    const project = this.host.getProject()
    if (target && target.project !== project) {
      const warning = '该方案针对切换前的旧工程，已阻止误写入当前工程'
      this.host.toast(warning, true)
      return { applied: 0, createdNoteIds: [], createdTrackIds: [], descriptions: [], warnings: [warning] }
    }
    const targetTrackMissing = Boolean(target?.activeTrackId && !project.tracks.some(t => t.id === target.activeTrackId))
    const needsFallbackTrack = plan.actions.some(action =>
      (action.type === 'add_note' || action.type === 'set_instrument' || action.type === 'set_fx_preset') && !action.trackId
    )
    if (targetTrackMissing && needsFallbackTrack) {
      const warning = '原目标轨道已被删除，已阻止将旧方案写入其他轨道'
      this.host.toast(warning, true)
      return { applied: 0, createdNoteIds: [], createdTrackIds: [], descriptions: [], warnings: [warning] }
    }
    const targetTrackId = target?.activeTrackId && !targetTrackMissing
      ? target.activeTrackId
      : this.host.getActiveTrackId()
    const targetSelected = target
      ? existingNoteIds(project, target.selectedNoteIds)
      : existingNoteIds(project, this.host.getSelectedNoteIds())

    const aliases = target?.aliases ?? this.lastBridgeAliases
    // 先在克隆副本上试跑校验，零有效应用时不调用 checkpoint()，避免清空用户的重做栈
    const dryRun = applyAiActions(structuredClone(project), targetTrackId, targetSelected, plan, aliases)
    if (dryRun.applied === 0) return dryRun

    this.host.checkpoint()
    const result = applyAiActions(project, targetTrackId, targetSelected, plan, aliases)
    if (result.applied > 0) {
      const survivingCreated = existingNoteIds(project, result.createdNoteIds)
      if (survivingCreated.length) {
        this.host.setSelectedNoteIds(survivingCreated)
      } else {
        this.host.setSelectedNoteIds(existingNoteIds(project, this.host.getSelectedNoteIds()))
      }
      this.host.refreshAll()
      this.host.commit(plan.summary ? `AI：${plan.summary}` : `AI 应用了 ${result.applied} 条作曲指令`)
      this.renderContextBar()
    }
    return result
  }

  private async initDesktopBridge(): Promise<void> {
    const desktop = window.desktop
    if (!desktop?.aiBridgeInfo || !desktop.onAiBridgeRequest || !desktop.aiBridgeRespond) {
      this.bridgeStatusEl.textContent = 'Web 模式 · 支持通用 API 与指令粘贴'
      return
    }
    desktop.onAiBridgeRequest(req => {
      try {
        if (typeof req.deadlineAt === 'number' && Date.now() > req.deadlineAt) {
          desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 504, error: '请求已超时，已放弃应用以免重复写入' })
          return
        }
        if (req.method === 'get-state') {
          desktop.aiBridgeRespond!({ id: req.id, ok: true, data: this.getLiveBridgeState() })
          return
        }
        if (req.method === 'apply-actions') {
          this.syncProjectEpoch()
          const raw = req.payload as (AiActionPlan & { projectEpoch?: number }) | { text?: string; projectEpoch?: number } | null
          if (raw && typeof raw === 'object' && typeof raw.projectEpoch === 'number' && raw.projectEpoch !== this.projectEpoch) {
            desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 409, error: '当前工程已切换，请重新读取 /state 后再提交指令' })
            return
          }
          let plan: AiActionPlan | null = null
          if (raw && typeof raw === 'object' && Array.isArray((raw as AiActionPlan).actions)) {
            plan = raw as AiActionPlan
          } else if (raw && typeof (raw as { text?: string }).text === 'string') {
            const parsed = extractAiActionPlan((raw as { text: string }).text)
            if (parsed.error) {
              desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 400, error: parsed.error })
              return
            }
            plan = parsed.plan
          }
          if (!plan || !plan.actions.length) {
            desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 400, error: '未提供有效的 actions 指令数组' })
            return
          }
          if (typeof req.deadlineAt === 'number' && Date.now() > req.deadlineAt) {
            desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 504, error: '请求已超时，已放弃应用以免重复写入' })
            return
          }
          const result = this.applyPlanToProject(plan)
          if (result.applied === 0) {
            desktop.aiBridgeRespond!({
              id: req.id,
              ok: false,
              status: 400,
              error: result.warnings.join('；') || '没有可执行的有效作曲指令'
            })
            return
          }
          this.messages.push({
            id: `m${this.msgSeq++}`,
            role: 'system',
            text: `外部 Bridge 已应用：${plan.summary || `${result.applied} 条指令`}（可 Ctrl+Z 撤销）`,
            applied: true,
            planDescriptions: result.descriptions
          })
          this.renderMessages()
          desktop.aiBridgeRespond!({ id: req.id, ok: true, data: result })
          return
        }
        desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 400, error: `未知 Bridge 方法：${req.method}` })
      } catch (error) {
        desktop.aiBridgeRespond!({ id: req.id, ok: false, status: 500, error: error instanceof Error ? error.message : String(error) })
      }
    })
    try {
      const info = await desktop.aiBridgeInfo()
      this.bridgeStatusEl.textContent = info.enabled
        ? `本地 Bridge 就绪 · ${info.url}`
        : '桌面模式 · 本地 Codex 可直连'
    } catch {
      this.bridgeStatusEl.textContent = '桌面模式 · 本地 Codex 可直连'
    }
  }

  private mentionLabel(mention: AiMention): string {
    const project = this.host.getProject()
    if (mention.kind === 'selected-notes') {
      const count = existingNoteIds(project, this.host.getSelectedNoteIds()).length
      return `@选中音符${count ? ` (${count})` : ' (空)'}`
    }
    if (mention.kind === 'active-track') {
      const active = project.tracks.find(t => t.id === this.host.getActiveTrackId()) ?? project.tracks[0]
      return `@当前轨：${active?.name ?? '轨道'}`
    }
    if (mention.kind === 'project') return '@全工程概览'
    const track = project.tracks.find(t => t.id === mention.trackId)
    return `@轨道：${track?.name ?? mention.label ?? mention.trackId}`
  }

  private addMention(mention: AiMention): void {
    const key = mentionKey(mention)
    if (!this.mentions.some(item => mentionKey(item) === key)) {
      this.mentions.push(mention)
    }
    this.renderContextBar()
  }

  private removeMention(key: string): void {
    this.mentions = this.mentions.filter(item => mentionKey(item) !== key)
    this.renderContextBar()
  }

  private renderContextBar(): void {
    const project = this.host.getProject()
    const selectedCount = existingNoteIds(project, this.host.getSelectedNoteIds()).length
    const active = project.tracks.find(t => t.id === this.host.getActiveTrackId()) ?? project.tracks[0]
    const attachedKeys = new Set(this.mentions.map(mentionKey))

    this.mentions = this.mentions.filter(item => item.kind !== 'track' || project.tracks.some(t => t.id === item.trackId))

    this.quickBarEl.innerHTML = [
      `<button class="ai-quick-pill ${attachedKeys.has('selected-notes') ? 'attached' : ''}" data-add-mention="selected-notes" title="将当前钢琴窗选中的音符作为上下文">+ @选中音符 (${selectedCount})</button>`,
      `<button class="ai-quick-pill ${attachedKeys.has('active-track') ? 'attached' : ''}" data-add-mention="active-track" title="将当前视角轨道作为上下文">+ @当前轨：${esc(active?.name ?? '轨道')}</button>`,
      `<button class="ai-quick-pill ${attachedKeys.has('project') ? 'attached' : ''}" data-add-mention="project" title="将整个工程结构作为上下文">+ @全工程</button>`
    ].join('')

    this.chipsEl.innerHTML = this.mentions.length
      ? this.mentions.map(item => {
          const key = mentionKey(item)
          return `<span class="ai-chip">${esc(this.mentionLabel(item))}<button data-remove-mention="${esc(key)}" title="移除上下文">×</button></span>`
        }).join('')
      : '<span class="ai-chip-empty">未挂载额外上下文（输入 @ 或点上方按钮挂载音符/轨道）</span>'
  }

  private mentionCandidates(): Array<{ mention: AiMention; label: string; desc: string }> {
    const project = this.host.getProject()
    const selectedCount = existingNoteIds(project, this.host.getSelectedNoteIds()).length
    const active = project.tracks.find(t => t.id === this.host.getActiveTrackId()) ?? project.tracks[0]
    const list: Array<{ mention: AiMention; label: string; desc: string }> = [
      { mention: { kind: 'selected-notes' }, label: '@选中音符', desc: selectedCount ? `当前已选 ${selectedCount} 个音符` : '当前未选中音符' },
      { mention: { kind: 'active-track' }, label: `@当前轨 (${active?.name ?? '轨道'})`, desc: `${active?.notes.length ?? 0} 音符 · ${active?.instrument.name ?? ''}` },
      { mention: { kind: 'project' }, label: '@全工程概览', desc: `${project.tracks.length} 轨 · ${project.bpm} BPM · ${project.signature}` },
      ...project.tracks.map((track: Track, index: number) => ({
        mention: { kind: 'track' as const, trackId: track.id, label: track.name },
        label: `@${String(index + 1).padStart(2, '0')} ${track.name}`,
        desc: `${track.notes.length} 音符 · ${track.instrument.name}`
      }))
    ]
    const q = this.mentionFilter.trim().toLowerCase()
    return q ? list.filter(item => item.label.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) : list
  }

  private renderMentionPopup(): void {
    const items = this.mentionCandidates()
    if (!this.mentionPopupOpen || !items.length) {
      this.mentionMenuEl.classList.remove('open')
      return
    }
    this.mentionIndex = Math.max(0, Math.min(this.mentionIndex, items.length - 1))
    this.mentionMenuEl.innerHTML = items.map((item, idx) =>
      `<button class="ai-mention-item ${idx === this.mentionIndex ? 'active' : ''}" data-mention-pick="${idx}"><strong>${esc(item.label)}</strong><small>${esc(item.desc)}</small></button>`
    ).join('')
    this.mentionMenuEl.classList.add('open')
  }

  private closeMentionPopup(): void {
    this.mentionPopupOpen = false
    this.mentionFilter = ''
    this.mentionMenuEl.classList.remove('open')
  }

  private pickMention(index: number): void {
    const items = this.mentionCandidates()
    const chosen = items[index]
    if (!chosen) return
    this.addMention(chosen.mention)
    const pos = this.inputEl.selectionStart ?? this.inputEl.value.length
    const before = this.inputEl.value.slice(0, pos)
    const after = this.inputEl.value.slice(pos)
    const replaced = before.replace(/@[^\s@]*$/, '')
    this.inputEl.value = `${replaced}${chosen.label} ${after}`
    const nextPos = replaced.length + chosen.label.length + 1
    this.inputEl.setSelectionRange(nextPos, nextPos)
    this.resizeInput()
    this.closeMentionPopup()
    this.inputEl.focus()
  }

  private resizeInput(): void {
    const el = this.inputEl
    el.style.height = 'auto'
    const maxHeight = 220
    const next = Math.min(el.scrollHeight, maxHeight)
    el.style.height = `${Math.max(36, next)}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }

  private activeApiKey(): string {
    return this.config.mode === 'gemini' ? this.config.geminiApiKey : this.config.openaiApiKey
  }

  private activeModel(): string {
    return this.config.mode === 'gemini' ? this.config.geminiModel : this.config.openaiModel
  }

  private renderSettings(): void {
    const hasCodex = Boolean(window.desktop?.aiChat)
    const modeSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-provider-mode')!
    const codexOpt = modeSelect.querySelector<HTMLOptionElement>('option[value="codex"]')
    if (codexOpt) codexOpt.disabled = !hasCodex
    modeSelect.value = this.config.mode
    this.settingsEl.querySelector<HTMLInputElement>('#ai-base-url')!.value = this.config.baseUrl
    this.settingsEl.querySelector<HTMLInputElement>('#ai-api-key')!.value = this.activeApiKey()
    this.settingsEl.querySelector<HTMLInputElement>('#ai-model')!.value = this.activeModel()
    this.settingsEl.querySelector<HTMLInputElement>('#ai-auto-apply')!.checked = this.config.autoApply

    const isCodex = this.config.mode === 'codex'
    const isGemini = this.config.mode === 'gemini'
    const codexModelSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-codex-model')
    if (codexModelSelect) codexModelSelect.value = this.config.codexModel
    const effortSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-codex-effort')
    if (effortSelect) effortSelect.value = this.config.codexEffort
    this.settingsEl.querySelector<HTMLElement>('#ai-base-url-row')!.classList.toggle('hidden', isCodex || isGemini)
    this.settingsEl.querySelector<HTMLElement>('#ai-api-key-row')!.classList.toggle('hidden', isCodex)
    this.settingsEl.querySelector<HTMLElement>('#ai-model-row')!.classList.toggle('hidden', isCodex)
    this.settingsEl.querySelector<HTMLElement>('#ai-codex-hint')?.classList.toggle('hidden', !isCodex)
    this.settingsEl.querySelector<HTMLElement>('#ai-codex-model-row')?.classList.toggle('hidden', !isCodex)
    this.settingsEl.querySelector<HTMLElement>('#ai-codex-effort-row')?.classList.toggle('hidden', !isCodex)

    const badge = this.drawer.querySelector<HTMLElement>('#ai-mode-badge')
    if (badge) {
      const effortTag = this.config.codexEffort === 'low' ? '快速' : this.config.codexEffort === 'xhigh' ? '极限' : this.config.codexEffort === 'high' ? '深度' : '均衡'
      const modelTag = this.config.codexModel ? this.config.codexModel.replace(/^gpt-/i, '') : '默认'
      badge.textContent = isCodex ? `Codex · ${modelTag} · ${effortTag}` : isGemini ? (this.config.geminiModel || 'Gemini API') : (this.config.openaiModel || 'OpenAI API')
    }
  }

  private renderMessages(): void {
    if (!this.messages.length) {
      this.messagesEl.innerHTML = `<div class="ai-empty">
        <strong>AI 作曲</strong>
        <div class="ai-starters">
          <button data-ai-starter="在 @选中音符 上叠加一个 7 限谐七和弦（4:5:6:7），并用琉璃双簧音色写 2 小节下行应答">7 限谐七和弦 + 应答</button>
          <button data-ai-starter="分析 @当前轨 的和声与纯律比值结构，给它配一条星云丝绸 Pad 低音长音铺底新轨">分析当前轨并配 Pad 铺底</button>
          <button data-ai-starter="把工程切到 1/4-comma Meantone，并在 @当前轨 写一段 4 小节巴洛克风格对位">Meantone 4 小节对位</button>
        </div>
      </div>`
      return
    }
    const currentProject = this.host.getProject()
    this.messagesEl.innerHTML = this.messages.map(msg => {
      const mentionHtml = msg.mentions?.length
        ? `<div class="ai-msg-mentions">${msg.mentions.map(m => `<span>${esc(m)}</span>`).join('')}</div>`
        : ''
      let planHtml = ''
      if (msg.planError) {
        planHtml = `<div class="ai-plan-card error"><strong>指令解析失败</strong><p>${esc(msg.planError)}</p></div>`
      } else if (msg.plan && msg.plan.actions.length) {
        const items = (msg.planDescriptions ?? []).map(line => `<li>${esc(line)}</li>`).join('')
        const impact = summarizePlanImpact(msg.plan)
        const badges = [
          impact.added ? `+${impact.added} 音` : '',
          impact.modified ? `改 ${impact.modified} 音` : '',
          impact.deleted ? `删 ${impact.deleted} 音` : '',
          impact.other ? `${impact.other} 项设置` : ''
        ].filter(Boolean).join(' · ')
        const stale = Boolean(msg.target && msg.target.project !== currentProject && !msg.applied)
        const actionUi = msg.applied
          ? `<span class="ai-applied-tag">✓ ${esc(msg.applySummary || '已应用')}</span>`
          : stale
            ? '<span class="ai-applied-tag">已失效（旧工程）</span>'
            : `<button class="primary-button ai-apply-btn" data-apply-msg="${esc(msg.id)}">应用到工程</button>`
        planHtml = `<div class="ai-plan-card ${msg.applied ? 'applied' : ''}">
          <div class="ai-plan-head">
            <strong>${esc(msg.plan.summary || `作曲指令（${msg.plan.actions.length} 项）`)}${badges ? ` [${esc(badges)}]` : ''}</strong>
            ${actionUi}
          </div>
          ${items ? `<ul class="ai-plan-list">${items}</ul>` : ''}
        </div>`
      } else if (msg.role === 'system' && msg.planDescriptions?.length) {
        planHtml = `<ul class="ai-plan-list">${msg.planDescriptions.map(line => `<li>${esc(line)}</li>`).join('')}</ul>`
      }
      return `<article class="ai-msg ai-msg-${msg.role}">
        ${mentionHtml}
        <div class="ai-msg-body" data-msg-body="${esc(msg.id)}">${esc(msg.text)}</div>
        ${planHtml}
      </article>`
    }).join('')
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight
  }

  private setBusy(busy: boolean): void {
    this.busy = busy
    this.sendBtn.textContent = busy ? '停止' : '发送'
    this.sendBtn.classList.toggle('danger-button', busy)
    this.sendBtn.classList.toggle('primary-button', !busy)
  }

  private startThinkingStatus(messageId: string, initialText: string): void {
    this.stopThinkingStatus()
    this.thinkingMessageId = messageId
    this.thinkingBaseText = initialText
    this.thinkingStartedAt = Date.now()
    this.thinkingTimer = window.setInterval(() => this.paintThinkingStatus(), 1000)
  }

  private updateThinkingStatus(text: string): void {
    if (!this.thinkingMessageId) return
    this.thinkingBaseText = text
    this.paintThinkingStatus()
  }

  private paintThinkingStatus(): void {
    if (!this.thinkingMessageId) return
    const target = this.messages.find(item => item.id === this.thinkingMessageId)
    if (!target) return
    const sec = Math.max(0, Math.floor((Date.now() - this.thinkingStartedAt) / 1000))
    target.text = sec > 0 ? `${this.thinkingBaseText}（已用时 ${sec}s）` : this.thinkingBaseText
    const body = this.messagesEl.querySelector<HTMLElement>(`[data-msg-body="${CSS.escape(this.thinkingMessageId)}"]`)
    if (body) body.textContent = target.text
  }

  private stopThinkingStatus(): void {
    if (this.thinkingTimer !== null) {
      clearInterval(this.thinkingTimer)
      this.thinkingTimer = null
    }
    this.thinkingMessageId = null
  }

  private cancelInFlight(): void {
    this.requestSeq++
    this.stopThinkingStatus()
    if (this.activeRequestId && window.desktop?.aiCancel) {
      void window.desktop.aiCancel(this.activeRequestId)
      this.activeRequestId = null
    }
    if (this.activeAbort) {
      this.activeAbort.abort()
      this.activeAbort = null
    }
    this.setBusy(false)
  }

  private async callProvider(prompt: string, systemPrompt: string): Promise<{ text: string; sessionId?: string }> {
    if (this.config.mode === 'codex') {
      if (!window.desktop?.aiChat) throw new Error('当前为 Web 浏览器环境，请在右上角 ⚙ 切换为 Gemini 或 OpenAI 兼容 API')
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      this.activeRequestId = requestId
      const offProgress = window.desktop.onAiChatProgress?.(event => {
        if (event.requestId === requestId) this.updateThinkingStatus(event.status)
      })
      try {
        const res = await window.desktop.aiChat({
          requestId,
          prompt,
          systemPrompt,
          sessionId: this.codexSessionId,
          model: this.config.codexModel || undefined,
          effort: this.config.codexEffort
        })
        return { text: res.text, sessionId: res.sessionId }
      } finally {
        offProgress?.()
        if (this.activeRequestId === requestId) this.activeRequestId = null
      }
    }

    const apiKey = this.activeApiKey().trim()
    if (!apiKey) throw new Error('请先在 AI 设置 ⚙ 中填写当前服务的 API Key')
    const controller = new AbortController()
    this.activeAbort = controller
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, API_TIMEOUT_MS)
    try {
      if (this.config.mode === 'gemini') {
        const model = this.config.geminiModel.trim() || 'gemini-2.5-flash'
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
        const contents = [
          ...this.historyForApi.slice(-8).map(item => ({
            role: item.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: item.content }]
          })),
          { role: 'user', parts: [{ text: prompt }] }
        ]
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents
          })
        })
        if (!res.ok) throw new Error(`Gemini API 请求失败 (${res.status})：${(await res.text()).slice(0, 220)}`)
        const data = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
        const text = data.candidates?.[0]?.content?.parts?.map(part => part.text ?? '').join('') ?? ''
        if (!text.trim()) throw new Error('Gemini API 返回内容为空')
        return { text }
      }

      const base = this.config.baseUrl.replace(/\/+$/, '') || 'https://api.openai.com/v1'
      const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
      const model = this.config.openaiModel.trim() || 'gpt-4o-mini'
      const messages = [
        { role: 'system', content: systemPrompt },
        ...this.historyForApi.slice(-8),
        { role: 'user', content: prompt }
      ]
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify({ model, messages })
      })
      if (!res.ok) throw new Error(`API 请求失败 (${res.status})：${(await res.text()).slice(0, 220)}`)
      const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> }
      const text = data.choices?.[0]?.message?.content ?? ''
      if (!text.trim()) throw new Error('API 返回内容为空')
      return { text }
    } catch (error) {
      if (timedOut) throw new Error('API 请求超时（90 秒），请检查网络或切换模型重试')
      throw error
    } finally {
      clearTimeout(timeoutId)
      if (this.activeAbort === controller) this.activeAbort = null
    }
  }

  private async send(): Promise<void> {
    if (this.busy) { this.cancelInFlight(); return }
    const userText = this.inputEl.value.trim()
    if (!userText) return
    this.closeMentionPopup()
    this.syncProjectEpoch()

    if (userText.includes('@选中音符')) this.addMention({ kind: 'selected-notes' })
    if (userText.includes('@当前轨')) this.addMention({ kind: 'active-track' })
    if (userText.includes('@全工程')) this.addMention({ kind: 'project' })

    const project = this.host.getProject()
    const activeTrackId = this.host.getActiveTrackId()
    const selectedNoteIds = existingNoteIds(project, this.host.getSelectedNoteIds())
    const effectiveMentions: AiMention[] = [...this.mentions]
    const snapshot = buildAiContextSnapshot(project, activeTrackId, selectedNoteIds, effectiveMentions)
    const targetContext: ApplyTargetContext = { project, activeTrackId, selectedNoteIds: [...selectedNoteIds], aliases: snapshot.aliases }
    const mentionLabels = effectiveMentions.map(item => this.mentionLabel(item))

    this.messages.push({ id: `m${this.msgSeq++}`, role: 'user', text: userText, mentions: mentionLabels })
    this.inputEl.value = ''
    this.resizeInput()
    this.renderMessages()

    const fullPrompt = `${snapshot.text}\n\n---\n用户请求：\n${userText}`
    const systemPrompt = buildAiSystemPrompt()

    const seq = ++this.requestSeq
    this.setBusy(true)
    const thinkingId = `m${this.msgSeq++}`
    this.messages.push({ id: thinkingId, role: 'assistant', text: '正在思考并编排和音图指令…', target: targetContext })
    this.renderMessages()
    this.startThinkingStatus(thinkingId, '正在思考并编排和音图指令…')

    try {
      const reply = await this.callProvider(fullPrompt, systemPrompt)
      if (seq !== this.requestSeq) return
      this.stopThinkingStatus()
      const rawReply = reply.text
      if (reply.sessionId && this.host.getProject() === project) this.codexSessionId = reply.sessionId
      const parsed = extractAiActionPlan(rawReply)
      const descriptions = parsed.plan ? describeAiActions(parsed.plan, project, activeTrackId, snapshot.aliases) : []
      const target = this.messages.find(item => item.id === thinkingId)
      if (target) {
        target.text = parsed.displayText || (parsed.plan ? '已生成作曲方案，请确认或应用：' : rawReply)
        target.plan = parsed.plan
        target.planDescriptions = descriptions
        target.planError = parsed.error
        if (this.config.autoApply && parsed.plan && parsed.plan.actions.length) {
          const impact = summarizePlanImpact(parsed.plan)
          const destructiveDelete = selectedNoteIds.length > 0 && impact.deleted > Math.max(3, Math.floor(selectedNoteIds.length * 0.3))
          if (this.host.getProject() !== project) {
            target.applySummary = '已切换工程，未自动应用'
          } else if (destructiveDelete) {
            target.text = `${target.text}\n\n（该方案将删除 ${impact.deleted} 个音符，已暂停自动应用，请确认后点击「应用到工程」）`
          } else {
            const result = this.applyPlanToProject(parsed.plan, targetContext)
            if (result.applied > 0) {
              target.applied = true
              target.applySummary = result.warnings.length
                ? `已自动应用 ${result.applied} 项（${result.warnings.length} 条提示）`
                : `已自动应用 ${result.applied} 项`
            } else if (result.warnings.length) {
              target.planError = result.warnings.join('；')
            }
          }
        }
      }
      if (this.host.getProject() === project) {
        this.historyForApi.push({ role: 'user', content: fullPrompt }, { role: 'assistant', content: rawReply })
        if (this.historyForApi.length > 16) this.historyForApi = this.historyForApi.slice(-16)
      }
    } catch (error) {
      if (seq !== this.requestSeq) return
      const target = this.messages.find(item => item.id === thinkingId)
      const message = error instanceof Error && error.name === 'AbortError'
        ? '已取消本次请求'
        : `调用失败：${error instanceof Error ? error.message : String(error)}`
      if (target) { target.role = 'system'; target.text = message }
    } finally {
      if (seq === this.requestSeq) {
        this.stopThinkingStatus()
        this.setBusy(false)
        this.renderMessages()
      }
    }
  }

  private bindEvents(): void {
    document.querySelectorAll<HTMLElement>('[data-ai-toggle]').forEach(btn =>
      btn.addEventListener('click', () => this.toggle())
    )
    this.drawer.querySelector('#ai-close')?.addEventListener('click', () => this.toggle(false))
    this.drawer.querySelector('#ai-clear')?.addEventListener('click', () => {
      this.cancelInFlight()
      this.messages = []
      this.historyForApi = []
      this.codexSessionId = undefined
      this.renderMessages()
    })
    this.drawer.querySelector('#ai-settings-toggle')?.addEventListener('click', () => {
      this.settingsEl.classList.toggle('hidden')
      this.pasteBoxEl.classList.add('hidden')
    })
    this.drawer.querySelector('#ai-paste-toggle')?.addEventListener('click', () => {
      this.pasteBoxEl.classList.toggle('hidden')
      this.settingsEl.classList.add('hidden')
    })
    this.drawer.querySelector('#ai-copy-context')?.addEventListener('click', async () => {
      const project = this.host.getProject()
      const selectedNoteIds = existingNoteIds(project, this.host.getSelectedNoteIds())
      const snapshot = buildAiContextSnapshot(project, this.host.getActiveTrackId(), selectedNoteIds, this.mentions)
      this.lastBridgeAliases = snapshot.aliases
      const payload = `${buildAiSystemPrompt()}\n\n${snapshot.text}`
      try {
        await navigator.clipboard.writeText(payload)
        this.host.toast('已复制当前工程上下文与指令规范，可直接粘贴给外部 AI')
      } catch {
        this.host.toast('剪贴板写入受限，请手动复制', true)
      }
    })
    this.drawer.querySelector('#ai-paste-apply')?.addEventListener('click', () => {
      const textarea = this.pasteBoxEl.querySelector<HTMLTextAreaElement>('#ai-paste-input')!
      const raw = textarea.value.trim()
      if (!raw) return
      const parsed = extractAiActionPlan(raw.startsWith('{') ? `\`\`\`jidaw-actions\n${raw}\n\`\`\`` : raw)
      if (parsed.error || !parsed.plan || !parsed.plan.actions.length) {
        this.host.toast(parsed.error || '未找到有效的 jidaw-actions 指令块', true)
        return
      }
      const result = this.applyPlanToProject(parsed.plan)
      if (result.applied === 0) {
        this.host.toast(result.warnings.join('；') || '粘贴的指令没有产生有效修改', true)
        return
      }
      textarea.value = ''
      this.pasteBoxEl.classList.add('hidden')
      this.messages.push({
        id: `m${this.msgSeq++}`,
        role: 'system',
        text: `已应用粘贴指令（${result.applied} 项，可 Ctrl+Z 撤销）`,
        planDescriptions: result.descriptions
      })
      this.renderMessages()
    })

    // 设置表单同步：不同服务与不同 Base URL 隔离 API Key 与对话历史，防止凭据和上下文串漏
    const modeSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-provider-mode')!
    const codexModelSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-codex-model')
    const effortSelect = this.settingsEl.querySelector<HTMLSelectElement>('#ai-codex-effort')
    const baseUrlInput = this.settingsEl.querySelector<HTMLInputElement>('#ai-base-url')!
    const apiKeyInput = this.settingsEl.querySelector<HTMLInputElement>('#ai-api-key')!
    const modelInput = this.settingsEl.querySelector<HTMLInputElement>('#ai-model')!
    const autoApplyInput = this.settingsEl.querySelector<HTMLInputElement>('#ai-auto-apply')!

    codexModelSelect?.addEventListener('change', () => {
      const nextModel = codexModelSelect.value.trim()
      if (nextModel === this.config.codexModel) return
      this.cancelInFlight()
      this.codexSessionId = undefined
      this.config.codexModel = nextModel
      saveProviderConfig(this.config)
      this.renderSettings()
    })

    effortSelect?.addEventListener('change', () => {
      const val = effortSelect.value
      if (val === 'low' || val === 'medium' || val === 'high' || val === 'xhigh') {
        this.config.codexEffort = val
        saveProviderConfig(this.config)
        this.renderSettings()
      }
    })

    modeSelect.addEventListener('change', () => {
      const nextMode = modeSelect.value as AiProviderMode
      if (nextMode === this.config.mode) return
      this.cancelInFlight()
      this.historyForApi = []
      this.codexSessionId = undefined
      this.config.mode = nextMode
      saveProviderConfig(this.config)
      this.renderSettings()
    })

    const syncBaseUrl = () => {
      const nextUrl = baseUrlInput.value.trim() || 'https://api.openai.com/v1'
      const nextOrigin = urlOrigin(nextUrl)
      if (nextOrigin !== this.config.openaiKeyOrigin) {
        this.cancelInFlight()
        this.historyForApi = []
        this.config.openaiApiKey = ''
        this.config.openaiKeyOrigin = nextOrigin
        apiKeyInput.value = ''
      }
      this.config.baseUrl = nextUrl
      saveProviderConfig(this.config)
    }
    baseUrlInput.addEventListener('input', syncBaseUrl)
    baseUrlInput.addEventListener('change', () => {
      syncBaseUrl()
      this.renderSettings()
    })

    apiKeyInput.addEventListener('input', () => {
      if (this.config.mode === 'gemini') {
        this.config.geminiApiKey = apiKeyInput.value
      } else if (this.config.mode === 'openai-compatible') {
        this.config.openaiApiKey = apiKeyInput.value
        this.config.openaiKeyOrigin = urlOrigin(baseUrlInput.value.trim() || this.config.baseUrl)
      }
      saveProviderConfig(this.config)
    })

    modelInput.addEventListener('input', () => {
      if (this.config.mode === 'gemini') this.config.geminiModel = modelInput.value.trim()
      else if (this.config.mode === 'openai-compatible') this.config.openaiModel = modelInput.value.trim()
      saveProviderConfig(this.config)
      this.renderSettings()
    })

    autoApplyInput.addEventListener('change', () => {
      this.config.autoApply = autoApplyInput.checked
      saveProviderConfig(this.config)
    })

    this.quickBarEl.addEventListener('click', event => {
      const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-add-mention]')
      const kind = btn?.dataset.addMention
      if (kind === 'selected-notes' || kind === 'active-track' || kind === 'project') {
        const key = kind
        if (this.mentions.some(m => mentionKey(m) === key)) this.removeMention(key)
        else this.addMention({ kind })
      }
    })
    this.chipsEl.addEventListener('click', event => {
      const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-remove-mention]')
      if (btn?.dataset.removeMention) this.removeMention(btn.dataset.removeMention)
    })

    this.messagesEl.addEventListener('click', event => {
      const starter = (event.target as HTMLElement).closest<HTMLElement>('[data-ai-starter]')
      if (starter?.dataset.aiStarter) {
        this.inputEl.value = starter.dataset.aiStarter
        this.resizeInput()
        this.inputEl.focus()
        return
      }
      const applyBtn = (event.target as HTMLElement).closest<HTMLElement>('[data-apply-msg]')
      if (applyBtn?.dataset.applyMsg) {
        const msg = this.messages.find(item => item.id === applyBtn.dataset.applyMsg)
        if (!msg?.plan || msg.applied) return
        const result = this.applyPlanToProject(msg.plan, msg.target)
        if (result.applied > 0) {
          msg.applied = true
          msg.applySummary = result.warnings.length
            ? `已应用 ${result.applied} 项（${result.warnings.length} 条提示）`
            : `已应用 ${result.applied} 项`
        } else if (result.warnings.length) {
          this.host.toast(result.warnings.join('；'), true)
        }
        this.renderMessages()
      }
    })

    this.mentionMenuEl.addEventListener('click', event => {
      const item = (event.target as HTMLElement).closest<HTMLElement>('[data-mention-pick]')
      if (item?.dataset.mentionPick) this.pickMention(Number(item.dataset.mentionPick))
    })

    this.inputEl.addEventListener('input', () => {
      this.resizeInput()
      const pos = this.inputEl.selectionStart ?? this.inputEl.value.length
      const before = this.inputEl.value.slice(0, pos)
      const match = before.match(/(?:^|\s)@([^\s@]*)$/)
      if (match) {
        this.mentionPopupOpen = true
        this.mentionFilter = match[1]
        this.mentionIndex = 0
        this.renderMentionPopup()
      } else if (this.mentionPopupOpen) {
        this.closeMentionPopup()
      }
    })

    this.inputEl.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (this.mentionPopupOpen) {
        const count = this.mentionCandidates().length
        if (event.key === 'ArrowDown') { event.preventDefault(); this.mentionIndex = (this.mentionIndex + 1) % Math.max(1, count); this.renderMentionPopup(); return }
        if (event.key === 'ArrowUp') { event.preventDefault(); this.mentionIndex = (this.mentionIndex - 1 + Math.max(1, count)) % Math.max(1, count); this.renderMentionPopup(); return }
        if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); this.pickMention(this.mentionIndex); return }
        if (event.key === 'Escape') { event.preventDefault(); this.closeMentionPopup(); return }
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        void this.send()
      }
    })

    this.sendBtn.addEventListener('click', () => { void this.send() })
  }
}
