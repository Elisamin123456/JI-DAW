/**
 * 内置合成器预置与 Xenharmonic 声学合成引擎。
 *
 * 设计铁律：
 * - 所有音色严格保留音符传入的纯律/微分音频率，绝不对振荡器偷偷加随机失谐；
 * - 表现力来自精确整数比 FM 包络、分层独立衰减、动态共振峰滤波、短促气声/擦弦瞬态、
 *   延迟柔和颤音与零失谐立体声扩散；
 * - 实时播放与离线分块导出（elapsed > 0）共用本文件，确定性种子保证两边完全一致。
 */
export type SynthCategory = 'xen-solo' | 'xen-pad' | 'classic'

export interface SynthLayer {
  waveform: OscillatorType
  ratio: number
  gain: number
  /** FC/NES 风格脉冲的占空比；省略时使用 waveform 的标准波形。 */
  pulseWidth?: number
  /** 需要逐级量化波形时使用的芯片波形。 */
  chipWave?: 'fc-triangle'
  /** 可选的分层独立衰减时间（秒），用于让高次泛音快衰而基频纯净延展。 */
  decay?: number
  /** 分层衰减后的维持比例（0–1，默认 1）。 */
  sustain?: number
}

export interface SynthFmSpec {
  /** 调制器相对基频的精确比值（整数比保证零失谐）。 */
  ratio: number
  /** 起音峰值调制指数（调制频偏 = frequency * indexPeak）。 */
  indexPeak: number
  /** 延音维持调制指数。 */
  indexSustain: number
  attack: number
  decay: number
  waveform?: OscillatorType
}

export interface SynthFormantBand {
  /** 起始中心频率（Hz）。 */
  freq: number
  /** 可选目标中心频率（用于 Pad 慢速元音/共振峰漂移）。 */
  freqTo?: number
  /** 从 freq 过渡到 freqTo 的时长（秒）。 */
  morphSeconds?: number
  Q: number
  gain: number
}

export interface SynthFormantLfo {
  rateHz: number
  depthHz: number
}

export interface SynthTransientSpec {
  duration: number
  /** 固定中心频率，或按基频倍频跟随。 */
  freq?: number
  freqRatio?: number
  Q: number
  gain: number
}

export interface SynthBreathSpec {
  rateHz: number
  /** 柔和音量呼吸深度（0–0.2，绝不改动音高，保证严格 0 音分失谐）。 */
  depthGain: number
  /** 起音延迟（秒）：起音稳固后缓缓淡入呼吸感。 */
  delay: number
  ramp: number
}

export interface SynthPreset {
  id: string
  category: SynthCategory
  name: string
  description: string
  layers: readonly SynthLayer[]
  attack: number
  decay: number
  sustain: number
  release: number
  level: number
  filterRatio?: number
  filterSustainRatio?: number
  filterMin?: number
  filterMax?: number
  filterQ?: number
  filterAttack?: number
  filterDecay?: number
  filterStages?: 1 | 2
  fm?: SynthFmSpec
  formants?: readonly SynthFormantBand[]
  /** 并联共振峰时的直通干声比例（0–1）。 */
  formantDry?: number
  formantLfo?: SynthFormantLfo
  transient?: SynthTransientSpec
  breath?: SynthBreathSpec
  /** 零失谐立体声扩散：左右声道微滤波偏移比例（如 0.08）。 */
  stereoFilterSpread?: number
  /** 零失谐立体声微延迟（毫秒，仅用于柔和 Pad 声场展开）。 */
  stereoHaasMs?: number
  /** 高频空气感搁架增益（dB）。 */
  airShelfDb?: number
}

