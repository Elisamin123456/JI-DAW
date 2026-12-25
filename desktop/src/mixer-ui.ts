import type { AudioEngine } from './audio'
import type { DrumVoice } from './drums'
import {
  compressorSettings, delaySettings, delayTimeSeconds, driveSettings, drumLevel, eqResponseDb,
  eqSettings, FX_PRESETS, levelText, masterSettings, REVERB_SPACE_LABELS, reverbSettings
} from './mixer'
import type { DelayDivision, JiProject, ReverbSpace, Track } from './types'

const EQ_WIDTH = 420
const EQ_HEIGHT = 148
const EQ_PAD_X = 14
const EQ_PAD_Y = 12
const EQ_MIN_HZ = 20
const EQ_MAX_HZ = 20000
const EQ_DB_RANGE = 18

const DIVISIONS: ReadonlyArray<{ id: DelayDivision; label: string }> = [
  { id: '1/16', label: '1/16' },
  { id: '1/8', label: '1/8' },
  { id: '1/8d', label: '1/8.' },
  { id: '1/4', label: '1/4' },
  { id: '1/4d', label: '1/4.' },
  { id: '1/3', label: '1/3' },
  { id: '1/2', label: '1/2' }
]

const SPACES: readonly ReverbSpace[] = ['chamber', 'hall', 'air', 'plate']

function esc(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function freqToX(hz: number): number {
  const ratio = Math.log(Math.max(EQ_MIN_HZ, Math.min(EQ_MAX_HZ, hz)) / EQ_MIN_HZ) / Math.log(EQ_MAX_HZ / EQ_MIN_HZ)
  return EQ_PAD_X + ratio * (EQ_WIDTH - EQ_PAD_X * 2)
}

function xToFreq(x: number): number {
  const ratio = Math.max(0, Math.min(1, (x - EQ_PAD_X) / (EQ_WIDTH - EQ_PAD_X * 2)))
  return EQ_MIN_HZ * (EQ_MAX_HZ / EQ_MIN_HZ) ** ratio
}

function dbToY(db: number): number {
  const clamped = Math.max(-EQ_DB_RANGE, Math.min(EQ_DB_RANGE, db))
  return EQ_PAD_Y + ((EQ_DB_RANGE - clamped) / (EQ_DB_RANGE * 2)) * (EQ_HEIGHT - EQ_PAD_Y * 2)
}

function yToDb(y: number): number {
  const ratio = Math.max(0, Math.min(1, (y - EQ_PAD_Y) / (EQ_HEIGHT - EQ_PAD_Y * 2)))
  return Math.round((EQ_DB_RANGE - ratio * EQ_DB_RANGE * 2) * 2) / 2
}

function hzText(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`
}

function panText(pan: number): string {
  if (Math.abs(pan) < .02) return '中 C'
  return pan < 0 ? `左 ${Math.round(-pan * 100)}` : `右 ${Math.round(pan * 100)}`
}

function peakToPercent(peak: number): number {
  if (peak <= .0008) return 0
  const db = 20 * Math.log10(peak)
  return Math.max(0, Math.min(100, ((db + 54) / 57) * 100))
}

function eqCurveMarkup(track: Track): string {
  const eq = eqSettings(track)
  const midY = dbToY(0)
  const samples = 96
  const points: string[] = []
  for (let i = 0; i <= samples; i++) {
    const x = EQ_PAD_X + (i / samples) * (EQ_WIDTH - EQ_PAD_X * 2)
    const hz = xToFreq(x)
    const y = dbToY(eqResponseDb(eq, hz))
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`)
  }
  const linePath = `M ${points.join(' L ')}`
  const fillPath = `${linePath} L ${(EQ_WIDTH - EQ_PAD_X).toFixed(1)},${midY.toFixed(1)} L ${EQ_PAD_X.toFixed(1)},${midY.toFixed(1)} Z`

  const gridFreqs = [50, 100, 200, 500, 1000, 2000, 5000, 10000]
  const vGrid = gridFreqs.map(hz => {
    const x = freqToX(hz).toFixed(1)
    const label = hz >= 1000 ? `${hz / 1000}k` : String(hz)
    return `<line class="eq-grid" x1="${x}" y1="${EQ_PAD_Y}" x2="${x}" y2="${EQ_HEIGHT - EQ_PAD_Y}"/><text class="eq-axis" x="${x}" y="${EQ_HEIGHT - 2}">${label}</text>`
  }).join('')
  const hGrid = [-12, -6, 0, 6, 12].map(db => {
    const y = dbToY(db).toFixed(1)
    return `<line class="eq-grid ${db === 0 ? 'zero' : ''}" x1="${EQ_PAD_X}" y1="${y}" x2="${EQ_WIDTH - EQ_PAD_X}" y2="${y}"/>`
  }).join('')

  const hpfX = freqToX(eq.lowCut), hpfY = dbToY(0)
  const lowX = freqToX(eq.lowFreq), lowY = dbToY(eq.low)
  const midX = freqToX(eq.midFreq), midYNode = dbToY(eq.mid)
  const highX = freqToX(eq.highFreq), highY = dbToY(eq.high)

  return `<svg class="eq-svg ${eq.enabled ? '' : 'bypassed'}" viewBox="0 0 ${EQ_WIDTH} ${EQ_HEIGHT}" data-eq-graph>
    <defs><linearGradient id="eq-fill-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--track-color,#b49bdf)" stop-opacity="0.34"/><stop offset="100%" stop-color="var(--track-color,#b49bdf)" stop-opacity="0.02"/></linearGradient></defs>
    ${vGrid}${hGrid}
    <path class="eq-fill" d="${fillPath}"/>
    <path class="eq-curve" d="${linePath}"/>
    <g class="eq-handle" data-eq-handle="hpf" transform="translate(${hpfX.toFixed(1)},${hpfY.toFixed(1)})"><circle r="6"/><text y="-10">HPF</text></g>
    <g class="eq-handle" data-eq-handle="low" transform="translate(${lowX.toFixed(1)},${lowY.toFixed(1)})"><circle r="6.5"/><text y="-10">L</text></g>
    <g class="eq-handle" data-eq-handle="mid" transform="translate(${midX.toFixed(1)},${midYNode.toFixed(1)})"><circle r="7"/><text y="-10">M</text></g>
    <g class="eq-handle" data-eq-handle="high" transform="translate(${highX.toFixed(1)},${highY.toFixed(1)})"><circle r="6.5"/><text y="-10">H</text></g>
  </svg>`
}

