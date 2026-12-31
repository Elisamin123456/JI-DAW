import type { AudioEngine, SpectrumSnapshot } from './audio'
import {
  BUILTIN_TONNETZ_CHORD_SHAPES,
  buildTonnetzGrid,
  directedEdgeTag,
  matchFrequenciesOnTonnetz,
  normalizeCustomChordOffsets,
  parseGeneratorRatio,
  previewCustomChordShape,
  relationDisplayLabel,
  relationTooltip,
  tonnetzStep,
  TONNETZ_PRESETS,
  TONNETZ_RELATION_STYLES,
  type GeneratorRatio,
  type TonnetzAnchor,
  type TonnetzChord,
  type TonnetzChordEdge,
  type TonnetzChordShape,
  type TonnetzPitchNode,
  type TonnetzRelationKind,
  type TonnetzTriad
} from './tonnetz'
import { tuningFrequencyName, tuningGrid, tuningPitches, tuningTonicFrequency } from './tuning'
import { activeScaleDefinitionAtBeat, scaleGuideLinesForDefinition } from './scale-definitions'
import type { JiProject, ScaleDefinition } from './types'

export type ToolTab = 'tonnetz' | 'spectrum'

export interface SelectedNoteAnchor extends TonnetzAnchor {
  noteId: string
  trackId: string
  beat: number
  duration: number
}

export interface ToolsWindowCallbacks {
  getProject: () => JiProject
  getAudio: () => AudioEngine
  getActiveTrackId: () => string
  getSoundingFrequencies: () => number[]
  getSelectedAnchor?: () => SelectedNoteAnchor | null
  auditionFrequencies: (frequencies: number[]) => void
  writeNoteFromTonnetz: (node: TonnetzPitchNode, anchor: SelectedNoteAnchor | null) => void
  writeChordFromTonnetz: (chord: TonnetzChord, genX: GeneratorRatio, genY: GeneratorRatio, anchor: SelectedNoteAnchor | null) => void
  onToast: (message: string, isError?: boolean) => void
}

interface HitTarget {
  type: 'node' | 'chord'
  node?: TonnetzPitchNode
  chord?: TonnetzChord
}

type SelectedTonnetzTarget =
  | { type: 'node'; key: string }
  | { type: 'chord'; id: string }

const LOG_MIN_HZ = Math.log10(20)
const LOG_MAX_HZ = Math.log10(20000)
const MIN_DB = -90
const MAX_DB = 0
const CUSTOM_SHAPES_STORAGE_KEY = 'jidaw-tonnetz-custom-shapes-v1'
const CUSTOM_SHAPE_COLORS = ['#7ce3d2', '#f7b2d9', '#a5d66f', '#ffd27d', '#98b4ff', '#ff9e85']

// 只提示分母不超过 16 的八度等价简比，包含跨八度边界的 1/1。
export function spectrumRatio(hz: number, tonicHz: number) {
  const octaves = Math.log2(hz / tonicHz)
  const value = 2 ** (octaves - Math.floor(octaves))
  for (let d = 1; d <= 16; d++) {
    const n = Math.round(value * d)
    if (Math.abs(1200 * Math.log2(value * d / n)) <= 5 + 1e-9) {
      return { label: n === 2 * d ? '1/1' : `${n}/${d}`, frequency: tonicHz * 2 ** Math.floor(octaves) * n / d }
    }
  }
}

function setPressed(button: HTMLButtonElement | null | undefined, on: boolean) {
  if (!button) return
  button.classList.toggle('active', on)
  button.setAttribute('aria-pressed', String(on))
}

function escapeHtml(text: string): string {
  const map: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }
  return text.replace(/[<>&"]/g, ch => map[ch] || ch)
}

function loadCustomShapes(): TonnetzChordShape[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CUSTOM_SHAPES_STORAGE_KEY) : null
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: TonnetzChordShape[] = []
    for (const item of parsed) {
      if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || !Array.isArray(item.offsets)) continue
      const offsets = normalizeCustomChordOffsets(item.offsets)
      if (offsets.length < 2) continue
      out.push({
        id: item.id,
        name: item.name.slice(0, 24),
        suffix: typeof item.suffix === 'string' ? item.suffix.slice(0, 18) : item.name.slice(0, 18),
        offsets,
        color: typeof item.color === 'string' ? item.color : CUSTOM_SHAPE_COLORS[out.length % CUSTOM_SHAPE_COLORS.length],
        defaultVisible: true,
        builtin: false
      })
    }
    return out
  } catch {
    return []
  }
}

function saveCustomShapes(shapes: ReadonlyArray<TonnetzChordShape>): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(CUSTOM_SHAPES_STORAGE_KEY, JSON.stringify(shapes))
  } catch {
    // 忽略受限环境存储异常
  }
}

export class ToolsWindowController {
  private root: HTMLElement
  private tonnetzView: HTMLElement
  private spectrumView: HTMLElement
  private tonnetzCanvas: HTMLCanvasElement
  private spectrumCanvas: HTMLCanvasElement
  private anchorBadgeEl: HTMLElement | null
  private presetSelect: HTMLSelectElement
  private genXInput: HTMLInputElement
  private genYInput: HTMLInputElement
  private writeBtn: HTMLButtonElement
  private shapesBtn: HTMLButtonElement | null
  private shapesPopover: HTMLElement | null
  private shapesListEl: HTMLElement | null
  private customBarEl: HTMLElement | null
  private customStatusEl: HTMLElement | null
  private customNameInput: HTMLInputElement | null
  private customSaveBtn: HTMLButtonElement | null
  private legendEl: HTMLElement
  private readoutEl: HTMLElement
  private specSourceSelect: HTMLSelectElement
  private specFftSelect: HTMLSelectElement
  private specPeakHoldBtn: HTMLButtonElement
  private specReadoutEl: HTMLElement

  private openState = false
  private activeTab: ToolTab = 'tonnetz'
  private showRatios = false
  private showTrail = false
  private trail: Array<{ triad: TonnetzTriad; step: string | null }> = []
  private lastPlaying = ''
  private trailContext = ''
  private trailOutput = document.getElementById('tonnetz-path') as HTMLElement
  private clearTrailBtn = document.getElementById('tonnetz-clear') as HTMLButtonElement
  private beat = 0
  private scale?: ScaleDefinition['nodes']
  private scaleTonic?: number
  private scaleNodes = new Set<string>()
  private rafId = 0

  // 1/1 锚点与选中态
  private activeAnchor: SelectedNoteAnchor | null = null
  private lastAnchorNoteId = ''
  private selectedTarget: SelectedTonnetzTarget | null = null

  // 和弦图形与自定义录制
  private customShapes: TonnetzChordShape[] = loadCustomShapes()
  private visibleShapeIds = new Set<string>([
    ...BUILTIN_TONNETZ_CHORD_SHAPES.filter(s => s.defaultVisible).map(s => s.id),
    ...this.customShapes.map(s => s.id)
  ])
  private shapesPopoverOpen = false
  private customizingShape = false
  private customPoints: Array<[number, number]> = []

  // 音网状态
  private genX: GeneratorRatio = TONNETZ_PRESETS[0].x
  private genY: GeneratorRatio = TONNETZ_PRESETS[0].y
  private panX = 0
  private panY = 0
  private cellSize = 118
  private visibleRelations = new Set<TonnetzRelationKind>(['P', 'L', 'R', 'rootX', 'rootY'])
  private hovered: HitTarget | null = null
  private draggingLattice = false
  private dragMoved = false
  private dragStartX = 0
  private dragStartY = 0
  private dragOriginPanX = 0
  private dragOriginPanY = 0

  // 音网格点缓存
  private gridCacheKey = ''
  private cachedGrid: ReturnType<typeof buildTonnetzGrid> | null = null

  // 频谱状态
  private specSource = 'master'
  private specFftSize = 2048
  private specPeakHold = true
  private specFrozen = false
  private specGuides = false
  private specFrame: SpectrumSnapshot | null = null
  private freezeBtn = document.getElementById('spectrum-freeze') as HTMLButtonElement
  private clearPeakBtn = document.getElementById('spectrum-clear-peak') as HTMLButtonElement
  private peakHoldBins: Float32Array | null = null
  private smoothBins: Float32Array | null = null
  private specHoverX = -1
  private specHoverY = -1

  // 浮窗拖拽与缩放
  private positioned = false
  private winLeft = 0
  private winTop = 0
  private winWidth = 840
  private winHeight = 560