export const SYNTH_INSTRUMENTS: readonly SynthPreset[] = [
  // ── Xenharmonic 独奏（4 款 · 全程极速起音 2–6ms、泛音清晰） ──────────────
  {
    id: 'xen-fm-solo',
    category: 'xen-solo',
    name: '琉璃电钢 (Crisp FM)',
    description: '3ms 瞬间起音的 1:2 整数比 FM 电钢/独奏，泛音明亮持久，零失谐，7/11/13 限旋律与和弦都清透',
    layers: [
      { waveform: 'sine', ratio: 1, gain: 1 },
      { waveform: 'sine', ratio: 2, gain: .36, decay: .55, sustain: .42 },
      { waveform: 'sine', ratio: 3, gain: .18, decay: .32, sustain: .22 }
    ],
    fm: { ratio: 2, indexPeak: 2.3, indexSustain: .62, attack: .002, decay: .28, waveform: 'sine' },
    transient: { duration: .012, freqRatio: 5, Q: 1.5, gain: .07 },
    attack: .003, decay: .36, sustain: .76, release: .28, level: .24,
    filterRatio: 36, filterSustainRatio: 20, filterMin: 1400, filterMax: 16500, filterQ: .25,
    filterDecay: .35, airShelfDb: 2.5
  },
  {
    id: 'xen-velvet-wind',
    category: 'xen-solo',
    name: '澄明亮簧 (Bright Reed)',
    description: '6ms 利落起音的窄脉冲与锯齿复合簧管，中高频通透有骨感，比裸方波更立体饱满',
    layers: [
      { waveform: 'square', ratio: 1, gain: .95, pulseWidth: .28 },
      { waveform: 'sawtooth', ratio: 1, gain: .48 },
      { waveform: 'sine', ratio: 2, gain: .28, decay: .4, sustain: .62 }
    ],
    formants: [
      { freq: 680, Q: 1.5, gain: .55 },
      { freq: 1850, Q: 1.9, gain: .45 }
    ],
    formantDry: .74,
    attack: .006, decay: .18, sustain: .86, release: .22, level: .19,
    filterRatio: 38, filterSustainRatio: 24, filterMin: 1400, filterMax: 16500, filterQ: .2,
    filterDecay: .22, airShelfDb: 2
  },
  {
    id: 'xen-crystal-pluck',
    category: 'xen-solo',
    name: '羽管拨弦 (Harpsichord Pluck)',
    description: '2ms 钢丝般脆爽起音的羽管键琴/拨弦，窄脉冲与亮泛音颗粒分明，保留适中延音体量',
    layers: [
      { waveform: 'square', ratio: 1, gain: .85, pulseWidth: .18, decay: .55, sustain: .22 },
      { waveform: 'sawtooth', ratio: 1, gain: .45, decay: .38, sustain: .16 },
      { waveform: 'sine', ratio: 2, gain: .42, decay: .42, sustain: .18 },
      { waveform: 'sine', ratio: 3, gain: .28, decay: .22, sustain: .08 },
      { waveform: 'sine', ratio: 4, gain: .16, decay: .14, sustain: .04 }
    ],
    fm: { ratio: 3, indexPeak: 1.45, indexSustain: .12, attack: .001, decay: .11, waveform: 'sine' },
    transient: { duration: .01, freqRatio: 6.5, Q: 1.4, gain: .11 },
    attack: .002, decay: .68, sustain: .24, release: .42, level: .23,
    filterRatio: 44, filterSustainRatio: 16, filterMin: 1200, filterMax: 17000, filterQ: .3,
    filterDecay: .32, airShelfDb: 3
  },
  {
    id: 'xen-bowed-halo',
    category: 'xen-solo',
    name: '锋利复调 (Crisp Poly Lead)',
    description: '5ms 秒响的带限锯齿+脉冲复调主奏，声部棱角清晰、多声部对位并行绝不糊成一团',
    layers: [
      { waveform: 'sawtooth', ratio: 1, gain: 1 },
      { waveform: 'square', ratio: 1, gain: .46, pulseWidth: .36 },
      { waveform: 'sine', ratio: 2, gain: .22 }
    ],
    attack: .005, decay: .16, sustain: .82, release: .22, level: .15,
    filterRatio: 42, filterSustainRatio: 26, filterMin: 1300, filterMax: 17000, filterQ: .25,
    filterDecay: .2, airShelfDb: 1.5
  },

  // ── Xenharmonic 持续和声 / Pad（4 款 · 拒绝慢起音，4–18ms 干脆落拍） ──────
  {
    id: 'xen-silk-pad',
    category: 'xen-pad',
    name: '明澈风琴和声 (Clear Harmonium)',
    description: '12ms 干脆落拍的簧风琴/明澈持续和声，零失谐、零梳状浑浊，一拍和弦瞬间锁准纯律谐振',
    layers: [
      { waveform: 'sawtooth', ratio: 1, gain: .78 },
      { waveform: 'square', ratio: 1, gain: .32, pulseWidth: .42 },
      { waveform: 'sine', ratio: 2, gain: .44 },
      { waveform: 'sine', ratio: 3, gain: .22 },
      { waveform: 'sine', ratio: 4, gain: .12 }
    ],
    stereoFilterSpread: .06,
    attack: .012, decay: .22, sustain: .88, release: .38, level: .18,
    filterRatio: 28, filterSustainRatio: 18, filterMin: 1100, filterMax: 15000, filterQ: .18,
    filterDecay: .25, airShelfDb: 2
  },
  {
    id: 'xen-glass-pad',
    category: 'xen-pad',
    name: '晶透钟琴延音 (Bright Glass Sustain)',
    description: '4ms 清脆叮击起音 + 纯净 1–4 倍整数泛音长延音，专为高限持续和声的泛音共鸣打造',
    layers: [
      { waveform: 'sine', ratio: 1, gain: 1 },
      { waveform: 'sine', ratio: 2, gain: .52, decay: .9, sustain: .58 },
      { waveform: 'sine', ratio: 3, gain: .26, decay: .65, sustain: .36 },
      { waveform: 'sine', ratio: 4, gain: .16, decay: .45, sustain: .22 }
    ],
    fm: { ratio: 2, indexPeak: 1.4, indexSustain: .26, attack: .002, decay: .36, waveform: 'sine' },
    stereoFilterSpread: .07,
    airShelfDb: 3.5,
    attack: .004, decay: .45, sustain: .78, release: .65, level: .23,
    filterRatio: 36, filterSustainRatio: 22, filterMin: 1400, filterMax: 16500, filterQ: .15,
    filterDecay: .4
  },
  {
    id: 'xen-sub-drone',
    category: 'xen-pad',
    name: '紧实纯律低音 (Tight Harmonic Bass)',
    description: '5ms 瞬发低音，次低频托底叠加清晰锯齿中频轮廓，低声部音高利落可辨不发闷',
    layers: [
      { waveform: 'sine', ratio: .5, gain: .62 },
      { waveform: 'sawtooth', ratio: 1, gain: .82 },
      { waveform: 'square', ratio: 1, gain: .36, pulseWidth: .3 },
      { waveform: 'sine', ratio: 2, gain: .24 }
    ],
    attack: .005, decay: .2, sustain: .86, release: .26, level: .2,
    filterRatio: 22, filterSustainRatio: 12, filterMin: 420, filterMax: 9500, filterQ: .3,
    filterDecay: .22
  },
  {
    id: 'xen-choir-pad',
    category: 'xen-pad',
    name: '明朗圣咏合成 (Crisp Vocal Synth)',
    description: '18ms 干脆起音的明朗宽共振峰合唱合成器，去掉浑浊慢淡入，长音和声立体清澈',
    layers: [
      { waveform: 'sawtooth', ratio: 1, gain: .82 },
      { waveform: 'square', ratio: 1, gain: .34, pulseWidth: .4 },
      { waveform: 'sine', ratio: 2, gain: .32 }
    ],
    formants: [
      { freq: 520, Q: 1.8, gain: .68 },
      { freq: 1180, Q: 2.1, gain: .56 },
      { freq: 2550, Q: 2.4, gain: .34 }
    ],
    formantDry: .56,
    stereoFilterSpread: .06,
    airShelfDb: 2.5,
    attack: .018, decay: .24, sustain: .88, release: .48, level: .22,
    filterRatio: 28, filterSustainRatio: 18, filterMin: 1200, filterMax: 15000, filterQ: .18
  },

  // ── 经典合成器（保留原有 13 款，100% 兼容旧工程） ────────────────
  { id: 'pure-sine', category: 'classic', name: '纯正弦', description: '无附加泛音，最适合检查纯律拍频', layers: [{ waveform: 'sine', ratio: 1, gain: 1 }], attack: .01, decay: .05, sustain: .92, release: .18, level: .22 },
  { id: 'fc-pulse-12', category: 'classic', name: 'FC 脉冲 12.5%', description: '明亮纤细的早期 FC/NES 窄脉冲，无失谐、无音色低通', layers: [{ waveform: 'square', ratio: 1, gain: 1, pulseWidth: .125 }], attack: .004, decay: .08, sustain: .86, release: .09, level: .105 },
  { id: 'fc-pulse-25', category: 'classic', name: 'FC 脉冲 25%', description: '经典早期 FC/NES 脉冲音色，无失谐、无音色低通', layers: [{ waveform: 'square', ratio: 1, gain: 1, pulseWidth: .25 }], attack: .004, decay: .08, sustain: .86, release: .09, level: .115 },
  { id: 'fc-pulse-50', category: 'classic', name: 'FC 脉冲 50%', description: '饱满的早期 FC/NES 方波，无失谐、无音色低通', layers: [{ waveform: 'square', ratio: 1, gain: 1, pulseWidth: .5 }], attack: .004, decay: .08, sustain: .86, release: .09, level: .12 },
  { id: 'fc-triangle', category: 'classic', name: 'FC 32阶三角波', description: '按 FC/NES 的 32 阶序列重建，保留阶梯波泛音', layers: [{ waveform: 'triangle', ratio: 1, gain: 1, chipWave: 'fc-triangle' }], attack: .004, decay: .06, sustain: .94, release: .08, level: .18 },
  { id: 'classic-triangle', category: 'classic', name: '经典三角波', description: '柔和而清晰的经典合成器', layers: [{ waveform: 'triangle', ratio: 1, gain: 1 }], attack: .01, decay: .12, sustain: .74, release: .26, level: .2, filterRatio: 40, filterSustainRatio: 28, filterMin: 900, filterMax: 17000, filterQ: .1 },
  { id: 'classic-square', category: 'classic', name: '经典方波', description: '空心而有力、保留高频泛音的方波音色', layers: [{ waveform: 'square', ratio: 1, gain: 1 }], attack: .008, decay: .13, sustain: .66, release: .22, level: .12, filterRatio: 64, filterSustainRatio: 48, filterMin: 1200, filterMax: 17500, filterQ: .1 },
  { id: 'classic-saw', category: 'classic', name: '经典锯齿主奏', description: '明亮、保留高频泛音的模拟合成器主奏', layers: [{ waveform: 'sawtooth', ratio: 1, gain: 1 }], attack: .008, decay: .18, sustain: .6, release: .24, level: .11, filterRatio: 48, filterSustainRatio: 32, filterMin: 1100, filterMax: 17000, filterQ: .15 },
  { id: 'pure-organ', category: 'classic', name: '纯律风琴', description: '整数泛音叠加，不引入十二平均律失谐', layers: [
    { waveform: 'sine', ratio: 1, gain: 1 }, { waveform: 'sine', ratio: 2, gain: .62 }, { waveform: 'sine', ratio: 3, gain: .38 },
    { waveform: 'sine', ratio: 4, gain: .25 }, { waveform: 'sine', ratio: 5, gain: .16 }, { waveform: 'sine', ratio: 6, gain: .1 }
  ], attack: .018, decay: .07, sustain: .92, release: .3, level: .22, filterRatio: 24, filterSustainRatio: 18, filterMin: 800, filterMax: 16000, filterQ: .1 },
  { id: 'odd-reed', category: 'classic', name: '奇次泛音簧管', description: '以奇次整数泛音构成的簧管音色', layers: [
    { waveform: 'sine', ratio: 1, gain: 1 }, { waveform: 'sine', ratio: 3, gain: .42 }, { waveform: 'sine', ratio: 5, gain: .22 },
    { waveform: 'sine', ratio: 7, gain: .13 }, { waveform: 'sine', ratio: 9, gain: .07 }
  ], attack: .03, decay: .12, sustain: .8, release: .34, level: .2, filterRatio: 24, filterSustainRatio: 16, filterMin: 900, filterMax: 15500, filterQ: .25 },
  { id: 'sub-bass', category: 'classic', name: '纯律低音', description: '基频、低八度与整数泛音构成的稳定低音', layers: [
    { waveform: 'sine', ratio: .5, gain: .52 }, { waveform: 'sine', ratio: 1, gain: 1 }, { waveform: 'triangle', ratio: 2, gain: .18 }
  ], attack: .016, decay: .16, sustain: .7, release: .3, level: .22, filterRatio: 18, filterSustainRatio: 10, filterMin: 240, filterMax: 7000, filterQ: .15 },
  { id: 'warm-pad', category: 'classic', name: '纯律暖垫', description: '慢起音的整数泛音垫底音色，无拍频失谐', layers: [
    { waveform: 'triangle', ratio: 1, gain: 1 }, { waveform: 'sine', ratio: 2, gain: .32 }, { waveform: 'sine', ratio: 3, gain: .16 }
  ], attack: .38, decay: .55, sustain: .68, release: 1.2, level: .18, filterRatio: 24, filterSustainRatio: 14, filterMin: 700, filterMax: 14500, filterQ: .2 },
  { id: 'crystal-bell', category: 'classic', name: '水晶钟', description: '整数泛音钟声，适合展示长衰减纯律和弦', layers: [
    { waveform: 'sine', ratio: 1, gain: 1 }, { waveform: 'sine', ratio: 2, gain: .66 }, { waveform: 'sine', ratio: 3, gain: .27 },
    { waveform: 'sine', ratio: 4, gain: .2 }, { waveform: 'sine', ratio: 6, gain: .12 }
  ], attack: .005, decay: 1.3, sustain: .05, release: 1.65, level: .2, filterRatio: 32, filterSustainRatio: 24, filterMin: 1000, filterMax: 17000, filterQ: .15 }
] as const