function driveCurveMarkup(amount: number, enabled: boolean): string {
  const w = 136, h = 58, pad = 6
  const k = 1 + amount * 6.5, norm = Math.tanh(k)
  const pts: string[] = []
  for (let i = 0; i <= 32; i++) {
    const t = i / 32
    const x = t * 2 - 1
    const y = Math.tanh(k * (x + .04 * amount * x * x)) / norm
    const sx = pad + t * (w - pad * 2)
    const sy = pad + (1 - (y + 1) / 2) * (h - pad * 2)
    pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`)
  }
  return `<svg class="drive-svg ${enabled ? '' : 'bypassed'}" viewBox="0 0 ${w} ${h}">
    <line class="eq-grid zero" x1="${pad}" y1="${h / 2}" x2="${w - pad}" y2="${h / 2}"/>
    <line class="eq-grid zero" x1="${w / 2}" y1="${pad}" x2="${w / 2}" y2="${h - pad}"/>
    <line class="drive-ref" x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${pad}"/>
    <path class="drive-curve" d="M ${pts.join(' L ')}"/>
  </svg>`
}

function formatValue(key: string, value: number, bpm: number): string {
  if (key === 'volume' || key === 'masterVolume' || key.startsWith('drum:')) return levelText(value)
  if (key === 'pan') return panText(value)
  if (key === 'low' || key === 'mid' || key === 'high') return `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`
  if (key === 'lowCut') return value <= 22 ? '关' : `${Math.round(value)} Hz`
  if (key === 'lowFreq' || key === 'midFreq' || key === 'highFreq' || key === 'driveTone' || key === 'delayDamping' || key === 'reverbDamping') return hzText(value)
  if (key === 'midQ') return `Q ${value.toFixed(2)}`
  if (key === 'compThreshold' || key === 'masterThreshold') return `${value.toFixed(1)} dB`
  if (key === 'compRatio') return `${value.toFixed(1)}:1`
  if (key === 'compAttack' || key === 'compRelease' || key === 'reverbPreDelay') return `${Math.round(value * 1000)} ms`
  if (key === 'compMakeup') return `+${value.toFixed(1)} dB`
  if (key === 'driveAmount' || key === 'driveMix' || key === 'delayFeedback' || key === 'delayMix' || key === 'mix') return `${Math.round(value * 100)}%`
  if (key === 'delayTimeMs') return `${Math.round(value)} ms`
  if (key === 'decay') return `${value.toFixed(1)} s`
  return `${Math.round(value * bpm * 0 + value)}`
}

export interface MixerUiHost {
  getProject: () => JiProject
  getSelectedTrackId: () => string
  setSelectedTrackId: (id: string) => void
  drumVoices: (track: Track) => readonly DrumVoice[]
  audio: AudioEngine
  checkpoint: () => void
  commit: () => void
  onTracksChanged: () => void
}

export class StudioMixerController {
  private dialog: HTMLDialogElement
  private stripsEl: HTMLElement
  private rackEl: HTMLElement
  private meterFrame = 0
  private peakHolds = new Map<string, { value: number; clipAt: number }>()
  private eqDrag: { handle: 'hpf' | 'low' | 'mid' | 'high'; track: Track; wrap: HTMLElement } | null = null

  constructor(private host: MixerUiHost) {
    this.dialog = document.querySelector<HTMLDialogElement>('#mixer-dialog')!
    this.stripsEl = document.querySelector<HTMLElement>('#mixer-channels')!
    this.rackEl = document.querySelector<HTMLElement>('#mixer-fx-rack')!
    this.bindEvents()
  }

  open(): void {
    if (!this.dialog.open) this.dialog.showModal()
    this.render()
    this.startMeters()
  }

  close(): void {
    if (this.dialog.open) this.dialog.close()
    this.stopMeters()
  }

  private selectedTrack(): Track {
    const project = this.host.getProject()
    const id = this.host.getSelectedTrackId()
    return project.tracks.find(track => track.id === id) ?? project.tracks[0]
  }

  private syncAudio(): void {
    const project = this.host.getProject()
    this.host.audio.syncTracks(project.tracks, project.bpm, masterSettings(project))
  }

  render(): void {
    if (!this.dialog.open) return
    const project = this.host.getProject()
    const selected = this.selectedTrack()
    if (selected.id !== this.host.getSelectedTrackId()) this.host.setSelectedTrackId(selected.id)

    this.stripsEl.innerHTML = project.tracks.map((track, index) => this.renderChannelStrip(track, index, track.id === selected.id)).join('')
      + this.renderMasterStrip(project)

    this.rackEl.innerHTML = this.renderFxRack(selected, project.bpm)
  }

  private renderChannelStrip(track: Track, index: number, isSelected: boolean): string {
    const eq = eqSettings(track)
    const comp = compressorSettings(track)
    const drive = driveSettings(track)
    const delay = delaySettings(track)
    const reverb = reverbSettings(track)
    const eqActive = eq.enabled && (eq.lowCut > 22 || Math.abs(eq.low) > .05 || Math.abs(eq.mid) > .05 || Math.abs(eq.high) > .05)
    const revActive = reverb.enabled && reverb.mix > .005
    return `<section class="mixer-channel ${isSelected ? 'selected' : ''}" data-track-id="${esc(track.id)}" style="--track-color:${esc(track.color)}">
      <div class="strip-head" data-select-track="${esc(track.id)}">
        <small>${String(index + 1).padStart(2, '0')}</small>
        <strong title="${esc(track.name)}">${esc(track.name)}</strong>
      </div>
      <small class="mixer-source" title="${esc(track.instrument.name)}">${esc(track.instrument.name)}</small>
      <div class="fx-badges" data-select-track="${esc(track.id)}">
        <span class="fx-dot ${eqActive ? 'on' : ''}">EQ</span>
        <span class="fx-dot ${comp.enabled ? 'on' : ''}">CMP</span>
        <span class="fx-dot ${drive.enabled ? 'on' : ''}">SAT</span>
        <span class="fx-dot ${delay.enabled ? 'on' : ''}">DLY</span>
        <span class="fx-dot ${revActive ? 'on' : ''}">REV</span>
      </div>
      <div class="mixer-switches">
        <button data-mix-action="muted" class="${track.muted ? 'active' : ''}" title="静音">M</button>
        <button data-mix-action="solo" class="${track.solo ? 'active' : ''}" title="独奏">S</button>
        <button data-mix-action="reset" title="复位此轨全部效果">↺</button>
      </div>
      <label class="mixer-control compact-pan">
        <span>声像</span><output>${panText(track.pan)}</output>
        <input type="range" data-mix="pan" aria-label="声像" min="-1" max="1" step="0.01" value="${track.pan}" />
      </label>
      <div class="fader-stage">
        <div class="fader-wrap">
          <input class="vertical-fader" type="range" data-mix="volume" aria-label="轨道音量" min="0" max="1.25" step="0.01" value="${track.volume}" />
        </div>
        <div class="vu-meter" data-meter-track="${esc(track.id)}">
          <div class="vu-clip"></div>
          <div class="vu-track"><div class="vu-fill"></div><div class="vu-peak"></div></div>
        </div>
      </div>
      <output class="fader-readout" data-vol-out="${esc(track.id)}">${levelText(track.volume)}</output>
    </section>`
  }

  private renderMasterStrip(project: JiProject): string {
    const master = masterSettings(project)
    return `<section class="mixer-master-strip" data-master-strip>
      <div class="strip-head"><small>MST</small><strong>主总线</strong></div>
      <small class="mixer-source">Master Limiter</small>
      <div class="mixer-switches">
        <button data-master-action="limiter" class="${master.limiterEnabled ? 'active' : ''}" title="主总线防削波限制器">LIM</button>
        <button data-master-action="reset" title="复位主总线">↺</button>
      </div>
      <label class="mixer-control compact-pan">
        <span>阈值</span><output>${master.limiterThreshold.toFixed(1)} dB</output>
        <input type="range" data-master="masterThreshold" aria-label="主限制器阈值" min="-24" max="0" step="0.5" value="${master.limiterThreshold}" />
      </label>
      <div class="fader-stage master-stage">
        <div class="fader-wrap">
          <input class="vertical-fader" type="range" data-master="masterVolume" aria-label="主总线音量" min="0" max="1.25" step="0.01" value="${master.volume}" />
        </div>
        <div class="vu-stereo">
          <div class="vu-meter" data-meter-master="L"><div class="vu-clip"></div><div class="vu-track"><div class="vu-fill"></div><div class="vu-peak"></div></div></div>
          <div class="vu-meter" data-meter-master="R"><div class="vu-clip"></div><div class="vu-track"><div class="vu-fill"></div><div class="vu-peak"></div></div></div>
        </div>
      </div>
      <output class="fader-readout" data-master-out="volume">${levelText(master.volume)}</output>
    </section>`
  }

  private renderFxRack(track: Track, bpm: number): string {
    const eq = eqSettings(track)
    const comp = compressorSettings(track)
    const drive = driveSettings(track)
    const delay = delaySettings(track)
    const reverb = reverbSettings(track)
    const slider = (key: string, label: string, value: number, min: number, max: number, step: number) =>
      `<label class="mixer-control"><span>${esc(label)}</span><output data-out="${key}">${formatValue(key, value, bpm)}</output><input type="range" data-mix="${key}" aria-label="${esc(label)}" min="${min}" max="${max}" step="${step}" value="${value}" /></label>`

    const syncedMs = Math.round(delayTimeSeconds(delay, bpm) * 1000)

    return `<div class="fx-rack-inner" data-track-id="${esc(track.id)}" style="--track-color:${esc(track.color)}">
      <header class="fx-rack-header">
        <div class="fx-rack-title">
          <span class="fx-track-dot"></span>
          <strong>${esc(track.name)}</strong>
          <small>${esc(track.instrument.name)}</small>
        </div>
        <div class="fx-preset-bar" aria-label="效果器快捷预设">
          ${FX_PRESETS.map(preset => `<button class="fx-preset-btn" data-fx-preset="${preset.id}">${esc(preset.name)}</button>`).join('')}
        </div>
      </header>

      <div class="fx-grid">
        <!-- 4-Band Parametric EQ -->
        <section class="fx-card fx-card-eq ${eq.enabled ? '' : 'off'}">
          <header class="fx-card-head">
            <button class="fx-power ${eq.enabled ? 'on' : ''}" data-fx-toggle="eq" aria-pressed="${eq.enabled}">●</button>
            <h4>参数均衡器 · 4-Band EQ</h4>
          </header>
          <div class="eq-graph-wrap">${eqCurveMarkup(track)}</div>
          <div class="fx-sliders-grid eq-sliders">
            ${slider('lowCut', '低切 HPF', eq.lowCut, 20, 400, 1)}
            ${slider('low', '低频增益', eq.low, -18, 18, .5)}
            ${slider('lowFreq', '低频频点', eq.lowFreq, 40, 420, 2)}
            ${slider('mid', '中频增益', eq.mid, -18, 18, .5)}
            ${slider('midFreq', '中频频点', eq.midFreq, 220, 6000, 10)}
            ${slider('midQ', '中频带宽 Q', eq.midQ, .3, 6, .05)}
            ${slider('high', '高频增益', eq.high, -18, 18, .5)}
            ${slider('highFreq', '高频频点', eq.highFreq, 2200, 14000, 50)}
          </div>
        </section>

        <!-- Dynamics Compressor -->
        <section class="fx-card ${comp.enabled ? '' : 'off'}">
          <header class="fx-card-head">
            <button class="fx-power ${comp.enabled ? 'on' : ''}" data-fx-toggle="compressor" aria-pressed="${comp.enabled}">●</button>
            <h4>压缩器 · Compressor</h4>
            <span class="gr-readout" data-gr-text="${esc(track.id)}">GR 0.0 dB</span>
          </header>
          <div class="gr-meter"><div class="gr-bar" data-gr-bar="${esc(track.id)}"></div></div>
          <div class="fx-sliders-grid">
            ${slider('compThreshold', '阈值', comp.threshold, -40, 0, .5)}
            ${slider('compRatio', '压缩比', comp.ratio, 1, 16, .2)}
            ${slider('compAttack', '起音', comp.attack, .001, .1, .001)}
            ${slider('compRelease', '释放', comp.release, .05, .8, .01)}
            ${slider('compMakeup', '补偿增益', comp.makeup, 0, 12, .5)}
          </div>
        </section>

        <!-- Warmth / Tape Drive -->
        <section class="fx-card ${drive.enabled ? '' : 'off'}">
          <header class="fx-card-head">
            <button class="fx-power ${drive.enabled ? 'on' : ''}" data-fx-toggle="drive" aria-pressed="${drive.enabled}">●</button>
            <h4>暖色饱和 · Tape Warmth</h4>
          </header>
          <div class="drive-visual" data-drive-visual>${driveCurveMarkup(drive.amount, drive.enabled)}</div>
          <div class="fx-sliders-grid">
            ${slider('driveAmount', '驱动量', drive.amount, 0, 1, .01)}
            ${slider('driveTone', '音色明暗', drive.tone, 1200, 16000, 100)}
            ${slider('driveMix', '干湿比', drive.mix, 0, 1, .01)}
          </div>
        </section>

        <!-- Stereo / Ping-Pong Delay -->
        <section class="fx-card ${delay.enabled ? '' : 'off'}">
          <header class="fx-card-head">
            <button class="fx-power ${delay.enabled ? 'on' : ''}" data-fx-toggle="delay" aria-pressed="${delay.enabled}">●</button>
            <h4>立体声延迟 · Delay</h4>
            <div class="fx-mini-toggles">
              <button class="pill-btn ${delay.sync ? 'active' : ''}" data-delay-flag="sync">BPM 同步</button>
              <button class="pill-btn ${delay.pingPong ? 'active' : ''}" data-delay-flag="pingPong">乒乓</button>
            </div>
          </header>
          ${delay.sync
            ? `<div class="pill-row">${DIVISIONS.map(d => `<button class="pill-btn ${delay.division === d.id ? 'active' : ''}" data-delay-div="${d.id}">${d.label}</button>`).join('')}<span class="sync-ms">${syncedMs} ms</span></div>`
            : slider('delayTimeMs', '延迟时间', delay.timeMs, 40, 1200, 5)}
          <div class="fx-sliders-grid">
            ${slider('delayFeedback', '反馈量', delay.feedback, 0, .82, .01)}
            ${slider('delayDamping', '高频阻尼', delay.damping, 1000, 14000, 100)}
            ${slider('delayMix', '混合比', delay.mix, 0, .75, .01)}
          </div>
        </section>

        <!-- Multi-Space Convolver Reverb -->
        <section class="fx-card ${reverb.enabled ? '' : 'off'}">
          <header class="fx-card-head">
            <button class="fx-power ${reverb.enabled ? 'on' : ''}" data-fx-toggle="reverb" aria-pressed="${reverb.enabled}">●</button>
            <h4>多空间混响 · Reverb</h4>
          </header>
          <div class="pill-row">
            ${SPACES.map(space => `<button class="pill-btn ${reverb.space === space ? 'active' : ''}" data-reverb-space="${space}">${REVERB_SPACE_LABELS[space]}</button>`).join('')}
          </div>
          <div class="fx-sliders-grid">
            ${slider('mix', '混响量', reverb.mix, 0, .75, .01)}
            ${slider('decay', '衰减时间', reverb.decay, .2, 6, .1)}
            ${slider('reverbPreDelay', '预延迟', reverb.preDelay, 0, .12, .002)}
            ${slider('reverbDamping', '高频阻尼', reverb.damping, 1800, 14000, 100)}
          </div>
        </section>
      </div>

      ${track.type === 'drum' ? `<details class="drum-mixer-details"><summary>单鼓件电平控制（${this.host.drumVoices(track).length} 件）</summary><div class="fx-sliders-grid">${this.host.drumVoices(track).map(voice => slider(`drum:${voice.id}`, voice.name, drumLevel(track, voice.id), 0, 2, .01)).join('')}</div></details>` : ''}
    </div>`
  }

  private applyTrackParam(track: Track, key: string, value: number): void {
    if (key === 'volume' || key === 'pan') {
      track[key] = value
    } else if (key.startsWith('drum:')) {
      track.drumVolumes = { ...track.drumVolumes, [key.slice(5)]: value }
    } else if (key === 'low' || key === 'mid' || key === 'high' || key === 'lowCut' || key === 'lowFreq' || key === 'midFreq' || key === 'midQ' || key === 'highFreq') {
      track.eq = { ...eqSettings(track), [key]: value }
    } else if (key === 'compThreshold' || key === 'compRatio' || key === 'compAttack' || key === 'compRelease' || key === 'compMakeup') {
      const prop = { compThreshold: 'threshold', compRatio: 'ratio', compAttack: 'attack', compRelease: 'release', compMakeup: 'makeup' }[key]!
      track.compressor = { ...compressorSettings(track), [prop]: value }
    } else if (key === 'driveAmount' || key === 'driveTone' || key === 'driveMix') {
      const prop = { driveAmount: 'amount', driveTone: 'tone', driveMix: 'mix' }[key]!
      track.drive = { ...driveSettings(track), [prop]: value }
    } else if (key === 'delayTimeMs' || key === 'delayFeedback' || key === 'delayDamping' || key === 'delayMix') {
      const prop = { delayTimeMs: 'timeMs', delayFeedback: 'feedback', delayDamping: 'damping', delayMix: 'mix' }[key]!
      track.delay = { ...delaySettings(track), [prop]: value }
    } else if (key === 'mix' || key === 'decay' || key === 'reverbPreDelay' || key === 'reverbDamping') {
      const prop = { mix: 'mix', decay: 'decay', reverbPreDelay: 'preDelay', reverbDamping: 'damping' }[key]!
      track.reverb = { ...reverbSettings(track), [prop]: value }
    }
  }

  private updateEqGraph(track: Track): void {
    const svg = this.rackEl.querySelector<SVGSVGElement>('[data-eq-graph]')
    if (!svg) return
    const eq = eqSettings(track)
    svg.classList.toggle('bypassed', !eq.enabled)
    const midY = dbToY(0), samples = 96, points: string[] = []
    for (let i = 0; i <= samples; i++) {
      const x = EQ_PAD_X + (i / samples) * (EQ_WIDTH - EQ_PAD_X * 2)
      const y = dbToY(eqResponseDb(eq, xToFreq(x)))
      points.push(`${x.toFixed(1)},${y.toFixed(1)}`)
    }
    const linePath = `M ${points.join(' L ')}`
    const fillPath = `${linePath} L ${(EQ_WIDTH - EQ_PAD_X).toFixed(1)},${midY.toFixed(1)} L ${EQ_PAD_X.toFixed(1)},${midY.toFixed(1)} Z`
    svg.querySelector<SVGPathElement>('.eq-curve')?.setAttribute('d', linePath)
    svg.querySelector<SVGPathElement>('.eq-fill')?.setAttribute('d', fillPath)
    const coords: Record<string, [number, number]> = {
      hpf: [freqToX(eq.lowCut), midY],
      low: [freqToX(eq.lowFreq), dbToY(eq.low)],
      mid: [freqToX(eq.midFreq), dbToY(eq.mid)],
      high: [freqToX(eq.highFreq), dbToY(eq.high)]
    }
    for (const [name, [hx, hy]] of Object.entries(coords)) {
      svg.querySelector<SVGGElement>(`[data-eq-handle="${name}"]`)?.setAttribute('transform', `translate(${hx.toFixed(1)},${hy.toFixed(1)})`)
    }
  }

  private updateDriveGraph(track: Track): void {
    const wrap = this.rackEl.querySelector<HTMLElement>('[data-drive-visual]')
    if (!wrap) return
    const drive = driveSettings(track)
    wrap.innerHTML = driveCurveMarkup(drive.amount, drive.enabled)
  }

  private updateBadges(track: Track): void {
    const strip = this.stripsEl.querySelector<HTMLElement>(`.mixer-channel[data-track-id="${CSS.escape(track.id)}"] .fx-badges`)
    if (!strip) return
    const eq = eqSettings(track), comp = compressorSettings(track), drive = driveSettings(track), delay = delaySettings(track), rev = reverbSettings(track)
    const flags = [
      eq.enabled && (eq.lowCut > 22 || Math.abs(eq.low) > .05 || Math.abs(eq.mid) > .05 || Math.abs(eq.high) > .05),
      comp.enabled, drive.enabled, delay.enabled, rev.enabled && rev.mix > .005
    ]
    strip.querySelectorAll('.fx-dot').forEach((el, i) => el.classList.toggle('on', Boolean(flags[i])))
  }

  private bindEvents(): void {
    this.dialog.addEventListener('close', () => this.stopMeters())

    const onPointerDownCheckpoint = (event: Event) => {
      if ((event.target as HTMLElement).matches('input')) this.host.checkpoint()
    }
    const onKeyCheckpoint = (event: KeyboardEvent) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) this.host.checkpoint()
    }

    for (const container of [this.stripsEl, this.rackEl]) {
      container.addEventListener('pointerdown', onPointerDownCheckpoint)
      container.addEventListener('keydown', onKeyCheckpoint)
      container.addEventListener('change', () => this.host.onTracksChanged())
    }

    // 滑块实时联动（频道条 + Master + FX Rack）
    const onInput = (event: Event) => {
      const input = event.target as HTMLInputElement
      const project = this.host.getProject()
      const masterKey = input.dataset.master
      if (masterKey) {
        const value = Number(input.value)
        const current = masterSettings(project)
        project.master = masterKey === 'masterVolume'
          ? { ...current, volume: value }
          : { ...current, limiterThreshold: value }
        const out = input.closest('label')?.querySelector('output')
        if (out) out.textContent = formatValue(masterKey, value, project.bpm)
        if (masterKey === 'masterVolume') {
          const readout = this.stripsEl.querySelector<HTMLElement>('[data-master-out="volume"]')
          if (readout) readout.textContent = levelText(value)
        }
        this.syncAudio(); this.host.commit()
        return
      }
      const key = input.dataset.mix
      const ownerId = input.closest<HTMLElement>('[data-track-id]')?.dataset.trackId
      const track = project.tracks.find(item => item.id === ownerId)
      if (!track || !key) return
      const value = Number(input.value)
      this.applyTrackParam(track, key, value)
      const out = input.closest('label')?.querySelector('output')
      if (out) out.textContent = formatValue(key, value, project.bpm)
      if (key === 'volume') {
        const readout = this.stripsEl.querySelector<HTMLElement>(`[data-vol-out="${CSS.escape(track.id)}"]`)
        if (readout) readout.textContent = levelText(value)
      }
      if (key === 'low' || key === 'mid' || key === 'high' || key === 'lowCut' || key === 'lowFreq' || key === 'midFreq' || key === 'midQ' || key === 'highFreq') {
        this.updateEqGraph(track)
      }
      if (key === 'driveAmount') this.updateDriveGraph(track)
      this.updateBadges(track)
      this.syncAudio(); this.host.commit()
    }
    this.stripsEl.addEventListener('input', onInput)
    this.rackEl.addEventListener('input', onInput)

    // 频道条点击事件（选中轨道、M/S/复位、Master 开关）
    this.stripsEl.addEventListener('click', event => {
      const target = event.target as HTMLElement
      const project = this.host.getProject()

      const masterAction = target.closest<HTMLElement>('[data-master-action]')?.dataset.masterAction
      if (masterAction) {
        this.host.checkpoint()
        const current = masterSettings(project)
        if (masterAction === 'limiter') project.master = { ...current, limiterEnabled: !current.limiterEnabled }
        else project.master = { volume: .85, limiterEnabled: true, limiterThreshold: -10 }
        this.syncAudio(); this.render(); this.host.commit()
        return
      }

      const actionBtn = target.closest<HTMLElement>('[data-mix-action]')
      if (actionBtn) {
        const track = project.tracks.find(item => item.id === actionBtn.closest<HTMLElement>('[data-track-id]')?.dataset.trackId)
        if (!track) return
        this.host.checkpoint()
        const key = actionBtn.dataset.mixAction
        if (key === 'muted' || key === 'solo') track[key] = !track[key]
        else {
          track.volume = .8; track.pan = 0; track.drumVolumes = {}
          FX_PRESETS.find(preset => preset.id === 'reset')?.apply(track)
        }
        this.syncAudio(); this.render(); this.host.onTracksChanged(); this.host.commit()
        return
      }

      const selectEl = target.closest<HTMLElement>('[data-select-track]')
      if (selectEl) {
        this.host.setSelectedTrackId(selectEl.dataset.selectTrack!)
        this.render()
      }
    })

    // FX Rack 点击事件（模块旁通开关、预设、延迟分拍/同步/乒乓、混响空间）
    this.rackEl.addEventListener('click', event => {
      const target = event.target as HTMLElement
      const track = this.selectedTrack()

      const presetId = target.closest<HTMLElement>('[data-fx-preset]')?.dataset.fxPreset
      if (presetId) {
        const preset = FX_PRESETS.find(item => item.id === presetId)
        if (!preset) return
        this.host.checkpoint(); preset.apply(track)
        this.syncAudio(); this.render(); this.host.commit()
        return
      }

      const toggle = target.closest<HTMLElement>('[data-fx-toggle]')?.dataset.fxToggle
      if (toggle) {
        this.host.checkpoint()
        if (toggle === 'eq') track.eq = { ...eqSettings(track), enabled: !eqSettings(track).enabled }
        else if (toggle === 'compressor') track.compressor = { ...compressorSettings(track), enabled: !compressorSettings(track).enabled }
        else if (toggle === 'drive') track.drive = { ...driveSettings(track), enabled: !driveSettings(track).enabled }
        else if (toggle === 'delay') track.delay = { ...delaySettings(track), enabled: !delaySettings(track).enabled }
        else if (toggle === 'reverb') track.reverb = { ...reverbSettings(track), enabled: !reverbSettings(track).enabled }
        this.syncAudio(); this.render(); this.host.commit()
        return
      }

      const delayFlag = target.closest<HTMLElement>('[data-delay-flag]')?.dataset.delayFlag
      if (delayFlag === 'sync' || delayFlag === 'pingPong') {
        this.host.checkpoint()
        const d = delaySettings(track)
        track.delay = { ...d, [delayFlag]: !d[delayFlag] }
        this.syncAudio(); this.render(); this.host.commit()
        return
      }

      const div = target.closest<HTMLElement>('[data-delay-div]')?.dataset.delayDiv as DelayDivision | undefined
      if (div) {
        this.host.checkpoint()
        track.delay = { ...delaySettings(track), division: div }
        this.syncAudio(); this.render(); this.host.commit()
        return
      }

      const space = target.closest<HTMLElement>('[data-reverb-space]')?.dataset.reverbSpace as ReverbSpace | undefined
      if (space) {
        this.host.checkpoint()
        track.reverb = { ...reverbSettings(track), space }
        this.syncAudio(); this.render(); this.host.commit()
      }
    })

    // EQ 交互式 SVG 曲线节点拖拽 & 滚轮调 Q
    this.rackEl.addEventListener('pointerdown', event => {
      const handleEl = (event.target as HTMLElement).closest<SVGGElement>('[data-eq-handle]')
      const wrap = handleEl?.closest<HTMLElement>('.eq-graph-wrap')
      if (!handleEl || !wrap) return
      event.preventDefault()
      this.host.checkpoint()
      this.eqDrag = { handle: handleEl.dataset.eqHandle as 'hpf' | 'low' | 'mid' | 'high', track: this.selectedTrack(), wrap }
    })

    const onMoveEq = (event: PointerEvent) => {
      if (!this.eqDrag) return
      const { handle, track, wrap } = this.eqDrag
      const svg = wrap.querySelector<SVGSVGElement>('[data-eq-graph]')
      if (!svg) return
      const rect = svg.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const sx = ((event.clientX - rect.left) / rect.width) * EQ_WIDTH
      const sy = ((event.clientY - rect.top) / rect.height) * EQ_HEIGHT
      const eq = eqSettings(track)
      const hz = xToFreq(sx), db = yToDb(sy)
      if (handle === 'hpf') eq.lowCut = Math.max(20, Math.min(400, Math.round(hz)))
      else if (handle === 'low') { eq.lowFreq = Math.max(40, Math.min(420, Math.round(hz))); eq.low = db }
      else if (handle === 'mid') { eq.midFreq = Math.max(220, Math.min(6000, Math.round(hz))); eq.mid = db }
      else if (handle === 'high') { eq.highFreq = Math.max(2200, Math.min(14000, Math.round(hz))); eq.high = db }
      track.eq = eq
      this.syncEqSliders(track)
      this.updateEqGraph(track)
      this.updateBadges(track)
      this.syncAudio()
    }
    const onEndEq = () => {
      if (!this.eqDrag) return
      this.eqDrag = null
      this.host.commit()
    }
    document.addEventListener('pointermove', onMoveEq)
    document.addEventListener('pointerup', onEndEq)
    document.addEventListener('pointercancel', onEndEq)
    window.addEventListener('blur', onEndEq)

    this.rackEl.addEventListener('wheel', event => {
      const handleEl = (event.target as HTMLElement).closest<SVGGElement>('[data-eq-handle="mid"]')
      if (!handleEl) return
      event.preventDefault()
      const track = this.selectedTrack()
      const eq = eqSettings(track)
      const step = event.deltaY < 0 ? .15 : -.15
      eq.midQ = Math.round(Math.max(.3, Math.min(6, eq.midQ + step)) * 20) / 20
      track.eq = eq
      this.syncEqSliders(track)
      this.updateEqGraph(track)
      this.syncAudio(); this.host.commit()
    }, { passive: false })
  }

  private syncEqSliders(track: Track): void {
    const eq = eqSettings(track), bpm = this.host.getProject().bpm
    const pairs: Array<[string, number]> = [
      ['lowCut', eq.lowCut], ['low', eq.low], ['lowFreq', eq.lowFreq],
      ['mid', eq.mid], ['midFreq', eq.midFreq], ['midQ', eq.midQ],
      ['high', eq.high], ['highFreq', eq.highFreq]
    ]
    for (const [key, val] of pairs) {
      const input = this.rackEl.querySelector<HTMLInputElement>(`input[data-mix="${key}"]`)
      if (input) input.value = String(val)
      const out = this.rackEl.querySelector<HTMLElement>(`output[data-out="${key}"]`)
      if (out) out.textContent = formatValue(key, val, bpm)
    }
  }

  private startMeters(): void {
    if (this.meterFrame) return
    const tick = () => {
      if (!this.dialog.open) { this.meterFrame = 0; return }
      const now = performance.now()
      const reading = this.host.audio.readMeters()

      const paintMeter = (el: HTMLElement | null, key: string, peak: number) => {
        if (!el) return
        const pct = peakToPercent(peak)
        const prev = this.peakHolds.get(key) ?? { value: 0, clipAt: 0 }
        const hold = pct >= prev.value ? pct : Math.max(pct, prev.value - .45)
        const clipAt = peak >= .98 ? now : prev.clipAt
        this.peakHolds.set(key, { value: hold, clipAt })
        const fill = el.querySelector<HTMLElement>('.vu-fill')
        const peakBar = el.querySelector<HTMLElement>('.vu-peak')
        const clip = el.querySelector<HTMLElement>('.vu-clip')
        if (fill) fill.style.height = `${pct.toFixed(1)}%`
        if (peakBar) peakBar.style.bottom = `${hold.toFixed(1)}%`
        if (clip) clip.classList.toggle('hot', now - clipAt < 1800)
      }

      for (const [id, data] of reading.tracks) {
        const safeId = CSS.escape(id)
        paintMeter(this.stripsEl.querySelector<HTMLElement>(`[data-meter-track="${safeId}"]`), `t:${id}`, data.peak)
        const grBar = this.rackEl.querySelector<HTMLElement>(`[data-gr-bar="${safeId}"]`)
        const grText = this.rackEl.querySelector<HTMLElement>(`[data-gr-text="${safeId}"]`)
        if (grBar && grText) {
          const gr = Math.min(0, data.grDb)
          grBar.style.width = `${Math.min(100, (-gr / 24) * 100).toFixed(1)}%`
          grText.textContent = `GR ${gr.toFixed(1)} dB`
        }
      }
      paintMeter(this.stripsEl.querySelector<HTMLElement>('[data-meter-master="L"]'), 'm:L', reading.master.left)
      paintMeter(this.stripsEl.querySelector<HTMLElement>('[data-meter-master="R"]'), 'm:R', reading.master.right)

      this.meterFrame = requestAnimationFrame(tick)
    }
    this.meterFrame = requestAnimationFrame(tick)
  }

  private stopMeters(): void {
    if (this.meterFrame) { cancelAnimationFrame(this.meterFrame); this.meterFrame = 0 }
  }
}