  constructor(private callbacks: ToolsWindowCallbacks) {
    this.root = document.getElementById('tools-window') as HTMLElement
    this.tonnetzView = document.getElementById('tool-view-tonnetz') as HTMLElement
    this.spectrumView = document.getElementById('tool-view-spectrum') as HTMLElement
    this.tonnetzCanvas = document.getElementById('tonnetz-canvas') as HTMLCanvasElement
    this.spectrumCanvas = document.getElementById('spectrum-canvas') as HTMLCanvasElement
    this.anchorBadgeEl = document.getElementById('tonnetz-anchor-badge')
    this.presetSelect = document.getElementById('tonnetz-preset') as HTMLSelectElement
    this.genXInput = document.getElementById('tonnetz-gen-x') as HTMLInputElement
    this.genYInput = document.getElementById('tonnetz-gen-y') as HTMLInputElement
    this.writeBtn = document.getElementById('tonnetz-write-btn') as HTMLButtonElement
    this.shapesBtn = document.getElementById('tonnetz-shapes-btn') as HTMLButtonElement | null
    this.shapesPopover = document.getElementById('tonnetz-shapes-popover')
    this.shapesListEl = document.getElementById('tonnetz-shapes-list')
    this.customBarEl = document.getElementById('tonnetz-custom-bar')
    this.customStatusEl = document.getElementById('tonnetz-custom-status')
    this.customNameInput = document.getElementById('tonnetz-custom-name') as HTMLInputElement | null
    this.customSaveBtn = document.getElementById('tonnetz-custom-save') as HTMLButtonElement | null
    this.legendEl = document.getElementById('tonnetz-legend') as HTMLElement
    this.readoutEl = document.getElementById('tonnetz-readout') as HTMLElement
    this.specSourceSelect = document.getElementById('spectrum-source') as HTMLSelectElement
    this.specFftSelect = document.getElementById('spectrum-fft') as HTMLSelectElement
    this.specPeakHoldBtn = document.getElementById('spectrum-peak-hold') as HTMLButtonElement
    this.specReadoutEl = document.getElementById('spectrum-readout') as HTMLElement

    this.initControls()
    this.initWindowDragAndResize()
    this.initTonnetzPointer()
    this.initSpectrumPointer()
    this.renderLegend()
    this.syncPresetUi()
    this.syncAnchor(false)
    this.syncWriteButton()
    this.renderShapesList()
    this.updateTonnetzReadout()
  }

  isOpen(): boolean {
    return this.openState
  }

  isCustomizingShape(): boolean {
    return this.customizingShape
  }

  cancelCustomization(): void {
    if (!this.customizingShape) return
    this.customizingShape = false
    this.customPoints = []
    this.customBarEl?.classList.add('hidden')
    if (this.customNameInput) this.customNameInput.value = ''
    this.syncCustomBar()
  }

  open(tab?: ToolTab): void {
    if (tab) this.activeTab = tab
    this.openState = true
    this.root.classList.remove('hidden')
    if (!this.positioned) this.centerWindow()
    else this.clampWindowToViewport()
    this.syncAnchor(true)
    this.syncTabUi()
    this.refreshTrackSources()
    this.renderShapesList()
    this.syncToggleButtons()
    this.startLoop()
  }

  close(): void {
    if (!this.openState) return
    this.cancelCustomization()
    this.setShapesPopoverOpen(false)
    this.openState = false
    this.root.classList.add('hidden')
    this.stopLoop()
    this.syncToggleButtons()
  }

  toggle(tab?: ToolTab): void {
    if (this.openState && (!tab || tab === this.activeTab)) this.close()
    else this.open(tab)
  }

  setPosition(beat: number): void {
    this.beat = beat
  }

  refreshContext(): void {
    if (!this.openState) return
    this.syncAnchor(false)
    this.gridCacheKey = ''
    this.refreshTrackSources()
    this.renderShapesList()
  }

  private allChordShapes(): TonnetzChordShape[] {
    return [...BUILTIN_TONNETZ_CHORD_SHAPES, ...this.customShapes]
  }

  private activeChordShapes(): TonnetzChordShape[] {
    return this.allChordShapes().filter(shape => this.visibleShapeIds.has(shape.id))
  }

  private syncAnchor(recenterOnChange: boolean): void {
    const next = this.callbacks.getSelectedAnchor?.() ?? null
    const nextId = next?.noteId ?? ''
    const changed = nextId !== this.lastAnchorNoteId
      || (next?.frequency ?? 0) !== (this.activeAnchor?.frequency ?? 0)
      || (next?.label ?? '') !== (this.activeAnchor?.label ?? '')
    this.activeAnchor = next
    this.lastAnchorNoteId = nextId
    if (changed) {
      this.gridCacheKey = ''
      if (recenterOnChange && next) {
        this.panX = 0
        this.panY = 0
      }
    }
    this.updateAnchorBadge()
  }

  private updateAnchorBadge(): void {
    if (!this.anchorBadgeEl) return
    if (this.activeAnchor) {
      const label = this.activeAnchor.label ?? `${this.activeAnchor.step}${this.activeAnchor.octave}`
      this.anchorBadgeEl.textContent = `1/1: ${label}`
      this.anchorBadgeEl.classList.add('note-locked')
      this.anchorBadgeEl.title = `已锁定选中单音 ${label} (${this.activeAnchor.frequency.toFixed(2)} Hz) 为 1/1 原点`
    } else {
      const origin = this.cachedGrid?.nodeMap.get('0,0')
      const project = this.callbacks.getProject()
      const tonicHz = tuningTonicFrequency(project)
      const label = origin?.displayName ?? tuningFrequencyName(tonicHz, project, tuningPitches(project))
      this.anchorBadgeEl.textContent = `1/1: ${label}`
      this.anchorBadgeEl.classList.remove('note-locked')
      this.anchorBadgeEl.title = `当前工程主音 ${label} (${tonicHz.toFixed(2)} Hz) 为 1/1 原点；选中钢琴窗单音打开即自动锁定`
    }
  }

  private resolveSelectedTarget(): HitTarget | null {
    if (!this.selectedTarget || !this.cachedGrid) return null
    if (this.selectedTarget.type === 'node') {
      const node = this.cachedGrid.nodeMap.get(this.selectedTarget.key)
      return node ? { type: 'node', node } : null
    }
    const chord = this.cachedGrid.chordMap.get(this.selectedTarget.id)
    return chord ? { type: 'chord', chord } : null
  }

  private syncWriteButton(): void {
    if (!this.writeBtn) return
    const target = this.resolveSelectedTarget()
    const ready = !this.customizingShape && Boolean(target)
    this.writeBtn.disabled = !ready
    if (!target) {
      this.writeBtn.textContent = '写入钢琴窗'
      this.writeBtn.title = '先在音网中点选一个单音或和弦，再点击写入钢琴窗'
    } else if (target.type === 'node' && target.node) {
      this.writeBtn.textContent = `写入 ${target.node.displayName}`
      this.writeBtn.title = `将选中单音 ${target.node.displayName} (${target.node.ratioText}) 写入钢琴窗`
    } else if (target.type === 'chord' && target.chord) {
      this.writeBtn.textContent = `写入 ${target.chord.displayName}`
      this.writeBtn.title = `将选中和弦 ${target.chord.displayName} (${target.chord.harmonicRatio}) 写入钢琴窗`
    }
  }

  private setShapesPopoverOpen(open: boolean): void {
    this.shapesPopoverOpen = open
    this.shapesPopover?.classList.toggle('hidden', !open)
    if (this.shapesBtn) {
      this.shapesBtn.classList.toggle('active', open)
      this.shapesBtn.setAttribute('aria-expanded', String(open))
    }
    if (open) this.renderShapesList()
  }