export const DEFAULT_SYNTH_ID = 'classic-triangle'

export function synthPreset(id?: string): SynthPreset {
  return SYNTH_INSTRUMENTS.find(item => item.id === id) ?? SYNTH_INSTRUMENTS.find(item => item.id === DEFAULT_SYNTH_ID)!
}

export interface ScheduledSynthVoice {
  sources: AudioScheduledSourceNode[]
  nodes: AudioNode[]
}

const periodicWaveCache = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>()
const waveCoefficients = new WeakMap<PeriodicWave, { real: Float32Array<ArrayBuffer>; imag: Float32Array<ArrayBuffer>; disableNormalization: boolean }>()
const transientNoiseCache = new WeakMap<BaseAudioContext, AudioBuffer>()

function makePeriodicWave(context: BaseAudioContext, real: Float32Array<ArrayBuffer>, imag: Float32Array<ArrayBuffer>, disableNormalization = false): PeriodicWave {
  const wave = context.createPeriodicWave(real, imag, { disableNormalization })
  waveCoefficients.set(wave, { real, imag, disableNormalization })
  return wave
}

function resumePeriodicWave(context: BaseAudioContext, frequency: number, elapsed: number, wave?: PeriodicWave | null, extraPhaseRad = 0): PeriodicWave {
  const coefficients = wave && waveCoefficients.get(wave)
  const real = coefficients?.real ?? new Float32Array([0, 0]), imag = coefficients?.imag ?? new Float32Array([0, 1])
  const shiftedReal = new Float32Array(real.length), shiftedImag = new Float32Array(imag.length)
  // OscillatorNode integrates the AudioParam's Float32 phase step per sample.
  const phaseStep = Math.fround(Math.fround(frequency) * Math.fround(1 / context.sampleRate))
  const phase = 2 * Math.PI * ((phaseStep * context.sampleRate * elapsed) % 1) + extraPhaseRad
  for (let harmonic = 1; harmonic < real.length; harmonic++) {
    const cos = Math.cos(phase * harmonic), sin = Math.sin(phase * harmonic)
    shiftedReal[harmonic] = real[harmonic] * cos + imag[harmonic] * sin
    shiftedImag[harmonic] = imag[harmonic] * cos - real[harmonic] * sin
  }
  return context.createPeriodicWave(shiftedReal, shiftedImag, { disableNormalization: coefficients?.disableNormalization ?? true })
}

/** 闭式解析积分 FM 载波在 [0, elapsed] 期间由调制器引入的附加相位（弧度），确保离线分块接缝相位连续。 */
export function fmAccumulatedPhaseRad(frequency: number, fm: SynthFmSpec, duration: number, elapsed: number): number {
  if (elapsed <= 0) return 0
  const modFreq = frequency * fm.ratio
  const w = 2 * Math.PI * modFreq
  if (w <= 0) return 0
  const tA = Math.min(fm.attack, Math.max(.01, duration))
  const tD = Math.max(.01, fm.decay)
  const dev0 = .001
  const peakDev = Math.max(.001, frequency * fm.indexPeak)
  const sustainDev = Math.max(.001, frequency * fm.indexSustain)
  let integralHzSec = 0

  // 1) 线性起音段 [0, min(elapsed, tA)]
  const e1 = Math.min(elapsed, tA)
  if (e1 > 0 && tA > 0) {
    const slope = (peakDev - dev0) / tA
    const intLinear = (t: number) => (-(dev0 + slope * t) * Math.cos(w * t)) / w + (slope * Math.sin(w * t)) / (w * w)
    integralHzSec += intLinear(e1) - intLinear(0)
  }
  // 2) 指数衰减段 [tA, min(elapsed, tA + tD)]
  if (elapsed > tA) {
    const e2 = Math.min(elapsed, tA + tD)
    const k = Math.log(peakDev / sustainDev) / tD
    const denom = k * k + w * w
    const intExp = (t: number) => {
      const u = t - tA
      const amp = peakDev * Math.exp(-k * u)
      return amp * (-k * Math.sin(w * t) - w * Math.cos(w * t)) / denom
    }
    integralHzSec += intExp(e2) - intExp(tA)
  }
  // 3) 维持段 [tA + tD, elapsed]
  if (elapsed > tA + tD) {
    const t1 = tA + tD
    integralHzSec += sustainDev * (Math.cos(w * t1) - Math.cos(w * elapsed)) / w
  }
  return 2 * Math.PI * integralHzSec
}