  private renderShapesList(): void {
    if (!this.shapesListEl) return
    const project = this.callbacks.getProject()
    const tonicHz = tuningTonicFrequency(project)
    const originNode = this.cachedGrid?.nodeMap.get('0,0')
    const anchor: TonnetzAnchor = this.activeAnchor ?? {
      frequency: originNode?.frequency ?? tonicHz,
      step: originNode?.spelling?.[0] ?? 'C',
      accidental: 0,
      octave: originNode?.octave ?? 4
    }
    const shapes = this.allChordShapes()
    this.shapesListEl.innerHTML = shapes.map(shape => {
      const visible = this.visibleShapeIds.has(shape.id)
      const preview = previewCustomChordShape(shape.offsets, anchor, this.genX, this.genY)
      const ratioText = preview ? preview.harmonicRatio : `${shape.offsets.length}音`
      const del = shape.builtin ? '' : `<button type="button" class="tonnetz-shape-del" data-shape-del="${escapeHtml(shape.id)}" title="删除自定义和弦">×</button>`
      return `<label class="tonnetz-shape-row ${visible ? 'visible' : ''}" style="--shape-color:${shape.color}">
        <input type="checkbox" data-shape-toggle="${escapeHtml(shape.id)}" ${visible ? 'checked' : ''} />
        <i class="tonnetz-shape-dot"></i>
        <span class="tonnetz-shape-name">${escapeHtml(shape.name)}${shape.suffix && !shape.name.includes(shape.suffix) ? ` <small>${escapeHtml(shape.suffix)}</small>` : ''}</span>
        <span class="tonnetz-shape-meta">${ratioText}</span>
        ${del}
      </label>`
    }).join('')

    this.shapesListEl.querySelectorAll<HTMLInputElement>('[data-shape-toggle]').forEach(input => {
      input.addEventListener('change', () => {
        const id = input.dataset.shapeToggle!
        if (input.checked) this.visibleShapeIds.add(id)
        else this.visibleShapeIds.delete(id)
        this.gridCacheKey = ''
        this.renderShapesList()
        this.updateShapesBtnLabel()
      })
    })
    this.shapesListEl.querySelectorAll<HTMLButtonElement>('[data-shape-del]').forEach(btn => {
      btn.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        const id = btn.dataset.shapeDel!
        this.customShapes = this.customShapes.filter(s => s.id !== id)
        this.visibleShapeIds.delete(id)
        saveCustomShapes(this.customShapes)
        this.gridCacheKey = ''
        this.renderShapesList()
        this.updateShapesBtnLabel()
      })
    })
    this.updateShapesBtnLabel()
  }

  private updateShapesBtnLabel(): void {
    if (!this.shapesBtn) return
    const count = this.activeChordShapes().length
    this.shapesBtn.textContent = `和弦形 (${count}) ▾`
  }

  private enterCustomShapeMode(): void {
    this.setShapesPopoverOpen(false)
    this.customizingShape = true
    this.customPoints = []
    this.selectedTarget = null
    this.syncWriteButton()
    this.customBarEl?.classList.remove('hidden')
    if (this.customNameInput) this.customNameInput.value = ''
    this.syncCustomBar()
  }

  private syncCustomBar(): void {
    if (!this.customStatusEl || !this.customSaveBtn) return
    if (this.customPoints.length < 2) {
      this.customStatusEl.textContent = this.customPoints.length === 0
        ? '在画布上点选 2 个及以上单音组成和弦'
        : '已选 1 音，请再点选至少 1 个单音'
      this.customSaveBtn.disabled = true
      return
    }
    const anchor = this.currentGridAnchor()
    const preview = previewCustomChordShape(this.customPoints, anchor, this.genX, this.genY)
    this.customStatusEl.textContent = preview
      ? `已选 ${this.customPoints.length} 音 · ${preview.harmonicRatio}`
      : `已选 ${this.customPoints.length} 音`
    this.customSaveBtn.disabled = !preview
  }

  private saveCurrentCustomShape(): void {
    const offsets = normalizeCustomChordOffsets(this.customPoints)
    if (offsets.length < 2) return
    const rawSuffix = (this.customNameInput?.value ?? '').trim()
    const index = this.customShapes.length + 1
    const suffix = rawSuffix || `(${offsets.length})`
    const name = rawSuffix || `自定义 ${index}`
    const shape: TonnetzChordShape = {
      id: `custom-${Date.now().toString(36)}-${index}`,
      name,
      suffix,
      offsets,
      color: CUSTOM_SHAPE_COLORS[(index - 1) % CUSTOM_SHAPE_COLORS.length],
      defaultVisible: true,
      builtin: false
    }
    this.customShapes = [...this.customShapes, shape]
    this.visibleShapeIds.add(shape.id)
    saveCustomShapes(this.customShapes)
    this.gridCacheKey = ''
    this.cancelCustomization()
    this.renderShapesList()
    this.callbacks.onToast(`已添加自定义和弦形「${shape.name}」`)
  }

  private syncToggleButtons(): void {
    document.querySelectorAll<HTMLElement>('[data-tools-toggle]').forEach(btn => {
      btn.classList.toggle('active', this.openState)
      btn.setAttribute('aria-expanded', String(this.openState))
    })
  }

  private centerWindow(): void {
    const maxW = Math.max(460, window.innerWidth - 36)
    const maxH = Math.max(360, window.innerHeight - 110)
    this.winWidth = Math.min(860, maxW)
    this.winHeight = Math.min(560, maxH)
    this.winLeft = Math.max(16, Math.round((window.innerWidth - this.winWidth) * .5))
    this.winTop = Math.max(58, Math.round((window.innerHeight - this.winHeight - 40) * .5))
    this.positioned = true
    this.applyWindowRect()
  }

  private clampWindowToViewport(): void {
    const maxW = Math.max(400, window.innerWidth - 24)
    const maxH = Math.max(300, window.innerHeight - 72)
    this.winWidth = Math.min(Math.max(420, this.winWidth), maxW)
    this.winHeight = Math.min(Math.max(320, this.winHeight), maxH)
    this.winLeft = Math.min(Math.max(8, this.winLeft), Math.max(8, window.innerWidth - this.winWidth - 8))
    this.winTop = Math.min(Math.max(8, this.winTop), Math.max(8, window.innerHeight - this.winHeight - 8))
    this.applyWindowRect()
  }

  private applyWindowRect(): void {
    this.root.style.left = `${this.winLeft}px`
    this.root.style.top = `${this.winTop}px`
    this.root.style.width = `${this.winWidth}px`
    this.root.style.height = `${this.winHeight}px`
  }

  private initControls(): void {
    this.presetSelect.innerHTML = TONNETZ_PRESETS.map(p => `<option value="${p.id}">${p.label}</option>`).join('') + '<option value="custom">自定义</option>'
    this.root.querySelectorAll<HTMLButtonElement>('[data-tool-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.toolTab as ToolTab
        if (tab === 'tonnetz' || tab === 'spectrum') {
          this.activeTab = tab
          this.syncTabUi()
          if (tab === 'spectrum') this.refreshTrackSources()
        }
      })
    })
    document.getElementById('tools-close')?.addEventListener('click', () => this.close())

    this.presetSelect.addEventListener('change', () => {
      const preset = TONNETZ_PRESETS.find(item => item.id === this.presetSelect.value)
      if (!preset) return
      this.genX = preset.x
      this.genY = preset.y
      this.gridCacheKey = ''
      this.syncPresetUi()
      this.renderLegend()
      this.renderShapesList()
      this.updateTonnetzReadout()
    })

    const applyGeneratorInput = (axis: 'x' | 'y', input: HTMLInputElement) => {
      const parsed = parseGeneratorRatio(input.value)
      if (!parsed) {
        input.value = axis === 'x' ? this.genX.label : this.genY.label
        this.callbacks.onToast('请输入有效正分数生程（如 3/2、5/4、11/4、7/4）', true)
        return
      }
      if (axis === 'x') this.genX = parsed
      else this.genY = parsed
      this.gridCacheKey = ''
      this.syncPresetUi()
      this.renderLegend()
      this.renderShapesList()
      this.updateTonnetzReadout()
    }
    this.genXInput.addEventListener('change', () => applyGeneratorInput('x', this.genXInput))
    this.genYInput.addEventListener('change', () => applyGeneratorInput('y', this.genYInput))

    document.getElementById('tonnetz-reset')?.addEventListener('click', () => {
      this.panX = 0
      this.panY = 0
      this.cellSize = 118
      this.gridCacheKey = ''
    })

    this.shapesBtn?.addEventListener('click', event => {
      event.stopPropagation()
      this.setShapesPopoverOpen(!this.shapesPopoverOpen)
    })
    document.getElementById('tonnetz-add-custom')?.addEventListener('click', () => this.enterCustomShapeMode())
    this.customSaveBtn?.addEventListener('click', () => this.saveCurrentCustomShape())
    document.getElementById('tonnetz-custom-cancel')?.addEventListener('click', () => this.cancelCustomization())
    this.customNameInput?.addEventListener('keydown', event => {
      if (event.key === 'Enter' && this.customSaveBtn && !this.customSaveBtn.disabled) {
        event.preventDefault()
        this.saveCurrentCustomShape()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        this.cancelCustomization()
      }
    })

    this.writeBtn.addEventListener('click', () => this.commitSelectedToPianoRoll())

    const mode = document.getElementById('tonnetz-mode') as HTMLButtonElement | null
    mode?.addEventListener('click', () => {
      this.showRatios = !this.showRatios
      mode.textContent = this.showRatios ? '谐波比' : '和弦名'
      setPressed(mode, this.showRatios)
    })
    const trail = document.getElementById('tonnetz-trail') as HTMLButtonElement | null
    trail?.addEventListener('click', () => {
      this.showTrail = !this.showTrail
      setPressed(trail, this.showTrail)
      this.lastPlaying = ''
      this.updateTrailReadout()
    })
    this.clearTrailBtn?.addEventListener('click', () => {
      this.trail = []
      this.updateTrailReadout()
    })

    this.specSourceSelect.addEventListener('change', () => {
      this.specSource = this.specSourceSelect.value
      this.resetSpectrum()
    })
    this.specFftSelect.addEventListener('change', () => {
      this.specFftSize = Number(this.specFftSelect.value) || 2048
      this.resetSpectrum()
    })
    this.specPeakHoldBtn.addEventListener('click', () => {
      this.specPeakHold = !this.specPeakHold
      setPressed(this.specPeakHoldBtn, this.specPeakHold)
      if (!this.specPeakHold) this.peakHoldBins = null
    })
    this.clearPeakBtn?.addEventListener('click', () => { this.peakHoldBins = null })
    this.freezeBtn?.addEventListener('click', () => this.setFrozen(!this.specFrozen))
    const guides = document.getElementById('spectrum-guides') as HTMLButtonElement | null
    guides?.addEventListener('click', () => {
      this.specGuides = !this.specGuides
      setPressed(guides, this.specGuides)
    })

    window.addEventListener('resize', () => {
      if (this.openState) this.clampWindowToViewport()
    })
  }

  private commitSelectedToPianoRoll(): void {
    const target = this.resolveSelectedTarget()
    if (!target) return
    if (target.type === 'node' && target.node) {
      if (!target.node.audible) {
        this.callbacks.onToast(`${target.node.displayName} (${target.node.ratioText}) 超出 8–24000 Hz 有效范围，无法写入`, true)
        return
      }
      this.callbacks.writeNoteFromTonnetz(target.node, this.activeAnchor)
    } else if (target.type === 'chord' && target.chord) {
      if (!target.chord.audible) {
        this.callbacks.onToast(`${target.chord.displayName} 含超出 8–24000 Hz 范围的音，无法写入`, true)
        return
      }
      this.callbacks.writeChordFromTonnetz(target.chord, this.genX, this.genY, this.activeAnchor)
    }
  }

  private syncTabUi(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-tool-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.toolTab === this.activeTab)
    })
    this.tonnetzView.classList.toggle('hidden', this.activeTab !== 'tonnetz')
    this.spectrumView.classList.toggle('hidden', this.activeTab !== 'spectrum')
  }

  private syncPresetUi(): void {
    this.genXInput.value = this.genX.label
    this.genYInput.value = this.genY.label
    const matched = TONNETZ_PRESETS.find(p => p.x.label === this.genX.label && p.y.label === this.genY.label)
    this.presetSelect.value = matched ? matched.id : 'custom'
  }

  private renderLegend(): void {
    this.legendEl.innerHTML = TONNETZ_RELATION_STYLES.map(style => {
      const on = this.visibleRelations.has(style.kind)
      const label = relationDisplayLabel(style.kind, this.genX, this.genY)
      const tip = relationTooltip(style.kind, this.genX, this.genY)
      const dashAttr = style.dash.join(' ')
      return `<button type="button" class="tonnetz-legend-pill ${on ? 'active' : ''}" data-rel="${style.kind}" title="${tip}" style="--rel-color:${style.color}"><svg class="tonnetz-legend-swatch" width="24" height="8" viewBox="0 0 24 8" aria-hidden="true"><line x1="1" y1="4" x2="23" y2="4" stroke="${style.color}" stroke-width="2" stroke-linecap="round" stroke-dasharray="${dashAttr}"/></svg><span>${label}</span></button>`
    }).join('')
    this.legendEl.querySelectorAll<HTMLButtonElement>('[data-rel]').forEach(btn => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.rel as TonnetzRelationKind
        if (this.visibleRelations.has(kind)) this.visibleRelations.delete(kind)
        else this.visibleRelations.add(kind)
        btn.classList.toggle('active', this.visibleRelations.has(kind))
      })
    })
  }

  private refreshTrackSources(): void {
    const project = this.callbacks.getProject()
    const previous = this.specSource
    const options = ['<option value="master">主总线 (Master)</option>']
    project.tracks.forEach((track, idx) => {
      const num = String(idx + 1).padStart(2, '0')
      options.push(`<option value="${track.id}">${num} ${escapeHtml(track.name)}</option>`)
    })
    this.specSourceSelect.innerHTML = options.join('')
    if (previous !== 'master' && !project.tracks.some(t => t.id === previous)) {
      this.specSource = 'master'
      this.resetSpectrum()
    }
    this.specSourceSelect.value = this.specSource
  }

  private initWindowDragAndResize(): void {
    const head = this.root.querySelector('.tools-head') as HTMLElement
    const resizeHandle = this.root.querySelector('.tools-resize-handle') as HTMLElement

    let mode: 'none' | 'move' | 'resize' = 'none'
    let startX = 0, startY = 0, origL = 0, origT = 0, origW = 0, origH = 0

    head.addEventListener('pointerdown', event => {
      if ((event.target as HTMLElement).closest?.('button,select,input')) return
      mode = 'move'
      startX = event.clientX; startY = event.clientY
      origL = this.winLeft; origT = this.winTop
      head.setPointerCapture(event.pointerId)
    })
    head.addEventListener('pointermove', event => {
      if (mode !== 'move') return
      this.winLeft = origL + (event.clientX - startX)
      this.winTop = origT + (event.clientY - startY)
      this.clampWindowToViewport()
    })
    const stopMove = () => { if (mode === 'move') mode = 'none' }
    head.addEventListener('pointerup', stopMove)
    head.addEventListener('pointercancel', stopMove)

    resizeHandle.addEventListener('pointerdown', event => {
      event.preventDefault()
      event.stopPropagation()
      mode = 'resize'
      startX = event.clientX; startY = event.clientY
      origW = this.winWidth; origH = this.winHeight
      resizeHandle.setPointerCapture(event.pointerId)
    })
    resizeHandle.addEventListener('pointermove', event => {
      if (mode !== 'resize') return
      this.winWidth = origW + (event.clientX - startX)
      this.winHeight = origH + (event.clientY - startY)
      this.clampWindowToViewport()
    })
    const stopResize = () => { if (mode === 'resize') mode = 'none' }
    resizeHandle.addEventListener('pointerup', stopResize)
    resizeHandle.addEventListener('pointercancel', stopResize)
  }

  private initTonnetzPointer(): void {
    const canvas = this.tonnetzCanvas

    canvas.addEventListener('pointerdown', event => {
      if (this.shapesPopoverOpen) this.setShapesPopoverOpen(false)
      if (event.button !== 0 && event.button !== 1) return
      this.draggingLattice = true
      this.dragMoved = false
      this.dragStartX = event.clientX
      this.dragStartY = event.clientY
      this.dragOriginPanX = this.panX
      this.dragOriginPanY = this.panY
      canvas.setPointerCapture(event.pointerId)
    })

    canvas.addEventListener('pointermove', event => {
      const rect = canvas.getBoundingClientRect()
      const mx = event.clientX - rect.left
      const my = event.clientY - rect.top
      if (this.draggingLattice) {
        const dx = event.clientX - this.dragStartX
        const dy = event.clientY - this.dragStartY
        if (Math.hypot(dx, dy) > 4) this.dragMoved = true
        if (this.dragMoved) {
          this.panX = this.dragOriginPanX + dx
          this.panY = this.dragOriginPanY + dy
          canvas.style.cursor = 'grabbing'
          return
        }
      }
      this.hovered = this.hitTestTonnetz(mx, my, rect.width, rect.height)
      canvas.style.cursor = this.hovered ? 'pointer' : 'grab'
      this.updateTonnetzReadout()
    })

    const finishPointer = (event: PointerEvent, allowClick: boolean) => {
      if (!this.draggingLattice) return
      const wasDrag = this.dragMoved
      this.draggingLattice = false
      this.dragMoved = false
      canvas.style.cursor = this.hovered ? 'pointer' : 'grab'
      if (!allowClick || wasDrag || event.button !== 0) return

      const rect = canvas.getBoundingClientRect()
      const hit = this.hitTestTonnetz(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height)

      if (this.customizingShape) {
        if (hit?.type === 'node' && hit.node) {
          const idx = this.customPoints.findIndex(([i, j]) => i === hit.node!.i && j === hit.node!.j)
          if (idx >= 0) this.customPoints.splice(idx, 1)
          else this.customPoints.push([hit.node.i, hit.node.j])
          this.syncCustomBar()
          const audibleFreqs = this.customPoints
            .map(([i, j]) => this.cachedGrid?.nodeMap.get(`${i},${j}`))
            .filter((n): n is TonnetzPitchNode => Boolean(n && n.audible))
            .map(n => n.frequency)
          if (audibleFreqs.length) this.callbacks.auditionFrequencies(audibleFreqs)
        }
        return
      }

      if (!hit) {
        this.selectedTarget = null
        this.syncWriteButton()
        this.updateTonnetzReadout()
        return
      }
      if (hit.type === 'node' && hit.node) {
        this.selectedTarget = { type: 'node', key: hit.node.key }
        this.syncWriteButton()
        this.updateTonnetzReadout()
        if (hit.node.audible) this.callbacks.auditionFrequencies([hit.node.frequency])
        else this.callbacks.onToast(`${hit.node.displayName} (${hit.node.ratioText}) 超出 8–24000 Hz 有效范围`, true)
      } else if (hit.type === 'chord' && hit.chord) {
        this.selectedTarget = { type: 'chord', id: hit.chord.id }
        this.syncWriteButton()
        this.updateTonnetzReadout()
        if (hit.chord.baseTriad) {
          const triad = this.cachedGrid?.triadMap.get(hit.chord.id)
          if (triad) this.recordTriad(triad)
        }
        if (hit.chord.audible) this.callbacks.auditionFrequencies([...hit.chord.frequencies])
        else this.callbacks.onToast(`${hit.chord.displayName} 含超出 8–24000 Hz 范围的音`, true)
      }
    }

    canvas.addEventListener('pointerup', event => finishPointer(event, true))
    canvas.addEventListener('pointercancel', event => finishPointer(event, false))
    canvas.addEventListener('pointerleave', () => {
      if (!this.draggingLattice) {
        this.hovered = null
        this.updateTonnetzReadout()
      }
    })

    canvas.addEventListener('wheel', event => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const mx = event.clientX - rect.left
      const my = event.clientY - rect.top
      const cx = rect.width * .5 + this.panX
      const cy = rect.height * .5 + this.panY
      const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
      const next = Math.max(58, Math.min(168, this.cellSize * factor))
      const scale = next / this.cellSize
      this.panX = mx - (mx - cx) * scale - rect.width * .5
      this.panY = my - (my - cy) * scale - rect.height * .5
      this.cellSize = next
    }, { passive: false })
  }

  private initSpectrumPointer(): void {
    const canvas = this.spectrumCanvas
    canvas.addEventListener('pointermove', event => {
      const rect = canvas.getBoundingClientRect()
      this.specHoverX = event.clientX - rect.left
      this.specHoverY = event.clientY - rect.top
    })
    canvas.addEventListener('pointerleave', () => {
      this.specHoverX = -1
      this.specHoverY = -1
      this.specReadoutEl.textContent = ''
    })
  }

  private latticeToScreen(gx: number, gy: number, width: number, height: number): [number, number] {
    const cx = width * .5 + this.panX
    const cy = height * .5 + this.panY
    return [cx + gx * this.cellSize, cy - gy * this.cellSize]
  }

  /** 若质心与单音圆点重合，略微向上错开标签，保留真实质心锚点不遮挡单音。 */
  private chordScreenCenter(chord: TonnetzChord, width: number, height: number, nodeR: number): { x: number; y: number; trueX: number; trueY: number; offset: boolean } {
    const [trueX, trueY] = this.latticeToScreen(chord.cx, chord.cy, width, height)
    const nearVertex = Math.hypot(chord.cx - Math.round(chord.cx), chord.cy - Math.round(chord.cy)) < .12
    if (nearVertex) {
      return { x: trueX, y: trueY - nodeR - 12, trueX, trueY, offset: true }
    }
    return { x: trueX, y: trueY, trueX, trueY, offset: false }
  }

  private currentGridAnchor(): TonnetzAnchor {
    if (this.activeAnchor) return this.activeAnchor
    const origin = this.cachedGrid?.nodeMap.get('0,0')
    const project = this.callbacks.getProject()
    const tonicHz = tuningTonicFrequency(project)
    return {
      frequency: origin?.frequency ?? tonicHz,
      step: origin?.spelling?.[0] ?? 'C',
      accidental: 0,
      octave: origin?.octave ?? 4
    }
  }

  private ensureTonnetzGrid(width: number, height: number): ReturnType<typeof buildTonnetzGrid> {
    const project = this.callbacks.getProject()
    const tonicHz = tuningTonicFrequency(project)
    const anchorKey = this.activeAnchor
      ? `A:${this.activeAnchor.noteId}:${this.activeAnchor.frequency.toFixed(6)}:${this.activeAnchor.step}:${this.activeAnchor.accidental}:${this.activeAnchor.octave}`
      : `T:${project.pitchTonic}:${tonicHz.toFixed(6)}`
    const activeShapes = this.activeChordShapes()
    const shapeKey = activeShapes.map(s => `${s.id}:${s.offsets.map(o => o.join(',')).join(';')}`).join('|')
    const context = `${anchorKey}:${this.genX.label}:${this.genY.label}`
    if (context !== this.trailContext) {
      this.trailContext = context
      this.trail = []
      this.lastPlaying = ''
      this.hovered = null
      this.selectedTarget = null
      this.syncWriteButton()
      this.updateTrailReadout()
      this.updateTonnetzReadout()
    }
    const centerI = Math.round(-this.panX / this.cellSize)
    const centerJ = Math.round(this.panY / this.cellSize)
    const spanI = Math.min(14, Math.max(4, Math.ceil(width / this.cellSize * .55) + 2))
    const spanJ = Math.min(10, Math.max(3, Math.ceil(height / this.cellSize * .55) + 2))
    const iMin = centerI - spanI
    const iMax = centerI + spanI
    const jMin = centerJ - spanJ
    const jMax = centerJ + spanJ
    const key = `${iMin}:${iMax}:${jMin}:${jMax}:${context}:${shapeKey}`
    if (key !== this.gridCacheKey || !this.cachedGrid) {
      this.scale = undefined
      this.scaleNodes.clear()
      this.cachedGrid = buildTonnetzGrid({
        iMin, iMax, jMin, jMax,
        tonicPitchClass: project.pitchTonic,
        tonicHz,
        genX: this.genX,
        genY: this.genY,
        anchor: this.activeAnchor ?? undefined,
        shapes: activeShapes
      })
      this.gridCacheKey = key
      this.updateAnchorBadge()
      this.syncWriteButton()
    }
    return this.cachedGrid
  }

  private hitTestTonnetz(mx: number, my: number, width: number, height: number): HitTarget | null {
    const grid = this.ensureTonnetzGrid(width, height)
    const nodeRadius = Math.max(10, Math.min(14.5, this.cellSize * .115))
    const triadRadius = Math.max(16, Math.min(25, this.cellSize * .21))

    // 自定义点选模式下优先只命中单音节点
    let bestNode: TonnetzPitchNode | null = null
    let bestNodeDist = nodeRadius + (this.customizingShape ? 7 : 4)
    for (const node of grid.nodes) {
      const [x, y] = this.latticeToScreen(node.i, node.j, width, height)
      const d = Math.hypot(mx - x, my - y)
      if (d < bestNodeDist) { bestNodeDist = d; bestNode = node }
    }
    if (bestNode) return { type: 'node', node: bestNode }
    if (this.customizingShape) return null

    // 先检查上层附加多音和弦，再检查基础三和弦（按距离优先）
    let bestChord: TonnetzChord | null = null
    let bestChordDist = triadRadius + 4
    for (const chord of grid.chords) {
      const pos = this.chordScreenCenter(chord, width, height, nodeRadius)
      const r = chord.baseTriad ? triadRadius + 4 : Math.max(15, triadRadius)
      const d = Math.hypot(mx - pos.x, my - pos.y)
      if (d < r && d < bestChordDist) { bestChordDist = d; bestChord = chord }
    }
    if (bestChord) return { type: 'chord', chord: bestChord }
    return null
  }

  private recordTriad(triad: TonnetzTriad): void {
    if (!this.showTrail || !this.cachedGrid) return
    const last = this.trail.at(-1)
    const step = last ? tonnetzStep(this.cachedGrid.edges, last.triad.id, triad.id, this.genX, this.genY) : null
    this.trail.push({ triad, step })
    if (this.trail.length > 8) this.trail.shift()
    this.updateTrailReadout()
  }

  private updateTrailReadout(): void {
    const format = (steps: typeof this.trail) => steps.map(({ triad, step }, index) =>
      (index === 0 ? '' : step ? ` —[${step}]→ ` : ' → ') + triad.label).join('')
    if (this.clearTrailBtn) this.clearTrailBtn.disabled = !this.trail.length
    if (this.trailOutput) {
      this.trailOutput.title = format(this.trail)
      this.trailOutput.textContent = this.showTrail ? format(this.trail.slice(-3)) : ''
    }
  }

  private updateTonnetzReadout(): void {
    const target = this.hovered ?? this.resolveSelectedTarget()
    if (!target) {
      this.readoutEl.textContent = `→ ×${this.genX.label}  ·  ↑ ×${this.genY.label}`
      return
    }
    if (target.type === 'node' && target.node) {
      const n = target.node
      const sign = n.cents > 0 ? '+' : ''
      const hzText = n.audible ? `${n.frequency.toFixed(1)} Hz` : `${n.frequency.toFixed(1)} Hz (超限)`
      this.readoutEl.textContent = `${n.displayName}  ·  ${n.ratioText}  ·  ${sign}${n.cents.toFixed(1)}¢  ·  ${hzText}`
    } else if (target.type === 'chord' && target.chord) {
      const c = target.chord
      const members = [...c.vertices].sort((a, b) => a.frequency - b.frequency).map(v => v.displayName).join(' · ')
      this.readoutEl.textContent = `${c.displayName}  ·  ${c.ratioSummary}  (${members})`
    }
  }

  private startLoop(): void {
    if (this.rafId) return
    const tick = () => {
      if (!this.openState) { this.rafId = 0; return }
      if (this.activeTab === 'tonnetz') this.drawTonnetz()
      else this.drawSpectrum()
      this.rafId = requestAnimationFrame(tick)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }

  private prepareCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; width: number; height: number } | null {
    const rect = canvas.getBoundingClientRect()
    const width = Math.max(1, Math.floor(rect.width))
    const height = Math.max(1, Math.floor(rect.height))
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const targetW = Math.floor(width * dpr)
    const targetH = Math.floor(height * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    return { ctx, width, height }
  }

  private drawTrail(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this.showTrail || !this.trail.length) return
    const points = this.trail.map(({ triad }) => this.latticeToScreen(triad.cx, triad.cy, width, height))
    ctx.save()
    ctx.lineWidth = 2.4
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#ffe0a2'
    ctx.shadowColor = '#ffbb62'
    ctx.shadowBlur = 7
    for (let i = 1; i < points.length; i++) {
      ctx.globalAlpha = .15 + .7 * i / (points.length - 1)
      ctx.beginPath()
      ctx.moveTo(...points[i - 1])
      ctx.lineTo(...points[i])
      ctx.stroke()
    }
    ctx.shadowBlur = 0
    ctx.font = 'bold 10px ui-monospace,monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    points.forEach(([x, y], index) => {
      const { id } = this.trail[index].triad
      if (this.trail.slice(index + 1).some(item => item.triad.id === id)) return
      const side = id.startsWith('O:') ? 1 : -1
      x += side * Math.min(21, this.cellSize * .18)
      y += side * Math.min(21, this.cellSize * .24)
      ctx.globalAlpha = .4 + .6 * (index + 1) / points.length
      ctx.beginPath()
      ctx.arc(x, y, 7, 0, 2 * Math.PI)
      ctx.fillStyle = '#ffdda2'
      ctx.fill()
      ctx.fillStyle = '#181823'
      ctx.fillText(String(index + 1), x, y)
    })
    ctx.restore()
  }

  private drawChordPolygon(ctx: CanvasRenderingContext2D, vertices: ReadonlyArray<TonnetzPitchNode>, width: number, height: number, fill: string, stroke: string, dashed = false): void {
    if (vertices.length < 2) return
    const pts = vertices.map(v => this.latticeToScreen(v.i, v.j, width, height))
    ctx.save()
    if (dashed) ctx.setLineDash([5, 4])
    ctx.beginPath()
    ctx.moveTo(pts[0][0], pts[0][1])
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
    if (pts.length >= 3) {
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
    }
    ctx.strokeStyle = stroke
    ctx.lineWidth = pts.length === 2 ? 2.6 : 1.6
    ctx.stroke()
    ctx.restore()
  }

  private drawTonnetz(): void {
    const prep = this.prepareCanvas(this.tonnetzCanvas)
    if (!prep) return
    const { ctx, width, height } = prep
    const project = this.callbacks.getProject()
    const tonicHz = tuningTonicFrequency(project)
    const grid = this.ensureTonnetzGrid(width, height)

    const sounding = this.callbacks.getSoundingFrequencies()
    const matched = matchFrequenciesOnTonnetz(sounding, this.activeAnchor?.frequency ?? tonicHz, grid.nodes, grid.chords)
    const activeNodes = matched.activeNodeKeys
    const activeTriads = matched.activeTriadIds
    const activeChords = matched.activeChordIds

    const playing = this.showTrail && this.callbacks.getAudio().playing ? activeTriads.values().next().value ?? '' : ''
    if (playing && playing !== this.lastPlaying) {
      const tr = grid.triadMap.get(playing)
      if (tr) this.recordTriad(tr)
    }
    this.lastPlaying = playing

    const scale = activeScaleDefinitionAtBeat(project, this.beat)
    if (scale?.nodes !== this.scale || scale?.tonicHz !== this.scaleTonic) {
      this.scale = scale?.nodes
      this.scaleTonic = scale?.tonicHz
      this.scaleNodes.clear()
      if (scale) {
        let minHz = Infinity, maxHz = 0
        for (const node of grid.nodes) {
          if (node.audible) {
            if (node.frequency < minHz) minHz = node.frequency
            if (node.frequency > maxHz) maxHz = node.frequency
          }
        }
        if (minHz < maxHz) {
          const lines = scaleGuideLinesForDefinition(scale, tonicHz, Math.max(8, minHz * .99), Math.min(24000, maxHz * 1.01))
          for (const node of grid.nodes) {
            if (node.audible && lines.some(line => Math.abs(1200 * Math.log2(node.frequency / line.frequency)) < .1)) {
              this.scaleNodes.add(node.key)
            }
          }
        }
      }
    }

    const selected = this.resolveSelectedTarget()
    const selectedNodeKey = selected?.type === 'node' ? selected.node?.key ?? null : null
    const selectedChordId = selected?.type === 'chord' ? selected.chord?.id ?? null : null
    const hoveredNodeKey = this.hovered?.type === 'node' ? this.hovered.node?.key ?? null : null
    const hoveredChordId = this.hovered?.type === 'chord' ? this.hovered.chord?.id ?? null : null
    const focusedChordId = hoveredChordId ?? selectedChordId
    const focusedTriadId = focusedChordId && grid.triadMap.has(focusedChordId) ? focusedChordId : null

    // 暗色专业画布背景
    ctx.fillStyle = '#181823'
    ctx.fillRect(0, 0, width, height)

    const nodeR = Math.max(10, Math.min(14.5, this.cellSize * .115))
    const triadTrim = Math.min(23, this.cellSize * .185)

    // 1) 悬停、选中或实时命中的任意和弦多边形轮廓（含三和弦、七和弦与自定义多音图形）
    for (const chord of grid.chords) {
      const isSelected = chord.id === selectedChordId
      const isHover = chord.id === hoveredChordId
      const isActive = activeChords.has(chord.id)
      if (!isSelected && !isHover && !isActive) continue
      const fill = isSelected || isActive
        ? `${chord.color}34`
        : `${chord.color}1c`
      const stroke = isSelected
        ? '#fff2c2'
        : isActive
          ? `${chord.color}cc`
          : `${chord.color}88`
      this.drawChordPolygon(ctx, chord.polygonVertices, width, height, fill, stroke)
    }

    // 自定义和弦录制时的实时预览多边形与质心
    const customPickedKeys = new Set(this.customPoints.map(([i, j]) => `${i},${j}`))
    if (this.customizingShape && this.customPoints.length >= 2) {
      const preview = previewCustomChordShape(this.customPoints, this.currentGridAnchor(), this.genX, this.genY)
      if (preview) {
        const minI = Math.min(...this.customPoints.map(p => p[0]))
        const minJ = Math.min(...this.customPoints.map(p => p[1]))
        // 直接用用户实际点击的晶格节点绘制预览多边形与真实算术质心
        const pickedNodes = this.customPoints
          .map(([i, j]) => grid.nodeMap.get(`${i},${j}`))
          .filter((n): n is TonnetzPitchNode => Boolean(n))
        const previewHull = preview.polygonVertices
          .map(v => {
            const origin = normalizeCustomChordOffsets(this.customPoints)
            void origin; void minI; void minJ
            return v
          })
        void previewHull
        if (pickedNodes.length >= 2) {
          const cx = pickedNodes.reduce((s, n) => s + n.i, 0) / pickedNodes.length
          const cy = pickedNodes.reduce((s, n) => s + n.j, 0) / pickedNodes.length
          const ordered = [...pickedNodes].sort((a, b) => Math.atan2(a.j - cy, a.i - cx) - Math.atan2(b.j - cy, b.i - cx))
          this.drawChordPolygon(ctx, ordered, width, height, 'rgba(108, 217, 133, 0.22)', '#6cd985', true)
          const [px, py] = this.latticeToScreen(cx, cy, width, height)
          ctx.save()
          ctx.beginPath()
          ctx.arc(px, py, 5.5, 0, Math.PI * 2)
          ctx.fillStyle = '#6cd985'
          ctx.fill()
          ctx.strokeStyle = '#181823'
          ctx.lineWidth = 1.6
          ctx.stroke()
          ctx.restore()
        }
      }
    }

    // 2) 极暗斜虚线切出方格内两个基础三和弦三角形
    ctx.save()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
    ctx.lineWidth = .9
    ctx.setLineDash([3, 5])
    ctx.beginPath()
    for (const node of grid.nodes) {
      const topLeft = grid.nodeMap.get(`${node.i},${node.j + 1}`)
      const botRight = grid.nodeMap.get(`${node.i + 1},${node.j}`)
      if (topLeft && botRight) {
        const [x1, y1] = this.latticeToScreen(topLeft.i, topLeft.j, width, height)
        const [x2, y2] = this.latticeToScreen(botRight.i, botRight.j, width, height)
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y2)
      }
    }
    ctx.stroke()
    ctx.restore()

    // 3) 音本身的坐标轴（主骨架：加粗实线，穿过 1/1 原点的 0 轴再强化）
    ctx.save()
    ctx.lineCap = 'butt'
    ctx.strokeStyle = 'rgba(222, 221, 238, 0.42)'
    ctx.lineWidth = 2.4
    ctx.beginPath()
    for (const node of grid.nodes) {
      const [x, y] = this.latticeToScreen(node.i, node.j, width, height)
      const right = grid.nodeMap.get(`${node.i + 1},${node.j}`)
      if (right && node.j !== 0) {
        const [rx, ry] = this.latticeToScreen(right.i, right.j, width, height)
        ctx.moveTo(x, y); ctx.lineTo(rx, ry)
      }
      const up = grid.nodeMap.get(`${node.i},${node.j + 1}`)
      if (up && node.i !== 0) {
        const [ux, uy] = this.latticeToScreen(up.i, up.j, width, height)
        ctx.moveTo(x, y); ctx.lineTo(ux, uy)
      }
    }
    ctx.stroke()

    ctx.strokeStyle = 'rgba(242, 241, 255, 0.62)'
    ctx.lineWidth = 3.0
    ctx.beginPath()
    for (const node of grid.nodes) {
      const [x, y] = this.latticeToScreen(node.i, node.j, width, height)
      const right = grid.nodeMap.get(`${node.i + 1},${node.j}`)
      if (right && node.j === 0) {
        const [rx, ry] = this.latticeToScreen(right.i, right.j, width, height)
        ctx.moveTo(x, y); ctx.lineTo(rx, ry)
      }
      const up = grid.nodeMap.get(`${node.i},${node.j + 1}`)
      if (up && node.i === 0) {
        const [ux, uy] = this.latticeToScreen(up.i, up.j, width, height)
        ctx.moveTo(x, y); ctx.lineTo(ux, uy)
      }
    }
    ctx.stroke()
    ctx.restore()

    // 4) 五类同方向和弦变换线（暗调、细虚线，每种变换独立颜色 + 独立虚线样式）
    const styleByKind = new Map(TONNETZ_RELATION_STYLES.map(s => [s.kind, s]))
    const drawEdge = (edge: TonnetzChordEdge, emphasis: boolean) => {
      const style = styleByKind.get(edge.kind)
      if (!style) return
      const [x1, y1] = this.latticeToScreen(edge.x1, edge.y1, width, height)
      const [x2, y2] = this.latticeToScreen(edge.x2, edge.y2, width, height)
      const dx = x2 - x1, dy = y2 - y1
      const len = Math.hypot(dx, dy)
      if (len < triadTrim * 1.9) return
      const trim = triadTrim / len
      const sx = x1 + dx * trim, sy = y1 + dy * trim
      const ex = x2 - dx * trim, ey = y2 - dy * trim

      ctx.beginPath()
      ctx.setLineDash([...style.dash])
      ctx.moveTo(sx, sy)
      ctx.lineTo(ex, ey)
      ctx.strokeStyle = style.color
      ctx.globalAlpha = emphasis ? .78 : .30
      ctx.lineWidth = emphasis ? 1.75 : 1.1
      ctx.stroke()

      if (emphasis && focusedTriadId && (edge.fromId === focusedTriadId || edge.toId === focusedTriadId) && len > 46) {
        const tag = directedEdgeTag(edge, focusedTriadId, this.genX, this.genY)
        const mx = (sx + ex) * .5
        const my = (sy + ey) * .5
        ctx.save()
        ctx.setLineDash([])
        ctx.globalAlpha = .96
        ctx.font = '600 9.5px ui-monospace,sans-serif'
        const tw = ctx.measureText(tag).width + 8
        ctx.beginPath()
        ctx.roundRect(mx - tw * .5, my - 7.5, tw, 15, 3)
        ctx.fillStyle = '#151520f2'
        ctx.fill()
        ctx.strokeStyle = style.color
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.fillStyle = style.color
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(tag, mx, my + .5)
        ctx.restore()
      }
    }

    ctx.save()
    ctx.lineCap = 'round'
    for (const edge of grid.edges) {
      if (!this.visibleRelations.has(edge.kind)) continue
      const emphasis = Boolean(
        focusedTriadId && (edge.fromId === focusedTriadId || edge.toId === focusedTriadId)
      ) || (activeTriads.has(edge.fromId) || activeTriads.has(edge.toId))
      if (!emphasis) drawEdge(edge, false)
    }
    for (const edge of grid.edges) {
      if (!this.visibleRelations.has(edge.kind)) continue
      const emphasis = Boolean(
        focusedTriadId && (edge.fromId === focusedTriadId || edge.toId === focusedTriadId)
      ) || (activeTriads.has(edge.fromId) || activeTriads.has(edge.toId))
      if (emphasis) drawEdge(edge, true)
    }
    ctx.restore()

    this.drawTrail(ctx, width, height)

    // 5) 任意和弦质心标签（无圆形/胶囊边框；基础三和弦粗正体，扩展/自定义和弦用较小斜体 + 配色区分）
    const triadFont = Math.max(14, Math.min(19.5, this.cellSize * .165))
    const extraFont = Math.max(10.5, Math.min(13.5, this.cellSize * .115))
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    const orderedChords = [
      ...grid.chords.filter(c => Boolean(c.baseTriad)),
      ...grid.chords.filter(c => !c.baseTriad)
    ]
    for (const chord of orderedChords) {
      const pos = this.chordScreenCenter(chord, width, height, nodeR)
      if (pos.x < -50 || pos.x > width + 50 || pos.y < -40 || pos.y > height + 40) continue
      const isSelected = chord.id === selectedChordId
      const isHover = chord.id === hoveredChordId
      const isActive = activeChords.has(chord.id)
      const isBase = Boolean(chord.baseTriad)
      const fontPx = isBase ? triadFont : extraFont

      if (pos.offset) {
        ctx.beginPath()
        ctx.arc(pos.trueX, pos.trueY, 2.2, 0, Math.PI * 2)
        ctx.fillStyle = chord.color
        ctx.fill()
      }

      ctx.font = isBase
        ? `700 ${fontPx}px "Segoe UI","Microsoft YaHei UI",sans-serif`
        : `italic 600 ${fontPx}px Georgia,"Times New Roman","Microsoft YaHei UI",serif`
      const label = this.showRatios ? chord.harmonicRatio : chord.displayName
      const maxW = this.cellSize * (isBase ? .71 : .82)
      const textW = Math.min(maxW, ctx.measureText(label).width)
      const haloW = Math.max(isBase ? 24 : 26, textW + 8)
      const haloH = Math.min(this.cellSize * .28, fontPx + 6)

      // 仅用柔和半透明底衬避免与虚线打架，绝不绘制圆角边框。
      ctx.fillStyle = isSelected || isActive
        ? 'rgba(255, 236, 176, 0.94)'
        : isHover
          ? 'rgba(42, 42, 64, 0.88)'
          : 'rgba(24, 24, 35, 0.72)'
      ctx.fillRect(pos.x - haloW * .5, pos.y - haloH * .5, haloW, haloH)

      ctx.fillStyle = isSelected || isActive
        ? '#1a1924'
        : !chord.audible
          ? '#75748a'
          : isBase
            ? (chord.baseTriad === 'otonal' ? '#ffffff' : '#d6d6ec')
            : chord.color
      ctx.fillText(label, pos.x, pos.y + .5, textW)
    }

    // 6) 小巧圆形单音节点（位于粗坐标轴交点，显示绝对八度 FJS 音名；当前调式音级以方形外框区分）
    const nodeFont = Math.max(8.5, Math.min(11, this.cellSize * .09))
    const focusedChord = focusedChordId ? grid.chordMap.get(focusedChordId) : null
    const focusedVerts = new Set(focusedChord ? focusedChord.vertices.map(v => v.key) : [])

    for (const node of grid.nodes) {
      const [x, y] = this.latticeToScreen(node.i, node.j, width, height)
      if (x < -30 || x > width + 30 || y < -30 || y > height + 30) continue
      const isOrigin = node.i === 0 && node.j === 0
      const isSelected = node.key === selectedNodeKey || customPickedKeys.has(node.key)
      const isHover = node.key === hoveredNodeKey || focusedVerts.has(node.key)
      const isActive = activeNodes.has(node.key)

      if (this.scaleNodes.has(node.key)) {
        const sq = nodeR + 4
        ctx.strokeStyle = 'rgba(130,225,202,.72)'
        ctx.lineWidth = 1.5
        ctx.strokeRect(x - sq, y - sq, sq * 2, sq * 2)
      }

      if (isSelected || isActive || isHover) {
        ctx.beginPath()
        ctx.arc(x, y, nodeR + 3.8, 0, Math.PI * 2)
        ctx.fillStyle = customPickedKeys.has(node.key)
          ? 'rgba(108, 217, 133, 0.30)'
          : isSelected || isActive
            ? 'rgba(255, 240, 180, 0.28)'
            : 'rgba(255, 255, 255, 0.14)'
        ctx.fill()
      }

      ctx.beginPath()
      ctx.arc(x, y, nodeR, 0, Math.PI * 2)
      ctx.fillStyle = customPickedKeys.has(node.key)
        ? '#6cd985'
        : isSelected || isActive
          ? '#f6edd4'
          : isHover
            ? '#2b2b3f'
            : '#1b1b28'
      ctx.fill()
      ctx.strokeStyle = customPickedKeys.has(node.key)
        ? '#e9ffef'
        : isSelected || isActive
          ? '#ffffff'
          : isOrigin
            ? (this.activeAnchor ? '#f2c16b' : '#ffffffea')
            : node.audible
              ? node.color
              : '#535264'
      ctx.lineWidth = isSelected || isActive ? 2.1 : isOrigin ? 1.9 : isHover ? 1.6 : 1.2
      ctx.stroke()

      ctx.font = `${isSelected || isActive || isOrigin ? 700 : 600} ${nodeFont}px ui-monospace,"Segoe UI",sans-serif`
      ctx.fillStyle = customPickedKeys.has(node.key) || isSelected || isActive
        ? '#1a1a24'
        : node.audible
          ? '#ecebf4'
          : '#727187'
      ctx.fillText(node.displayName, x, y + .5, nodeR * 1.88)
    }
  }

  private readActiveSpectrum(): SpectrumSnapshot | null {
    const audio = this.callbacks.getAudio()
    if (this.specSource === 'master') return audio.readMasterSpectrum(this.specFftSize)
    return audio.readTrackSpectrum(this.specSource, this.specFftSize) ?? audio.readMasterSpectrum(this.specFftSize)
  }

  private setFrozen(frozen: boolean): void {
    this.specFrozen = frozen
    setPressed(this.freezeBtn, frozen)
    this.specPeakHoldBtn.disabled = frozen
    if (this.clearPeakBtn) this.clearPeakBtn.disabled = frozen
  }

  private resetSpectrum(): void {
    this.setFrozen(false)
    this.specFrame = this.smoothBins = this.peakHoldBins = null
    if (this.freezeBtn) this.freezeBtn.disabled = true
    this.specReadoutEl.textContent = ''
  }

  private spectrumFrame(): SpectrumSnapshot | null {
    if (this.specFrozen) return this.specFrame
    const snapshot = this.readActiveSpectrum()
    if (this.freezeBtn) this.freezeBtn.disabled = !snapshot
    if (!snapshot) return null
    const { bins } = snapshot
    if (!this.smoothBins || this.smoothBins.length !== bins.length) {
      this.smoothBins = new Float32Array(bins.length).fill(MIN_DB - 6)
    }
    if (!this.peakHoldBins || this.peakHoldBins.length !== bins.length) {
      this.peakHoldBins = new Float32Array(bins.length).fill(MIN_DB - 6)
    }
    for (let i = 0; i < bins.length; i++) {
      const raw = Number.isFinite(bins[i]) ? bins[i] : MIN_DB - 6
      const prev = this.smoothBins[i]
      this.smoothBins[i] = raw > prev ? prev + (raw - prev) * .55 : prev + (raw - prev) * .22
      if (this.specPeakHold) {
        this.peakHoldBins[i] = Math.max(this.smoothBins[i], this.peakHoldBins[i] - .16)
      }
    }
    this.specFrame = { ...snapshot, bins: this.smoothBins }
    return this.specFrame
  }

  private drawSpectrum(): void {
    const prep = this.prepareCanvas(this.spectrumCanvas)
    if (!prep) return
    const { ctx, width, height } = prep
    const padL = 42, padR = 14, padT = 18, padB = 26
    const plotW = Math.max(10, width - padL - padR)
    const plotH = Math.max(10, height - padT - padB)

    const hzToX = (hz: number) => {
      const u = (Math.log10(Math.max(20, Math.min(20000, hz))) - LOG_MIN_HZ) / (LOG_MAX_HZ - LOG_MIN_HZ)
      return padL + u * plotW
    }
    const dbToY = (db: number) => {
      const u = (Math.max(MIN_DB, Math.min(MAX_DB, db)) - MIN_DB) / (MAX_DB - MIN_DB)
      return padT + (1 - u) * plotH
    }

    ctx.fillStyle = '#14141e'
    ctx.fillRect(0, 0, width, height)

    ctx.save()
    ctx.font = '10px ui-monospace,sans-serif'
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.fillStyle = '#8b8aa2'
    ctx.lineWidth = 1

    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    for (const db of [-12, -24, -36, -48, -60, -72, -84]) {
      const y = Math.round(dbToY(db)) + .5
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke()
      ctx.fillText(`${db}`, padL - 6, y)
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    for (const hz of [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 16000]) {
      const x = Math.round(hzToX(hz)) + .5
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke()
      ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, x, padT + plotH + 6)
    }
    ctx.restore()

    const project = this.callbacks.getProject()
    const pitches = tuningPitches(project)
    if (this.specGuides) {
      ctx.save()
      const drawLines = (frequencies: Iterable<number>, color: string) => {
        ctx.strokeStyle = color
        ctx.beginPath()
        let lastX = -Infinity
        for (const hz of frequencies) {
          if (hz < 20 || hz > 20000) continue
          const x = hzToX(hz)
          if (Math.abs(x - lastX) < 2) continue
          ctx.moveTo(x, padT)
          ctx.lineTo(x, padT + plotH)
          lastX = x
        }
        ctx.stroke()
      }
      drawLines(Array.from(tuningGrid(project, 20, 20000, pitches), line => line.frequency), 'rgba(156,187,240,.10)')
      drawLines(this.callbacks.getSoundingFrequencies(), 'rgba(255,211,132,.32)')
      ctx.restore()
    }

    const snapshot = this.spectrumFrame()
    this.specReadoutEl.textContent = ''
    if (!snapshot) {
      ctx.fillStyle = '#7c7b94'
      ctx.font = '12px "Segoe UI","Microsoft YaHei UI",sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('播放音频后自动显示实时频谱', padL + plotW * .5, padT + plotH * .5)
      return
    }

    const { bins, sampleRate, fftSize, peaks } = snapshot
    const binHz = sampleRate / fftSize
    const samples = plotW

    const sampleDbAtX = (arr: Float32Array, px: number): number => {
      const u = (px - padL) / plotW
      const hz = 10 ** (LOG_MIN_HZ + u * (LOG_MAX_HZ - LOG_MIN_HZ))
      const bin = hz / binHz
      const i0 = Math.max(1, Math.min(arr.length - 2, Math.floor(bin)))
      const frac = Math.max(0, Math.min(1, bin - i0))
      return arr[i0] * (1 - frac) + arr[i0 + 1] * frac
    }

    if (this.specPeakHold && this.peakHoldBins) {
      ctx.beginPath()
      for (let s = 0; s <= samples; s++) {
        const px = padL + (s / samples) * plotW
        const py = dbToY(sampleDbAtX(this.peakHoldBins, px))
        if (s === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.strokeStyle = 'rgba(242, 193, 107, 0.48)'
      ctx.lineWidth = 1.1
      ctx.stroke()
    }

    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH)
    grad.addColorStop(0, 'rgba(181, 152, 238, 0.50)')
    grad.addColorStop(.55, 'rgba(111, 182, 255, 0.22)')
    grad.addColorStop(1, 'rgba(111, 182, 255, 0.02)')

    ctx.beginPath()
    ctx.moveTo(padL, padT + plotH)
    for (let s = 0; s <= samples; s++) {
      const px = padL + (s / samples) * plotW
      const py = dbToY(sampleDbAtX(bins, px))
      ctx.lineTo(px, py)
    }
    ctx.lineTo(padL + plotW, padT + plotH)
    ctx.closePath()
    ctx.fillStyle = grad
    ctx.fill()

    ctx.beginPath()
    for (let s = 0; s <= samples; s++) {
      const px = padL + (s / samples) * plotW
      const py = dbToY(sampleDbAtX(bins, px))
      if (s === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.strokeStyle = '#d9d3ff'
    ctx.lineWidth = 1.6
    ctx.stroke()

    const tonicHz = tuningTonicFrequency(project)
    const placedLabels: Array<{ x: number; y: number }> = []
    ctx.save()
    ctx.font = '10px ui-monospace,sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    for (const peak of peaks.slice(0, 6)) {
      if (peak.frequency < 24 || peak.frequency > 18000 || peak.db < -68) continue
      const px = hzToX(peak.frequency)
      const py = dbToY(peak.db)
      if (placedLabels.some(p => Math.abs(p.x - px) < 62 && Math.abs(p.y - py) < 18)) continue
      placedLabels.push({ x: px, y: py })

      ctx.beginPath()
      ctx.arc(px, py, 3, 0, Math.PI * 2)
      ctx.fillStyle = '#f2c16b'
      ctx.fill()

      const name = tuningFrequencyName(spectrumRatio(peak.frequency, tonicHz)?.frequency ?? peak.frequency, project, pitches)
      const label = `${name} ${peak.frequency >= 1000 ? `${(peak.frequency / 1000).toFixed(2)}k` : `${peak.frequency.toFixed(0)}Hz`}`
      const ly = Math.max(padT + 12, py - 6)
      ctx.fillStyle = '#f5f4fb'
      ctx.fillText(label, Math.max(padL + 32, Math.min(padL + plotW - 32, px)), ly)
    }
    ctx.restore()

    if (this.specHoverX >= padL && this.specHoverX <= padL + plotW && this.specHoverY >= padT && this.specHoverY <= padT + plotH) {
      const peak = peaks.find(p => Math.hypot(hzToX(p.frequency) - this.specHoverX, dbToY(p.db) - this.specHoverY) <= 5)
      const x = peak ? hzToX(peak.frequency) : this.specHoverX
      const u = (x - padL) / plotW
      const hz = peak?.frequency ?? 10 ** (LOG_MIN_HZ + u * (LOG_MAX_HZ - LOG_MIN_HZ))
      const db = peak?.db ?? sampleDbAtX(bins, x)
      const y = dbToY(db)
      const ratio = spectrumRatio(hz, tonicHz)
      const name = tuningFrequencyName(ratio?.frequency ?? hz, project, pitches)

      ctx.save()
      ctx.strokeStyle = 'rgba(255,255,255,0.32)'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH)
      ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y)
      ctx.stroke()
      ctx.restore()

      const cents = (((Math.log2(hz / tonicHz) * 1200) % 1200) + 1200) % 1200
      this.specReadoutEl.textContent = `${name} · ${hz.toFixed(2)} Hz · ${cents.toFixed(1)}¢ · ${db.toFixed(1)} dB` + (ratio ? ` · ≈${ratio.label}` : '')
    }
  }
}