function waveCache(context: BaseAudioContext): Map<string, PeriodicWave> {
  let cache = periodicWaveCache.get(context)
  if (!cache) { cache = new Map(); periodicWaveCache.set(context, cache) }
  return cache
}

/** 确定性粉红/柔和白噪缓存，用于吹管气声、擦弦和拨弦起音瞬态。 */
function transientNoiseBuffer(context: BaseAudioContext): AudioBuffer {
  const cached = transientNoiseCache.get(context)
  if (cached) return cached
  const length = Math.ceil(context.sampleRate * .25)
  const buffer = context.createBuffer(1, length, context.sampleRate)
  const data = buffer.getChannelData(0)
  let seed = 0x51a7c3d1, b0 = 0, b1 = 0, b2 = 0
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const white = seed / 2147483648
    b0 = .997 * b0 + white * .029
    b1 = .985 * b1 + white * .032
    b2 = .950 * b2 + white * .048
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * .24) * 1.4))
  }
  transientNoiseCache.set(context, buffer)
  return buffer
}

function additivePeriodicWave(context: BaseAudioContext, preset: SynthPreset, frequency: number): PeriodicWave | null {
  if (preset.fm || preset.breath || preset.layers.some(layer => layer.decay !== undefined)) return null
  if (preset.layers.length < 2 || !preset.layers.every(layer => layer.waveform === 'sine' && Number.isInteger(layer.ratio) && layer.ratio > 0)) return null
  const layers = preset.layers.filter(layer => frequency * layer.ratio < context.sampleRate * .45)
  if (!layers.length) return null
  const cache = waveCache(context), key = `${preset.id}:${layers.map(layer => layer.ratio).join(',')}`
  const cached = cache.get(key); if (cached) return cached
  const maximum = Math.max(...layers.map(layer => layer.ratio)), real = new Float32Array(maximum + 1), imag = new Float32Array(maximum + 1)
  const total = Math.max(.001, layers.reduce((sum, layer) => sum + Math.abs(layer.gain), 0))
  for (const layer of layers) imag[layer.ratio] += layer.gain / total
  const wave = makePeriodicWave(context, real, imag, true)
  cache.set(key, wave)
  return wave
}

function bandLimitedBasicWave(context: BaseAudioContext, type: OscillatorType, frequency: number, pulseWidth?: number): PeriodicWave | null {
  if (type !== 'square' && type !== 'sawtooth' && type !== 'triangle') return null
  const nyquistHarmonic = Math.floor(context.sampleRate * .45 / Math.max(1, frequency))
  const maximum = Math.max(1, Math.min(512, nyquistHarmonic))
  const duty = pulseWidth == null ? null : Math.max(.01, Math.min(.99, pulseWidth))
  const cache = waveCache(context), key = duty == null ? `${type}:${maximum}` : `pulse:${duty}:${maximum}`
  const cached = cache.get(key); if (cached) return cached
  const real = new Float32Array(maximum + 1), imag = new Float32Array(maximum + 1)
  for (let harmonic = 1; harmonic <= maximum; harmonic++) {
    if (duty != null) {
      // 以脉冲中心为相位原点；去掉直流但保留准确占空比对应的全部安全谐波。
      real[harmonic] = Math.sin(Math.PI * harmonic * duty) / harmonic
    } else if (type === 'square') {
      if (harmonic % 2) imag[harmonic] = 1 / harmonic
    } else if (type === 'sawtooth') imag[harmonic] = (harmonic % 2 ? 1 : -1) / harmonic
    else if (harmonic % 2) imag[harmonic] = (harmonic % 4 === 1 ? 1 : -1) / (harmonic * harmonic)
  }
  const wave = makePeriodicWave(context, real, imag)
  cache.set(key, wave)
  return wave
}

/** FC/NES APU 的 32 阶、逐级保持三角序列，并按当前音高安全带限。 */
function fcTrianglePeriodicWave(context: BaseAudioContext, frequency: number): PeriodicWave {
  const maximum = Math.max(1, Math.min(512, Math.floor(context.sampleRate * .45 / Math.max(1, frequency))))
  const cache = waveCache(context), key = `fc-triangle:${maximum}`
  const cached = cache.get(key); if (cached) return cached
  const steps = [...Array.from({ length: 16 }, (_, index) => 15 - index), ...Array.from({ length: 16 }, (_, index) => index)]
  const real = new Float32Array(maximum + 1), imag = new Float32Array(maximum + 1)
  for (let harmonic = 1; harmonic <= maximum; harmonic++) {
    for (let index = 0; index < steps.length; index++) {
      const sample = (steps[index] - 7.5) / 7.5
      const phaseStart = 2 * Math.PI * harmonic * index / steps.length
      const phaseEnd = 2 * Math.PI * harmonic * (index + 1) / steps.length
      real[harmonic] += sample * (Math.sin(phaseEnd) - Math.sin(phaseStart)) / (Math.PI * harmonic)
      imag[harmonic] += sample * (Math.cos(phaseStart) - Math.cos(phaseEnd)) / (Math.PI * harmonic)
    }
  }
  const wave = makePeriodicWave(context, real, imag)
  cache.set(key, wave)
  return wave
}

function perceivedLevelCompensation(frequency: number): number {
  // 只做温和补偿，避免低音听感突然变小，同时给极高音留出峰值余量。
  const octavesBelowA4 = Math.log2(440 / Math.max(20, frequency))
  return 2 ** (Math.max(-2, Math.min(3, octavesBelowA4)) * .075)
}

function clampFreq(context: BaseAudioContext, value: number, floor = 24): number {
  return Math.max(floor, Math.min(context.sampleRate * .44, value))
}

/** 按精确 Hz 调度一个音色；不经过 MIDI 音高量化。 */
export function scheduleSynthVoice(
  context: BaseAudioContext,
  destination: AudioNode,
  frequency: number,
  velocity: number,
  at: number,
  duration: number,
  presetId?: string,
  elapsed = 0
): ScheduledSynthVoice {
  const preset = synthPreset(presetId)
  const sources: AudioScheduledSourceNode[] = []
  const nodes: AudioNode[] = []

  const envelope = context.createGain()
  const peak = Math.max(.0001, Math.min(1.25, velocity) * preset.level * perceivedLevelCompensation(frequency))
  const originalRelease = Math.max(.01, duration)
  const releaseAt = at + originalRelease
  const attackDuration = Math.min(preset.attack, Math.max(.001, duration))
  const attackEnd = at + attackDuration
  const decayDuration = Math.min(preset.decay, Math.max(0, releaseAt - attackEnd))
  const decayEnd = attackEnd + decayDuration
  const sustainPeak = peak * preset.sustain
  const releaseValue = duration <= preset.attack
    ? peak * Math.max(.05, duration / Math.max(.001, preset.attack))
    : duration < preset.attack + preset.decay
      ? peak + (sustainPeak - peak) * ((duration - preset.attack) / Math.max(.001, preset.decay))
      : sustainPeak
  const end = at + originalRelease + preset.release - elapsed
  const stopAt = Math.max(at, end + .06)

  if (elapsed === 0) {
    envelope.gain.setValueAtTime(.0001, at)
    envelope.gain.linearRampToValueAtTime(peak, attackEnd)
    if (decayDuration > 0) envelope.gain.exponentialRampToValueAtTime(Math.max(.0001, sustainPeak), decayEnd)
  } else {
    const releaseProgress = Math.min(1, Math.max(0, (elapsed - originalRelease) / preset.release))
    const level = Math.max(.0001, releaseValue)
    envelope.gain.setValueAtTime(level * (.0001 / level) ** releaseProgress, at)
  }
  if (elapsed <= originalRelease) envelope.gain.setValueAtTime(Math.max(.0001, releaseValue), releaseAt - elapsed)
  if (end > at) envelope.gain.exponentialRampToValueAtTime(.0001, end)
  nodes.push(envelope)

  // 输出级：可选高频空气感搁架与零失谐立体声扩散
  let postEnvelope: AudioNode = envelope
  if (preset.airShelfDb) {
    const air = context.createBiquadFilter()
    air.type = 'highshelf'
    air.frequency.value = 5200
    air.gain.value = preset.airShelfDb
    postEnvelope.connect(air)
    postEnvelope = air
    nodes.push(air)
  }
  if (preset.stereoFilterSpread || preset.stereoHaasMs) {
    const spread = preset.stereoFilterSpread ?? 0
    const leftFilter = context.createBiquadFilter()
    const rightFilter = context.createBiquadFilter()
    leftFilter.type = 'lowpass'; rightFilter.type = 'lowpass'
    const baseTilt = clampFreq(context, frequency * (preset.filterSustainRatio ?? 10) * 1.4, 1800)
    leftFilter.frequency.value = clampFreq(context, baseTilt * (1 - spread), 900)
    rightFilter.frequency.value = clampFreq(context, baseTilt * (1 + spread), 900)
    leftFilter.Q.value = .35; rightFilter.Q.value = .35
    const merger = context.createChannelMerger(2)
    postEnvelope.connect(leftFilter)
    leftFilter.connect(merger, 0, 0)
    if (preset.stereoHaasMs && preset.stereoHaasMs > 0) {
      const haas = context.createDelay(.05)
      haas.delayTime.value = preset.stereoHaasMs / 1000
      postEnvelope.connect(rightFilter)
      rightFilter.connect(haas)
      haas.connect(merger, 0, 1)
      nodes.push(haas)
    } else {
      postEnvelope.connect(rightFilter)
      rightFilter.connect(merger, 0, 1)
    }
    merger.connect(destination)
    nodes.push(leftFilter, rightFilter, merger)
  } else {
    postEnvelope.connect(destination)
  }

  // 主低通滤波器级
  let toneInput: AudioNode = envelope
  const filters: BiquadFilterNode[] = []
  if (preset.filterRatio) {
    const filterCeiling = Math.min(preset.filterMax ?? 12000, context.sampleRate * .44)
    const filterFloor = Math.min(preset.filterMin ?? 80, filterCeiling)
    const cutoffFor = (ratio: number) => Math.max(filterFloor, Math.min(filterCeiling, frequency * ratio))
    const baseCutoff = cutoffFor(preset.filterSustainRatio ?? preset.filterRatio)
    const peakCutoff = cutoffFor(preset.filterRatio)
    const filterAttack = Math.max(0, preset.filterAttack ?? 0)
    const filterDecay = Math.max(0, preset.filterDecay ?? 0)
    for (let index = 0; index < (preset.filterStages ?? 1); index++) {
      const filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.Q.value = (preset.filterQ ?? 0) / (preset.filterStages ?? 1)
      if (elapsed === 0) {
        const filterAttackEnd = at + Math.min(filterAttack, Math.max(.001, duration))
        const filterDecayEnd = Math.min(releaseAt, filterAttackEnd + filterDecay)
        filter.frequency.setValueAtTime(baseCutoff, at)
        if (filterAttackEnd > at && peakCutoff !== baseCutoff) filter.frequency.linearRampToValueAtTime(peakCutoff, filterAttackEnd)
        else filter.frequency.setValueAtTime(peakCutoff, at)
        if (filterDecayEnd > filterAttackEnd && peakCutoff !== baseCutoff) {
          filter.frequency.exponentialRampToValueAtTime(Math.max(20, baseCutoff), filterDecayEnd)
        }
      } else {
        filter.frequency.setValueAtTime(Math.max(20, baseCutoff), at)
      }
      filters.push(filter)
    }
    filters.forEach((filter, index) => filter.connect(filters[index + 1] ?? toneInput))
    nodes.push(...filters)
    toneInput = filters[0]
  }

  // 可选并联共振峰滤波组（吹管/弓弦/丝绸 Pad/合唱 Pad）
  let voiceInput: AudioNode = toneInput
  const lfoTargets: AudioParam[] = []
  if (preset.formants?.length) {
    const bus = context.createGain()
    const totalFormantGain = preset.formants.reduce((sum, band) => sum + band.gain, 0) + (preset.formantDry ?? 0)
    const norm = 1 / Math.max(.5, totalFormantGain)
    if (preset.formantDry && preset.formantDry > 0) {
      const dry = context.createGain()
      dry.gain.value = preset.formantDry * norm
      bus.connect(dry); dry.connect(toneInput)
      nodes.push(dry)
    }
    for (const band of preset.formants) {
      const bp = context.createBiquadFilter()
      bp.type = 'bandpass'
      bp.Q.value = band.Q
      const startFreq = clampFreq(context, band.freq, 80)
      const endFreq = clampFreq(context, band.freqTo ?? band.freq, 80)
      if (band.freqTo && band.morphSeconds && band.morphSeconds > 0) {
        const progress = Math.min(1, elapsed / band.morphSeconds)
        const currentFreq = startFreq + (endFreq - startFreq) * progress
        bp.frequency.setValueAtTime(currentFreq, at)
        const remaining = band.morphSeconds - elapsed
        if (remaining > .01) bp.frequency.linearRampToValueAtTime(endFreq, at + remaining)
      } else {
        bp.frequency.setValueAtTime(startFreq, at)
      }
      const bandGain = context.createGain()
      bandGain.gain.value = band.gain * norm * 1.45
      bus.connect(bp); bp.connect(bandGain); bandGain.connect(toneInput)
      nodes.push(bp, bandGain)
      lfoTargets.push(bp.frequency)
    }
    nodes.push(bus)
    voiceInput = bus
  } else if (preset.formantLfo && filters[0]) {
    lfoTargets.push(filters[0].frequency)
  }

  // 慢速共振峰/低通呼吸 LFO（只动音色不动音高）
  if (preset.formantLfo && lfoTargets.length) {
    const lfo = context.createOscillator()
    const lfoGain = context.createGain()
    lfo.type = 'sine'
    lfo.frequency.value = preset.formantLfo.rateHz
    if (elapsed > 0) lfo.setPeriodicWave(resumePeriodicWave(context, preset.formantLfo.rateHz, elapsed))
    lfoGain.gain.value = preset.formantLfo.depthHz
    lfo.connect(lfoGain)
    for (const target of lfoTargets) lfoGain.connect(target)
    lfo.start(at); lfo.stop(stopAt)
    sources.push(lfo); nodes.push(lfoGain)
  }

  // 可选起音气声/擦弦/拨弦瞬态噪声（仅起音时触发）
  if (preset.transient && elapsed === 0 && velocity > .02) {
    const noise = context.createBufferSource()
    noise.buffer = transientNoiseBuffer(context)
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = clampFreq(context, preset.transient.freq ?? frequency * (preset.transient.freqRatio ?? 4), 220)
    filter.Q.value = preset.transient.Q
    const nGain = context.createGain()
    const nPeak = Math.max(.0001, preset.transient.gain * Math.min(1.2, velocity))
    nGain.gain.setValueAtTime(.0001, at)
    nGain.gain.linearRampToValueAtTime(nPeak, at + Math.min(.008, preset.transient.duration * .3))
    nGain.gain.exponentialRampToValueAtTime(.0001, at + preset.transient.duration)
    noise.connect(filter); filter.connect(nGain); nGain.connect(voiceInput)
    noise.start(at, 0, preset.transient.duration + .02)
    sources.push(noise); nodes.push(filter, nGain)
  }

  // 快速路径：纯静态整数正弦叠加（旧风琴/簧管/水晶钟）
  const periodicWave = additivePeriodicWave(context, preset, frequency)
  if (periodicWave) {
    const oscillator = context.createOscillator()
    oscillator.setPeriodicWave(elapsed ? resumePeriodicWave(context, frequency, elapsed, periodicWave) : periodicWave)
    oscillator.frequency.value = frequency
    oscillator.connect(voiceInput)
    oscillator.start(at); oscillator.stop(stopAt)
    sources.push(oscillator)
    return { sources, nodes }
  }

  // 可选延迟柔和音量呼吸（仅调制增益，绝不触碰音高/detune，严格保持 0 音分偏移）
  let layerBus: AudioNode = voiceInput
  if (preset.breath && originalRelease + preset.release > preset.breath.delay) {
    const breathAmp = context.createGain()
    breathAmp.gain.value = 1
    const breathOsc = context.createOscillator()
    const breathDepth = context.createGain()
    breathOsc.type = 'sine'
    breathOsc.frequency.value = preset.breath.rateHz
    if (elapsed > 0) breathOsc.setPeriodicWave(resumePeriodicWave(context, preset.breath.rateHz, elapsed))
    const bStart = at + Math.max(0, preset.breath.delay - elapsed)
    const bFull = at + Math.max(0, preset.breath.delay + preset.breath.ramp - elapsed)
    if (elapsed >= preset.breath.delay + preset.breath.ramp) {
      breathDepth.gain.setValueAtTime(preset.breath.depthGain, at)
    } else if (elapsed > preset.breath.delay) {
      const ratio = (elapsed - preset.breath.delay) / Math.max(.01, preset.breath.ramp)
      breathDepth.gain.setValueAtTime(preset.breath.depthGain * ratio, at)
      breathDepth.gain.linearRampToValueAtTime(preset.breath.depthGain, bFull)
    } else {
      breathDepth.gain.setValueAtTime(0, at)
      breathDepth.gain.setValueAtTime(0, bStart)
      breathDepth.gain.linearRampToValueAtTime(preset.breath.depthGain, bFull)
    }
    breathOsc.connect(breathDepth); breathDepth.connect(breathAmp.gain)
    breathAmp.connect(voiceInput)
    breathOsc.start(at); breathOsc.stop(stopAt)
    sources.push(breathOsc); nodes.push(breathAmp, breathDepth)
    layerBus = breathAmp
  }

  // 可选精确整数比 FM 调制器（作用于基频载波层）
  let fmOutput: GainNode | null = null
  if (preset.fm && frequency * preset.fm.ratio < context.sampleRate * .46) {
    const mod = context.createOscillator()
    const modFreq = frequency * preset.fm.ratio
    mod.type = preset.fm.waveform ?? 'sine'
    mod.frequency.value = modFreq
    if (elapsed > 0) mod.setPeriodicWave(resumePeriodicWave(context, modFreq, elapsed))
    const modGain = context.createGain()
    const peakDev = frequency * preset.fm.indexPeak
    const sustainDev = Math.max(.001, frequency * preset.fm.indexSustain)
    const fmAttack = Math.min(preset.fm.attack, originalRelease)
    if (elapsed === 0) {
      const fmAttackEnd = at + fmAttack
      const fmDecayEnd = fmAttackEnd + preset.fm.decay
      modGain.gain.setValueAtTime(.001, at)
      modGain.gain.linearRampToValueAtTime(Math.max(.001, peakDev), fmAttackEnd)
      modGain.gain.exponentialRampToValueAtTime(sustainDev, fmDecayEnd)
    } else if (elapsed < fmAttack && fmAttack > 0) {
      const currentDev = .001 + (Math.max(.001, peakDev) - .001) * (elapsed / fmAttack)
      const attackRem = fmAttack - elapsed
      modGain.gain.setValueAtTime(currentDev, at)
      modGain.gain.linearRampToValueAtTime(Math.max(.001, peakDev), at + attackRem)
      modGain.gain.exponentialRampToValueAtTime(sustainDev, at + attackRem + preset.fm.decay)
    } else {
      const fmElapsed = Math.max(0, elapsed - fmAttack)
      const progress = Math.min(1, fmElapsed / Math.max(.01, preset.fm.decay))
      const currentDev = Math.max(.001, peakDev) * (sustainDev / Math.max(.001, peakDev)) ** progress
      modGain.gain.setValueAtTime(currentDev, at)
      if (progress < 1) modGain.gain.exponentialRampToValueAtTime(sustainDev, at + (preset.fm.decay - fmElapsed))
    }
    mod.connect(modGain)
    mod.start(at); mod.stop(stopAt)
    sources.push(mod); nodes.push(modGain)
    fmOutput = modGain
  }

  const layerTotal = Math.max(.001, preset.layers.reduce((sum, layer) => sum + Math.abs(layer.gain), 0))
  for (let layerIndex = 0; layerIndex < preset.layers.length; layerIndex++) {
    const layer = preset.layers[layerIndex]
    const layerFrequency = frequency * layer.ratio
    if (layerFrequency >= context.sampleRate * .47) continue
    const oscillator = context.createOscillator()
    const layerGain = context.createGain()
    const basicWave = layer.chipWave === 'fc-triangle'
      ? fcTrianglePeriodicWave(context, layerFrequency)
      : bandLimitedBasicWave(context, layer.waveform, layerFrequency, layer.pulseWidth)
    const extraPhase = elapsed > 0 && fmOutput && layerIndex === 0 && preset.fm
      ? fmAccumulatedPhaseRad(frequency, preset.fm, originalRelease, elapsed)
      : 0
    if (elapsed) oscillator.setPeriodicWave(resumePeriodicWave(context, layerFrequency, elapsed, basicWave, extraPhase))
    else if (basicWave) oscillator.setPeriodicWave(basicWave)
    else oscillator.type = layer.waveform
    oscillator.frequency.value = layerFrequency

    const baseGain = layer.gain / layerTotal
    if (layer.decay && layer.decay > 0) {
      const sustainRatio = Math.max(.001, layer.sustain ?? 1)
      const sustainGain = Math.max(.0001, baseGain * sustainRatio)
      if (elapsed === 0) {
        layerGain.gain.setValueAtTime(Math.max(.0001, baseGain), at)
        layerGain.gain.exponentialRampToValueAtTime(sustainGain, at + layer.decay)
      } else {
        const progress = Math.min(1, elapsed / layer.decay)
        const currentGain = Math.max(.0001, baseGain) * (sustainGain / Math.max(.0001, baseGain)) ** progress
        layerGain.gain.setValueAtTime(currentGain, at)
        if (progress < 1) layerGain.gain.exponentialRampToValueAtTime(sustainGain, at + (layer.decay - elapsed))
      }
    } else {
      layerGain.gain.value = baseGain
    }

    if (fmOutput && layerIndex === 0) fmOutput.connect(oscillator.frequency)
    oscillator.connect(layerGain)
    layerGain.connect(layerBus)
    oscillator.start(at); oscillator.stop(stopAt)
    sources.push(oscillator); nodes.push(layerGain)
  }
  return { sources, nodes }
}
