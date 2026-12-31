/**
 * 内置合成器预置与 Xenharmonic 声学合成引擎。
 *
 * 设计铁律：
 * - 所有音色严格保留音符传入的纯律/微分音频率，绝不对振荡器偷偷加随机失谐；
 * - 表现力来自精确整数比 FM 包络、分层独立衰减、动态共振峰滤波、短促气声/擦弦瞬态、
 *   延迟柔和颤音与零失谐立体声扩散；
 * - 实时播放与离线分块导出（elapsed > 0）共用本文件，确定性种子保证两边完全一致。
 */
export type SynthCategory = 'xen-solo' | 'xen-pluck' | 'xen-wind' | 'xen-pad' | 'classic' | 'utility'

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
  /** 可选延迟（秒），让起音稳固后再渐入长音共振峰颤动。 */
  delay?: number
  ramp?: number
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

export interface SynthReedModel {
  /** 管腔/簧片特性：'aulos'（古希腊窄管双簧，奇次木质深厚+双簧泛音丰满）或 'oboe'（经典圆锥双簧）。 */
  bore: 'aulos' | 'oboe'
  /** 木质基频核心（低阶谐波）比例，保证低频厚实圆润。 */
  coreGain: number
  /** 低音区（<360 Hz）木管基频温和浑厚加成（偏 Duduk 暖厚底盘）。 */
  lowCoreBoost?: number
  /** 双簧泛音主体比例（随力度与长音气息动态起伏，绝非失真波形）。 */
  reedGain: number
  /** 起音时双簧泛音相对于木管核心的柔和起振时间（秒）：先闻木管起声，随气息顶开簧片。 */
  reedBloomSeconds: number
  /** 木质管体近场声学共鸣 IR 湿声比例（0–0.4，消除干涩电子味，不拖尾）。 */
  woodBodyWet: number
  /** 管内细微吹气空气感噪声增益（0–0.04）。 */
  airNoiseGain: number
  /** 吹气噪声中心频率（Hz，贴合管体主共振峰，温润不发嘶）。 */
  airNoiseFreq: number
  /** 固定声学共振峰配置（仅用于在傅里叶域直接塑形双簧频谱包络，不做酸味扫频）。 */
  spectralFormants: ReadonlyArray<{ centerHz: number; widthHz: number; weight: number; lowRegWeight?: number }>
  /** 自然苇片/音孔凹谷（赋予真实双簧人声般木质分界，避免平直合成器蜂鸣）。 */
  spectralNotch?: { centerHz: number; widthHz: number; depth: number }
  /** Benade 音孔/簧片质量高频自然滚降截止（Hz）。 */
  rolloffHz: number
  /** 奇偶泛音权重比（窄圆柱管 Aulos 奇次占主导、偶次克制，圆锥管 Oboe 更均衡）。 */
  oddWeight: number
  evenWeight: number
  /** 长音气息颤动（严格 0 音分锁音：主要呼吸双簧泛音层强弱 + 轻微音量呼吸，绝不扫高 Q 滤波）。 */
  breathVibrato: { rateHz: number; reedDepth: number; coreDepth: number; delay: number; ramp: number }
}

export interface SynthAulosWaveguideSpec {
  /** Polychronopoulos et al. (2021) 双簧颈部-圆柱背腔文丘里压恢复系数 alpha = cp * (S0/Sc)^2。 */
  venturiAlpha: number
  /** 无量纲双簧射流导纳 zeta。 */
  jetAdmittance: number
  /** 簧颈 (Sn) 与圆柱主腔 bombyx (Sr) 截面跃变 Kelly-Lochbaum 散射反射系数。 */
  neckJunctionK: number
  /** 木质管体近场声学共鸣 IR 湿声比例（0–0.4）。 */
  woodBodyWet: number
  /** 长音腹式气震（严格 0 音分锁音：调制音量与固定 2.38 kHz 宽频苇片增益，绝不扫频或跑音）。 */
  breathVibrato: { rateHz: number; ampDepth: number; presenceDb: number; delay: number; ramp: number }
}

export interface SynthHarpsichordSpec {
  /** 羽管拨片在弦上的拨弦位置比 beta（约 0.12–0.16，越靠近琴码泛音越清脆带金属感）。 */
  pluckPos: number
  /** 4 尺副弦（高八度银亮泛音层）混入比例（低中音区增加法式/佛兰德斯羽管键琴华丽光泽）。 */
  choir4Mix: number
  /** 云杉共鸣板立体声脉冲响应湿声比例（0–0.5）。 */
  soundboardWet: number
}

export type PluckInstrumentKind = 'marxophone' | 'lyre' | 'tar' | 'sitar'

export interface SynthPluckModelSpec {
  kind: PluckInstrumentKind
  /** 拨弦/击弦位置比 beta（影响梳状谐波包络：越小越清脆带金属鼻音，约 0.21 越通透明亮）。 */
  pluckPos: number
  /** 琴体声学共鸣脉冲响应湿声比例（0–0.5）。 */
  bodyWet: number
  /** Marxophone 触发标志性弹簧金属槌连续弹跳颤音的力度阈值（如 0.72）。 */
  reboundVelocityThreshold?: number
  /** Sitar 持续长音时渐入的 Jawari/Tanpura 泛音持续 Drone 电平（0–0.5）。 */
  droneLevel?: number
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
  /** 声学频谱塑形 + 木管腔体卷积双簧引擎（供圆锥双簧 Oboe 等使用）。 */
  reedModel?: SynthReedModel
  /** Polychronopoulos et al. (2021, IEEE Access 10.1109/ACCESS.2021.3095720) 耦合双簧激励器 + 1D 音孔数字波导引擎。 */
  aulosWaveguide?: SynthAulosWaveguideSpec
  /** Välimäki et al. (2004) 双偏振（垂直+水平）耦合数字波导弦 + 云杉共鸣板卷积羽管键琴引擎。 */
  harpsichordModel?: SynthHarpsichordSpec
  /** 物理建模世界拨弦引擎（Marxophone 弹簧连击齐特琴 / 古希腊里拉琴 / 波斯塔尔琴 / 印度西塔尔琴 Jawari + Drone）。 */
  pluckModel?: SynthPluckModelSpec
  /** 零失谐立体声扩散：左右声道微滤波偏移比例（如 0.08）。 */
  stereoFilterSpread?: number
  /** 零失谐立体声微延迟（毫秒，仅用于柔和 Pad 声场展开）。 */
  stereoHaasMs?: number
  /** 高频空气感搁架增益（dB）。 */
  airShelfDb?: number
  /** 静音参考/空采样器轨：不发声，仅作鬼影参考或占位。 */
  silent?: boolean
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

  // ── Xenharmonic Pluck（5 款 · 物理建模世界拨弦 · 严格 0 音分锁音） ──────────
  {
    id: 'xen-crystal-pluck',
    category: 'xen-pluck',
    name: '羽管拨弦 (Harpsichord Pluck)',
    description: '基于双偏振数字波导弦（垂直明脆快衰 + 水平温润余韵）与云杉共鸣板声学卷积的羽管键琴，羽管拨片脆响、8尺+4尺银亮泛音与干脆止音毡兼具，严格 0 音分锁音',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    harpsichordModel: {
      pluckPos: .135,
      choir4Mix: .22,
      soundboardWet: .36
    },
    attack: .001, decay: .01, sustain: 1, release: .068, level: .34
  },
  {
    id: 'xen-marxophone',
    category: 'xen-pluck',
    name: '马克思琴 (Marxophone)',
    description: '弹簧铅槌击弦齐特琴，钢丝色散模态与云杉琴箱共鸣；力度 <70% 单击，70%–99% 指数渐弱连弹，100% 持续连弹',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    pluckModel: {
      kind: 'marxophone',
      pluckPos: .108,
      bodyWet: .62,
      reboundVelocityThreshold: .70
    },
    attack: .00025, decay: .01, sustain: 1, release: 6.5, level: .38
  },
  {
    id: 'xen-lyre',
    category: 'xen-pluck',
    name: '古希腊里拉琴 (Gut Lyre)',
    description: '柔和克制的羊肠/尼龙弦古希腊里拉琴：指腹轻拨与黏弹性阻尼迅速柔化高频，配雪松木龟甲温润共鸣腔，纯净圆润、毫无金属刺耳感',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    pluckModel: {
      kind: 'lyre',
      pluckPos: .242,
      bodyWet: .48
    },
    attack: .0018, decay: .01, sustain: 1, release: .55, level: .36
  },
  {
    id: 'xen-tar',
    category: 'xen-pluck',
    name: '波斯塔尔琴 (Persian Tar)',
    description: '伊朗传统双瓢桑木琴身与紧绷羊皮共鸣膜（Poust）物理建模，黄铜拨片（Mezrab）脆击配羊皮中频弹性颗粒与紧凑收尾，精准还原波斯玛卡姆拨弦神韵',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    pluckModel: {
      kind: 'tar',
      pluckPos: .16,
      bodyWet: .40
    },
    attack: .001, decay: .01, sustain: 1, release: .17, level: .35
  },
  {
    id: 'xen-sitar',
    category: 'xen-pluck',
    name: '印度西塔尔琴 (Sitar · Jawari)',
    description: '基于抛物面弧形琴码（Jawari）单侧擦弦非线性波导、纯谐波共鸣弦群（Taraf）与葫芦共鸣腔（Tumba）物理建模：30+ 阶丰沛流动泛音，长按自动绽放持续呼吸的西塔尔/坦布拉 Drone',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    pluckModel: {
      kind: 'sitar',
      pluckPos: .145,
      bodyWet: .42,
      droneLevel: .36
    },
    attack: .001, decay: .01, sustain: 1, release: .48, level: .33
  },

  // ── Xenharmonic 管乐（5 款 · 0 音分严格锁音 + 延迟音量/气息长音颤动） ──
  {
    id: 'xen-aulos',
    category: 'xen-wind',
    name: '古希腊双簧管 (Aulos)',
    description: '基于 Polychronopoulos et al. (2021) 双簧文丘里颈腔激励器 + 1D 圆柱音孔数字波导物理建模：奇次主导的 Duduk 式浑厚低频、真实苇片闭合 buzz 与饱满上泛音，自相关整数周期无缝循环严格 0 音分锁音',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    aulosWaveguide: {
      venturiAlpha: .52,
      jetAdmittance: .86,
      neckJunctionK: -.14,
      woodBodyWet: .26,
      breathVibrato: { rateHz: 4.95, ampDepth: .085, presenceDb: 2.2, delay: .24, ramp: .34 }
    },
    attack: .012, decay: .18, sustain: .92, release: .28, level: .28
  },
  {
    id: 'xen-flute',
    category: 'xen-wind',
    name: '银笛 (Silver Flute)',
    description: '纯净基频配轻柔吹口气声起音与长音柔和气震，高音清亮通透',
    layers: [
      { waveform: 'sine', ratio: 1, gain: 1 },
      { waveform: 'sine', ratio: 2, gain: .34, decay: .35, sustain: .56 },
      { waveform: 'sine', ratio: 3, gain: .11, decay: .25, sustain: .35 },
      { waveform: 'triangle', ratio: 1, gain: .18 }
    ],
    formants: [
      { freq: 820, Q: 1.2, gain: .35 },
      { freq: 2450, Q: 1.8, gain: .28 }
    ],
    formantDry: .78,
    formantLfo: { rateHz: 4.8, depthHz: 65, delay: .3, ramp: .35 },
    breath: { rateHz: 4.8, depthGain: .065, delay: .3, ramp: .35 },
    transient: { duration: .028, freqRatio: 3.2, Q: 1.8, gain: .09 },
    attack: .022, decay: .18, sustain: .88, release: .24, level: .24,
    filterRatio: 16, filterSustainRatio: 11, filterMin: 1800, filterMax: 8500, filterQ: .2,
    filterDecay: .22, airShelfDb: 1.5
  },
  {
    id: 'xen-clarinet',
    category: 'xen-wind',
    name: '温润单簧管 (Warm Clarinet)',
    description: '闭管奇次泛音主导的木质单簧管，低音区醇厚空灵、和声融合度高',
    layers: [
      { waveform: 'sine', ratio: 1, gain: .95 },
      { waveform: 'square', ratio: 1, gain: .78, pulseWidth: .5 },
      { waveform: 'sine', ratio: 3, gain: .32, decay: .35, sustain: .72 },
      { waveform: 'sine', ratio: 5, gain: .12, decay: .25, sustain: .55 }
    ],
    formants: [
      { freq: 520, Q: 1.6, gain: .58 },
      { freq: 1480, Q: 2.1, gain: .5 }
    ],
    formantDry: .56,
    formantLfo: { rateHz: 4.6, depthHz: 70, delay: .32, ramp: .36 },
    breath: { rateHz: 4.6, depthGain: .055, delay: .32, ramp: .36 },
    transient: { duration: .016, freqRatio: 4.2, Q: 2, gain: .05 },
    attack: .016, decay: .2, sustain: .88, release: .25, level: .21,
    filterRatio: 18, filterSustainRatio: 12, filterMin: 1600, filterMax: 4800, filterQ: .3,
    filterDecay: .2, filterStages: 2
  },
  {
    id: 'xen-oboe',
    category: 'xen-wind',
    name: '抒情双簧管 (Lyrical Oboe)',
    description: 'Meyer 经典圆锥双簧声学共振峰与木管腔体共鸣，歌唱性清亮温润，适合细腻领奏与复调声部',
    layers: [{ waveform: 'sine', ratio: 1, gain: 1 }],
    reedModel: {
      bore: 'oboe',
      coreGain: .54,
      reedGain: .78,
      reedBloomSeconds: .034,
      woodBodyWet: .22,
      airNoiseGain: .012,
      airNoiseFreq: 2100,
      spectralFormants: [
        { centerHz: 460, widthHz: 200, weight: .35, lowRegWeight: .18 },
        { centerHz: 1380, widthHz: 320, weight: 1.48, lowRegWeight: .14 },
        { centerHz: 2920, widthHz: 480, weight: .86, lowRegWeight: .18 },
        { centerHz: 4400, widthHz: 700, weight: .2, lowRegWeight: .12 }
      ],
      spectralNotch: { centerHz: 2050, widthHz: 220, depth: .28 },
      rolloffHz: 4600,
      oddWeight: 1.04,
      evenWeight: .96,
      breathVibrato: { rateHz: 5.2, reedDepth: .17, coreDepth: .06, delay: .26, ramp: .32 }
    },
    transient: { duration: .024, freq: 1450, Q: 1.8, gain: .042 },
    attack: .02, decay: .2, sustain: .88, release: .26, level: .23
  },
  {
    id: 'xen-horn',
    category: 'xen-wind',
    name: '圆润圆号 (Warm Horn)',
    description: '丝绒般温暖起音的铜管音色，适合醇厚纯律和声与低中音托底',
    layers: [
      { waveform: 'sawtooth', ratio: 1, gain: .86 },
      { waveform: 'triangle', ratio: 1, gain: .65 },
      { waveform: 'sine', ratio: 1, gain: .52 },
      { waveform: 'sine', ratio: 2, gain: .28 }
    ],
    formants: [
      { freq: 340, Q: 1.3, gain: .62 },
      { freq: 860, Q: 1.6, gain: .46 }
    ],
    formantDry: .58,
    breath: { rateHz: 4.4, depthGain: .045, delay: .38, ramp: .4 },
    attack: .032, decay: .28, sustain: .86, release: .34, level: .22,
    filterRatio: 12, filterSustainRatio: 8.5, filterMin: 950, filterMax: 3800, filterQ: .45,
    filterAttack: .055, filterDecay: .32, filterStages: 2
  },

  // ── 实用 / 参考轨 ────────────────────────────────────────────────
  {
    id: 'empty-sampler',
    category: 'utility',
    name: '空采样器（静音参考轨）',
    description: '默认不搭载采样且不发声，用于放置鬼影参考音符或和声骨架',
    layers: [{ waveform: 'sine', ratio: 1, gain: 0 }],
    attack: .01, decay: .01, sustain: 0, release: .01, level: 0,
    silent: true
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

export interface SynthPhraseStep {
  /** 相对于本连奏乐句起点的偏移时间（秒），首音为 0。 */
  offsetSec: number
  /** 该音符自身的持续时长（秒）。 */
  durationSec: number
  /** 精确纯律/微分音频率（Hz）。 */
  frequency: number
  /** 该音符力度（0–1.25）。 */
  velocity: number
}

export interface SynthArticulation {
  /** 紧接前一音（无书写间隔）：跳过起音吐音/建压静默段，无缝连奏衔接。 */
  legatoIn?: boolean
  /** 紧接后一音（无书写间隔）：在交接点做平滑短交叉淡出，既不断奏也不拖尾混浊。 */
  legatoOut?: boolean
  /** 后一连奏音与当前音是否同音高（用于同音高 0 相位差线性恒幅拼接）。 */
  samePitchOut?: boolean
  /** 前一连奏音若与当前音同音高，传入当前同音高连奏段累计已播时长（秒），用于 0 相位差续接。 */
  samePitchElapsedSec?: number
  /** 当前同音高连奏段首音是否从静态起音（offset=0）开始，用于波导循环精确对齐相位。 */
  samePitchFromAttack?: boolean
  /** 连奏乐句自起音以来累计已吹奏时长（秒），让长音气震在连奏乐句内自然延续。 */
  slurElapsedSec?: number
  /** 若后方存在明确书写的间隔（秒），在下一音开始前干净收尾，实现“写的有间隔才断奏”。 */
  gapAfterSec?: number
  /**
   * 真正的单管连续连奏乐句步骤列表（长度 >= 2 时启用）：
   * 整段首尾紧接的连续音符共用同一根持续发声的气柱、包络、木管共鸣腔与气震，
   * 音高与力度在音符边界做 ~15ms 连续指法滑转，彻底消除分声部切音导致的“断奏”听感。
   */
  phraseSteps?: readonly SynthPhraseStep[]
}

export interface ArticulatedNoteInput {
  frequency: number
  startSec: number
  endSec: number
  velocity?: number
}

export interface ComputedNoteArticulation extends SynthArticulation {
  /** 连奏交接时与后一音精确对齐后的有效结束时间（秒）。 */
  effectiveEndSec: number
}

export interface BuiltLegatoPhrase {
  /** 该连奏乐句的首音在原输入数组中的索引。 */
  leadIndex: number
  /** 乐句起始时间（秒）。 */
  startSec: number
  /** 乐句总结束时间（秒）。 */
  endSec: number
  /** 供调度器直接传入 scheduleSynthVoice 的完整演奏法信息（含连续乐句步骤与句末间隔）。 */
  articulation: SynthArticulation
}

/**
 * 将同轨首尾紧接（无书写间隔 <= 5ms，或手绘短重叠 <= 35ms）的连续音符编组为单管连续连奏乐句：
 * - 单声部旋律：整段连续音符合并为一条不断气的单管语音，在每个音符边界连续切指换音；
 * - 复调和弦进行：前后和弦按最近音高一对一配对延续（共同音 0 波动持续，变化音平滑换指）；
 * - 写有间隔（> 5ms）处明确断开，记录 gapAfterSec 让干声在间隔内干净收尾再重新吐音。
 */
export function buildLegatoPhrases(
  items: readonly ArticulatedNoteInput[],
  maxRatioSpan = Infinity
): BuiltLegatoPhrase[] {
  const count = items.length
  if (!count) return []
  const TOUCH_GAP_SEC = .005
  const SLUR_OVERLAP_SEC = .035
  const MIN_ONSET_DIFF_SEC = .004

  const order = Array.from({ length: count }, (_, idx) => idx)
    .sort((a, b) => items[a].startSec - items[b].startSec || items[a].frequency - items[b].frequency)

  interface ActiveChain {
    leadIndex: number
    baseFreq: number
    startSec: number
    endSec: number
    lastFreq: number
    lastStartSec: number
    steps: SynthPhraseStep[]
    closed: boolean
    legatoIn?: boolean
    legatoOut?: boolean
    gapAfterSec?: number
  }

  const allChains: ActiveChain[] = []
  const openChains: ActiveChain[] = []

  // 按同时起音分组（<= 4ms 视为同一拍和弦/声部），支持和弦声部一对一最近音高衔接
  let cursor = 0
  while (cursor < count) {
    const groupStart = items[order[cursor]].startSec
    const group: number[] = []
    while (cursor < count && items[order[cursor]].startSec - groupStart <= MIN_ONSET_DIFF_SEC) {
      group.push(order[cursor++])
    }

    // 找出已早于本组起点 > TOUCH_GAP_SEC 结束的链：它们之后存在明确书写间隔，记录 gapAfterSec 并关闭
    const candidates: ActiveChain[] = []
    for (let i = openChains.length - 1; i >= 0; i--) {
      const ch = openChains[i]
      if (groupStart - ch.endSec > TOUCH_GAP_SEC) {
        ch.gapAfterSec = groupStart - ch.endSec
        ch.closed = true
        openChains.splice(i, 1)
      } else if (ch.endSec <= groupStart + SLUR_OVERLAP_SEC && ch.lastStartSec <= groupStart - MIN_ONSET_DIFF_SEC) {
        candidates.push(ch)
      }
    }

    // 为本组音符与刚好在本组起点结束的候选链做最近音高贪心配对
    const pairs: Array<{ noteIdx: number; chain: ActiveChain; dist: number; canMerge: boolean }> = []
    for (const noteIdx of group) {
      const cur = items[noteIdx]
      for (const ch of candidates) {
        const ratioFromBase = cur.frequency > ch.baseFreq ? cur.frequency / ch.baseFreq : ch.baseFreq / cur.frequency
        const dist = Math.abs(Math.log2(cur.frequency / Math.max(1, ch.lastFreq)))
        pairs.push({ noteIdx, chain: ch, dist, canMerge: ratioFromBase <= maxRatioSpan })
      }
    }
    pairs.sort((a, b) => (Number(b.canMerge) - Number(a.canMerge)) || (a.dist - b.dist))

    const usedNote = new Set<number>()
    const usedChain = new Set<ActiveChain>()
    const bridgedNote = new Set<number>()
    for (const p of pairs) {
      if (usedNote.has(p.noteIdx) || usedChain.has(p.chain)) continue
      const cur = items[p.noteIdx]
      usedNote.add(p.noteIdx)
      usedChain.add(p.chain)
      if (p.canMerge) {
        // 精确对齐前一步结束时间到当前音起点，消除短重叠或浮点缝隙
        const prevStep = p.chain.steps[p.chain.steps.length - 1]
        const nextOffset = Math.max(prevStep.offsetSec + .004, cur.startSec - p.chain.startSec)
        prevStep.durationSec = Math.max(.004, nextOffset - prevStep.offsetSec)
        p.chain.steps.push({
          offsetSec: nextOffset,
          durationSec: Math.max(.005, cur.endSec - cur.startSec),
          frequency: cur.frequency,
          velocity: cur.velocity ?? .8
        })
        p.chain.endSec = Math.max(p.chain.startSec + nextOffset + .005, cur.endSec)
        p.chain.lastFreq = cur.frequency
        p.chain.lastStartSec = cur.startSec
      } else {
        // 超出单缓冲区安全音域跨度（如 > 7 半音大跳）：关闭旧链并做平滑交接，新开一条连奏链
        p.chain.endSec = Math.max(p.chain.startSec + .005, cur.startSec)
        p.chain.legatoOut = true
        p.chain.closed = true
        const pos = openChains.indexOf(p.chain)
        if (pos >= 0) openChains.splice(pos, 1)
        bridgedNote.add(p.noteIdx)
      }
    }

    // 未被任何链吸收的音符（包括句首音、间隔后的断奏起音、大跳后新链）各自开启新链
    for (const noteIdx of group) {
      if (usedNote.has(noteIdx) && !bridgedNote.has(noteIdx)) continue
      const cur = items[noteIdx]
      const ch: ActiveChain = {
        leadIndex: noteIdx,
        baseFreq: cur.frequency,
        startSec: cur.startSec,
        endSec: cur.endSec,
        lastFreq: cur.frequency,
        lastStartSec: cur.startSec,
        steps: [{
          offsetSec: 0,
          durationSec: Math.max(.005, cur.endSec - cur.startSec),
          frequency: cur.frequency,
          velocity: cur.velocity ?? .8
        }],
        closed: false,
        legatoIn: bridgedNote.has(noteIdx) || undefined
      }
      allChains.push(ch)
      openChains.push(ch)
    }
  }

  return allChains.map(ch => ({
    leadIndex: ch.leadIndex,
    startSec: ch.startSec,
    endSec: ch.endSec,
    articulation: {
      legatoIn: ch.legatoIn,
      legatoOut: ch.legatoOut,
      gapAfterSec: ch.gapAfterSec,
      phraseSteps: ch.steps.length > 1 ? ch.steps : undefined
    }
  }))
}

/**
 * 按同轨音符起止时间（秒）以 O(N log N) 分析连奏/断奏衔接关系：
 * - 无书写间隔（首尾相接 <= 5ms，或手绘轻微连奏重叠 <= 35ms）：标记 legatoOut / legatoIn 无缝衔接；
 * - 有书写间隔（> 5ms）：不触发连奏，记录 gapAfterSec 供持续音色在间隔内干净收尾断奏。
 */
export function computeNoteArticulations(items: readonly ArticulatedNoteInput[]): ComputedNoteArticulation[] {
  const count = items.length
  const result: ComputedNoteArticulation[] = items.map(item => ({ effectiveEndSec: item.endSec }))
  if (count <= 1) return result

  const TOUCH_GAP_SEC = .005
  const SLUR_OVERLAP_SEC = .035
  const MIN_ONSET_DIFF_SEC = .004
  const SAME_PITCH_REL_TOL = 1e-4

  const byStart = Array.from({ length: count }, (_, idx) => idx)
    .sort((a, b) => items[a].startSec - items[b].startSec || items[a].endSec - items[b].endSec)
  const byEnd = Array.from({ length: count }, (_, idx) => idx)
    .sort((a, b) => items[a].endSec - items[b].endSec || items[a].startSec - items[b].startSec)

  const lowerBoundStart = (targetSec: number): number => {
    let lo = 0, hi = count
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (items[byStart[mid]].startSec < targetSec) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const lowerBoundEnd = (targetSec: number): number => {
    let lo = 0, hi = count
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (items[byEnd[mid]].endSec < targetSec) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const isSamePitch = (f1: number, f2: number): boolean =>
    Math.abs(f1 - f2) / Math.max(1, Math.min(f1, f2)) < SAME_PITCH_REL_TOL

  for (const idx of byStart) {
    const cur = items[idx]
    const art = result[idx]

    // 1) 查找紧接的前驱音符（判定 legatoIn / 同音高相位续接 / 连奏气震累计时长）
    let loE = lowerBoundEnd(cur.startSec - TOUCH_GAP_SEC)
    let bestSlurSec = 0
    let foundPrev = false
    let bestSamePitchIdx = -1
    let bestSamePitchDiff = Infinity
    while (loE < count) {
      const prevIdx = byEnd[loE++]
      const prev = items[prevIdx]
      if (prev.endSec > cur.startSec + SLUR_OVERLAP_SEC) break
      if (prevIdx === idx || prev.startSec > cur.startSec - MIN_ONSET_DIFF_SEC) continue
      foundPrev = true
      const prevArt = result[prevIdx]
      const chainSec = (prevArt.slurElapsedSec ?? 0) + Math.max(0, cur.startSec - prev.startSec)
      if (chainSec > bestSlurSec) bestSlurSec = chainSec
      if (isSamePitch(prev.frequency, cur.frequency)) {
        const diff = Math.abs(cur.startSec - prev.endSec)
        if (diff < bestSamePitchDiff) {
          bestSamePitchDiff = diff
          bestSamePitchIdx = prevIdx
        }
      }
    }
    if (foundPrev) {
      art.legatoIn = true
      art.slurElapsedSec = bestSlurSec
      if (bestSamePitchIdx >= 0) {
        const prev = items[bestSamePitchIdx]
        const prevArt = result[bestSamePitchIdx]
        const prevRunSec = prevArt.samePitchElapsedSec ?? 0
        art.samePitchElapsedSec = prevRunSec + Math.max(0, cur.startSec - prev.startSec)
        art.samePitchFromAttack = prevArt.samePitchElapsedSec !== undefined
          ? Boolean(prevArt.samePitchFromAttack)
          : !prevArt.legatoIn
      }
    }

    // 2) 查找紧接的后继音符（判定 legatoOut / 同音高恒幅交接 / 断奏间隔 gapAfterSec）
    const minSuccStart = Math.max(cur.startSec + MIN_ONSET_DIFF_SEC, cur.endSec - SLUR_OVERLAP_SEC)
    let loS = lowerBoundStart(minSuccStart)
    let bestSuccIdx = -1
    let bestSuccSamePitch = false
    let bestSuccDiff = Infinity
    let minGapAfter = Infinity
    while (loS < count) {
      const succIdx = byStart[loS++]
      if (succIdx === idx) continue
      const succ = items[succIdx]
      if (succ.startSec < cur.startSec + MIN_ONSET_DIFF_SEC) continue
      if (succ.startSec <= cur.endSec + TOUCH_GAP_SEC) {
        const sameP = isSamePitch(cur.frequency, succ.frequency)
        const diff = Math.abs(succ.startSec - cur.endSec)
        if (bestSuccIdx < 0 || (sameP && !bestSuccSamePitch) || (sameP === bestSuccSamePitch && diff < bestSuccDiff)) {
          bestSuccIdx = succIdx
          bestSuccSamePitch = sameP
          bestSuccDiff = diff
        }
      } else {
        minGapAfter = succ.startSec - cur.endSec
        break
      }
    }
    if (bestSuccIdx >= 0) {
      art.legatoOut = true
      art.samePitchOut = bestSuccSamePitch
      art.effectiveEndSec = Math.max(cur.startSec + .005, items[bestSuccIdx].startSec)
    } else if (Number.isFinite(minGapAfter)) {
      art.gapAfterSec = minGapAfter
    }
  }

  return result
}

const periodicWaveCache = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>()
const waveCoefficients = new WeakMap<PeriodicWave, { real: Float32Array<ArrayBuffer>; imag: Float32Array<ArrayBuffer>; disableNormalization: boolean }>()
const transientNoiseCache = new WeakMap<BaseAudioContext, AudioBuffer>()
const continuousAirNoiseCache = new WeakMap<BaseAudioContext, AudioBuffer>()
const woodBodyIrCache = new WeakMap<BaseAudioContext, AudioBuffer>()

export interface AulosWaveguideSample {
  pcm: Float32Array<ArrayBuffer>
  sampleRate: number
  exactLoopHz: number
  loopStartSec: number
  loopEndSec: number
}

const AULOS_LUT_MIN = -1.8
const AULOS_LUT_MAX = 2.4
const AULOS_LUT_N = 2048
const aulosFlowLutCache = new Map<string, Float64Array>()
const aulosPcmCache = new Map<string, AulosWaveguideSample>()
const aulosAudioBufferCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()

export interface HarpsichordWaveguideSample {
  pcm: Float32Array<ArrayBuffer>
  sampleRate: number
  nominalHz: number
}

const harpsichordPcmCache = new Map<string, HarpsichordWaveguideSample>()
const harpsichordAudioBufferCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()
const harpsichordBodyIrCache = new WeakMap<BaseAudioContext, AudioBuffer>()

export interface PluckWaveguideSample {
  pcm: Float32Array<ArrayBuffer>
  sampleRate: number
  nominalHz: number
  /** 若该拨弦支持持续循环，记录无缝循环区间。 */
  loopStartSec?: number
  loopEndSec?: number
}

const pluckPcmCache = new Map<string, PluckWaveguideSample>()
const marxRollCache = new Map<string, PluckWaveguideSample>()
const pluckAudioBufferCache = new WeakMap<BaseAudioContext, WeakMap<PluckWaveguideSample, AudioBuffer>>()
const pluckBodyIrCache = new WeakMap<BaseAudioContext, Map<PluckInstrumentKind, AudioBuffer>>()

/**
 * 预计算 Polychronopoulos et al. (2021, IEEE Access 10.1109/ACCESS.2021.3095720) Section II
 * 古希腊双簧 (glotta) 顺序伯努利方程 + 缩颈/圆柱背腔 (Sc -> Sn -> Sr) 文丘里压恢复非线性流量查找表 q(dp0)。
 */
function polychronopoulosFlowLut(spec: SynthAulosWaveguideSpec): Float64Array {
  const key = `${spec.venturiAlpha.toFixed(3)}:${spec.jetAdmittance.toFixed(3)}`
  const cached = aulosFlowLutCache.get(key)
  if (cached) return cached
  const lut = new Float64Array(AULOS_LUT_N)
  const { venturiAlpha: cpAlpha, jetAdmittance: zeta } = spec
  for (let i = 0; i < AULOS_LUT_N; i++) {
    const dp0 = AULOS_LUT_MIN + (AULOS_LUT_MAX - AULOS_LUT_MIN) * (i / (AULOS_LUT_N - 1))
    let lo = -1.8, hi = 2.6
    for (let it = 0; it < 36; it++) {
      const mid = .5 * (lo + hi)
      const s = mid < 1 ? Math.pow(Math.max(0, Math.min(1.5, 1 - mid)), 1.04) : 0
      const q = zeta * s * Math.sign(mid) * Math.sqrt(Math.abs(mid))
      const dpR = mid * (1 - Math.min(.76, cpAlpha * s * s))
      if (dpR + q < dp0) lo = mid
      else hi = mid
    }
    const dpC = .5 * (lo + hi)
    const s = dpC < 1 ? Math.pow(Math.max(0, Math.min(1.5, 1 - dpC)), 1.04) : 0
    lut[i] = zeta * s * Math.sign(dpC) * Math.sqrt(Math.abs(dpC))
  }
  aulosFlowLutCache.set(key, lut)
  return lut
}

/**
 * 运行 Polychronopoulos et al. (2021) 时域双簧激励器 + 1D 圆柱音孔数字波导仿真，
 * 并通过亚采样自相关提取严格整数周期 C1 无缝延音循环，使回放速率校准后达 0.000 音分纯律精度。
 */
export function getPolychronopoulosAulosWaveguide(
  sampleRate: number,
  frequency: number,
  velocity: number,
  spec: SynthAulosWaveguideSpec = {
    venturiAlpha: .52,
    jetAdmittance: .86,
    neckJunctionK: -.14,
    woodBodyWet: .26,
    breathVibrato: { rateHz: 4.95, ampDepth: .085, presenceDb: 2.2, delay: .24, ramp: .34 }
  }
): AulosWaveguideSample {
  const sr = Math.max(8000, Math.round(sampleRate))
  // 按 2 半音（全音）分桶，回放变速率仅在 ±6% 内，既完整保留固定声学共振峰又瞬时命中缓存
  const clampedPhysHz = Math.max(52, Math.min(1660, frequency))
  const zoneIndex = Math.round(6 * Math.log2(clampedPhysHz / 55))
  const nominalHz = 55 * 2 ** (zoneIndex / 6)
  const dynamicTier = velocity < .48 ? 0 : velocity < .76 ? 1 : 2
  const cacheKey = `${sr}:${zoneIndex}:${dynamicTier}:${spec.venturiAlpha.toFixed(2)}:${spec.neckJunctionK.toFixed(2)}`
  const cached = aulosPcmCache.get(cacheKey)
  if (cached) return cached

  const qLut = polychronopoulosFlowLut(spec)
  const os = 2
  const fs = sr * os
  const dur = .92
  const N = Math.floor(sr * dur)
  const raw = new Float32Array(N)

  const lowReg = Math.max(0, Math.min(1, (360 - nominalHz) / 260))
  // 湿芦苇片机械质量顺性 + 按基频比例跟踪的 T 型音孔网络低通反射（严格保证 |R(f0)| >> |R(3f0)|，根除 C4/F4 等特定音区三倍频超吹与分岔爆音）
  const caneAlpha = 1 - Math.exp(-2 * Math.PI * Math.min(12500, 7000 + nominalHz * 2.3) / fs)
  const fReflect = Math.min(fs * .20, Math.max(780, nominalHz * 3.8))
  const thA = 1 - Math.exp(-2 * Math.PI * fReflect / fs)
  const thA2 = Math.min(.96, thA * 1.6)
  const w0 = (2 * Math.PI * nominalHz) / fs
  const onePoleDelay = (a: number): number =>
    Math.atan2((1 - a) * Math.sin(w0), a + (1 - a) * (1 - Math.cos(w0))) / w0
  const filterDelaySteps = onePoleDelay(thA) + onePoleDelay(thA2) + .5 * onePoleDelay(caneAlpha)

  const quarterSteps = fs / (4 * nominalHz)
  const neckSteps = Math.max(1, Math.min(3, Math.floor(quarterSteps * .08)))
  const effSteps = Math.max(neckSteps + 3, quarterSteps - .5 * filterDelaySteps)
  const boreSteps = effSteps - neckSteps
  const boreInt = Math.floor(boreSteps)
  const boreFrac = boreSteps - boreInt
  const kJunc = spec.neckJunctionK

  const neckFwd = new Float64Array(16), neckRev = new Float64Array(16)
  const boreBufSize = 4096
  const boreFwd = new Float64Array(boreBufSize), boreRev = new Float64Array(boreBufSize)
  let nPtr = 0, bPtr = 0

  // Section III: 管壁热黏滞损耗 + 单极子体积加速度声辐射 (ka ~ 1 自然滚降)
  const wallLoss = Math.max(.956, .974 - .008 * lowReg)
  const radKaA = 1 - Math.exp(-2 * Math.PI * 4700 / fs)
  const bodyA = 1 - Math.exp(-2 * Math.PI * 410 / fs)
  const fVocal = 2 * Math.sin(Math.PI * 1160 / fs), dVocal = .85
  const fCane = 2 * Math.sin(Math.PI * 2460 / fs), dCane = .82
  const fSheen = 2 * Math.sin(Math.PI * 4150 / fs), dSheen = .88

  let qSmooth = 0, thLp1 = 0, thLp2 = 0, prevUExit = 0, prevQ = 0
  let radLp = 0, radLp2 = 0, bodyLp = 0, vocalBp = 0, vocalLow = 0, caneBp = 0, caneLow = 0, sheenBp = 0, sheenLow = 0
  let dcX = 0, dcY = 0

  const tierVel = dynamicTier === 0 ? .38 : dynamicTier === 1 ? .68 : .94
  const targetPm = .60 + .14 * tierVel + .03 * lowReg
  let seed = (0x5a3c91e7 ^ (zoneIndex * 7919 + dynamicTier * 131)) | 0
  let nb0 = 0, nb1 = 0

  for (let n = 0; n < N; n++) {
    const t = n / sr
    // C1 平滑余弦口腔气压建压包络 + 12ms 基频轻吐气引导，彻底消除跨越双簧自激阈值时的冲击爆音
    const env = t < .030 ? .5 * (1 - Math.cos(Math.PI * (t / .030))) : 1.0
    const prime = t < .012 ? .025 * Math.sin(2 * Math.PI * nominalHz * t) * (1 - t / .012) : 0
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const white = seed / 2147483648
    nb0 = .992 * nb0 + white * .04
    nb1 = .94 * nb1 + white * .08
    const pm = targetPm * env * (1 + (nb0 + nb1) * (t < .036 ? .035 : .0075)) + prime

    let sum = 0
    for (let s = 0; s < os; s++) {
      const nRead = (nPtr - neckSteps + 16) % 16
      const pNeckMinus = neckRev[nRead]
      const pNeckEndPlus = neckFwd[nRead]

      const bRead0 = (bPtr - boreInt + boreBufSize) % boreBufSize
      const bRead1 = (bRead0 - 1 + boreBufSize) % boreBufSize
      const pBoreEndPlus = boreFwd[bRead0] * (1 - boreFrac) + boreFwd[bRead1] * boreFrac
      const pBoreStartMinus = boreRev[bRead0] * (1 - boreFrac) + boreRev[bRead1] * boreFrac

      thLp1 += thA * (pBoreEndPlus - thLp1)
      thLp2 += thA2 * (thLp1 - thLp2)
      const pReflected = -wallLoss * thLp2 + .045 * thLp2 * thLp2

      const intoBorePlus = (1 + kJunc) * pNeckEndPlus - kJunc * pBoreStartMinus
      const intoNeckMinus = kJunc * pNeckEndPlus + (1 - kJunc) * pBoreStartMinus

      const dp0 = pm - 2 * pNeckMinus
      const pos = Math.max(0, Math.min(AULOS_LUT_N - 1.001, ((dp0 - AULOS_LUT_MIN) / (AULOS_LUT_MAX - AULOS_LUT_MIN)) * (AULOS_LUT_N - 1)))
      const idx = Math.floor(pos), frac = pos - idx
      qSmooth += caneAlpha * ((qLut[idx] * (1 - frac) + qLut[idx + 1] * frac) - qSmooth)

      neckFwd[nPtr] = pNeckMinus + qSmooth
      neckRev[nPtr] = intoNeckMinus
      nPtr = (nPtr + 1) % 16

      boreFwd[bPtr] = intoBorePlus
      boreRev[bPtr] = pReflected
      bPtr = (bPtr + 1) % boreBufSize

      // 开放指孔体积速度单极子声辐射 d(u_exit)/dt + 簧缝射流高频分量 d(q)/dt + Duduk 式圆柱木管浑厚底盘
      const uExit = pBoreEndPlus - pReflected
      const duExit = (uExit - prevUExit) * (fs / 6800)
      prevUExit = uExit
      const dqJet = (qSmooth - prevQ) * (fs / 9800)
      prevQ = qSmooth
      bodyLp += bodyA * ((intoBorePlus + pBoreStartMinus) - bodyLp)

      const jetExc = (.78 * duExit + .50 * dqJet) * (1 + .92 * lowReg)
      vocalLow += fVocal * vocalBp
      vocalBp += fVocal * (jetExc - vocalLow - dVocal * vocalBp)
      caneLow += fCane * caneBp
      caneBp += fCane * (jetExc - caneLow - dCane * caneBp)
      sheenLow += fSheen * sheenBp
      sheenBp += fSheen * (jetExc - sheenLow - dSheen * sheenBp)

      const rawRad = .62 * duExit + .24 * dqJet + (.31 + .24 * lowReg) * bodyLp
        + .62 * vocalBp + (.48 + .20 * lowReg) * caneBp + (.23 + .14 * lowReg) * sheenBp
      radLp += radKaA * (rawRad - radLp)
      radLp2 += Math.min(.95, radKaA * 1.35) * (radLp - radLp2)
      dcY = radLp2 - dcX + .996 * dcY
      dcX = radLp2
      sum += dcY
    }
    const guard = t < .006 ? .5 * (1 - Math.cos(Math.PI * (t / .006))) : 1
    raw[n] = (sum / os) * guard
  }

  // 亚采样自相关测频（严格限定在基频周期 ±18% 窗口，杜绝 4/3*T0 次谐波误锁）+ 严格整数周期汉宁交叉淡化无缝循环
  const searchStart = Math.floor(.34 * sr)
  const win = Math.min(4096, Math.floor(.24 * sr))
  const minLag = Math.max(6, Math.floor(sr / (nominalHz * 1.20)))
  const maxLag = Math.min(N - searchStart - win - 2, Math.ceil(sr / (nominalHz * .84)))
  let bestLag = minLag, bestCorr = -1e9
  const corrs = new Float64Array(maxLag + 2)
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0
    for (let i = 0; i < win; i++) c += raw[searchStart + i] * raw[searchStart + i + lag]
    corrs[lag] = c
    if (c > bestCorr) { bestCorr = c; bestLag = lag }
  }
  const denom = (bestLag > minLag && bestLag < maxLag)
    ? (corrs[bestLag - 1] - 2 * bestCorr + corrs[bestLag + 1])
    : 0
  const delta = Math.abs(denom) > 1e-9 ? Math.max(-.5, Math.min(.5, .5 * (corrs[bestLag - 1] - corrs[bestLag + 1]) / denom)) : 0
  const periodEst = bestLag + delta

  let loopStart = searchStart
  for (let i = searchStart; i < Math.min(N - 2, searchStart + Math.ceil(periodEst * 2)); i++) {
    if (raw[i] <= 0 && raw[i + 1] > 0) { loopStart = i; break }
  }
  const numCycles = Math.max(8, Math.round((.42 * sr) / periodEst))
  const centerEnd = Math.min(N - Math.ceil(periodEst * 5), loopStart + Math.round(numCycles * periodEst))
  const corrWin = Math.min(1600, Math.max(64, Math.round(periodEst * 3)))
  const halfSearch = Math.max(4, Math.ceil(periodEst * .5))
  let bestEnd = centerEnd, bestEndCorr = -1e9
  const endCorrs = new Map<number, number>()
  for (let e = Math.max(loopStart + 16, centerEnd - halfSearch); e <= Math.min(N - corrWin - 2, centerEnd + halfSearch); e++) {
    let c = 0
    for (let i = 0; i < corrWin; i++) c += raw[loopStart + i] * raw[e + i]
    endCorrs.set(e, c)
    if (c > bestEndCorr) { bestEndCorr = c; bestEnd = e }
  }
  const cPrev = endCorrs.get(bestEnd - 1) ?? bestEndCorr
  const cNext = endCorrs.get(bestEnd + 1) ?? bestEndCorr
  const dEnd = cPrev - 2 * bestEndCorr + cNext
  const subEnd = Math.abs(dEnd) > 1e-9 ? Math.max(-.5, Math.min(.5, .5 * (cPrev - cNext) / dEnd)) : 0
  const trueSpanSamples = Math.max(16, (bestEnd + subEnd) - loopStart)
  const loopLenInt = Math.max(16, Math.round(trueSpanSamples))
  const loopEnd = loopStart + loopLenInt

  const xfadeLen = Math.min(Math.floor(loopLenInt * .25), Math.max(64, Math.round(periodEst * 4)))
  const pcm = new Float32Array(new ArrayBuffer(loopEnd * 4))
  for (let i = 0; i < loopStart; i++) pcm[i] = raw[i]
  const sampleRawAt = (pos: number): number => {
    const clamped = Math.max(0, Math.min(N - 1.0001, pos))
    const idx = Math.floor(clamped), f = clamped - idx
    return raw[idx] * (1 - f) + raw[idx + 1] * f
  }
  let rmsLoop = 0
  for (let j = 0; j < loopLenInt; j++) {
    const srcPos = loopStart + (j / loopLenInt) * trueSpanSamples
    let val = sampleRawAt(srcPos)
    if (j >= loopLenInt - xfadeLen) {
      const u = (j - (loopLenInt - xfadeLen)) / xfadeLen
      const w = .5 - .5 * Math.cos(Math.PI * u)
      const prePos = loopStart - ((loopLenInt - j) / loopLenInt) * trueSpanSamples
      if (prePos >= 0) val = val * (1 - w) + sampleRawAt(prePos) * w
    }
    pcm[loopStart + j] = val
    rmsLoop += val * val
  }
  rmsLoop = Math.sqrt(rmsLoop / loopLenInt)
  let maxAbs = 1e-5
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i])
    if (a > maxAbs) maxAbs = a
  }
  const normGain = Math.min(.36 / Math.max(1e-5, rmsLoop), .90 / maxAbs)
  for (let i = 0; i < pcm.length; i++) pcm[i] *= normGain

  const sample: AulosWaveguideSample = {
    pcm,
    sampleRate: sr,
    exactLoopHz: (numCycles * sr) / loopLenInt,
    loopStartSec: loopStart / sr,
    loopEndSec: loopEnd / sr
  }
  aulosPcmCache.set(cacheKey, sample)
  return sample
}

function aulosAudioBuffer(
  context: BaseAudioContext,
  frequency: number,
  velocity: number,
  spec: SynthAulosWaveguideSpec
): { buffer: AudioBuffer; sample: AulosWaveguideSample } {
  const sample = getPolychronopoulosAulosWaveguide(context.sampleRate, frequency, velocity, spec)
  let ctxMap = aulosAudioBufferCache.get(context)
  if (!ctxMap) { ctxMap = new Map(); aulosAudioBufferCache.set(context, ctxMap) }
  const key = `${sample.exactLoopHz.toFixed(5)}:${sample.pcm.length}`
  let buffer = ctxMap.get(key)
  if (!buffer) {
    buffer = context.createBuffer(1, sample.pcm.length, sample.sampleRate)
    buffer.getChannelData(0).set(sample.pcm)
    ctxMap.set(key, buffer)
  }
  return { buffer, sample }
}

/**
 * 运行单根 Thiran 全通分数延迟数字波导弦（严格锁定目标频率至 <0.01 音分），
 * 模拟羽管拨片在 beta 处的梳状谐波激励、自然频率相关弦损耗与零失谐双偏振衰减。
 */
function synthesizePluckedString(
  fs: number,
  targetHz: number,
  totalSamples: number,
  pluckPos: number,
  t60Sec: number,
  hfDamp: number,
  brightCutoffHz: number,
  seedInit: number
): Float64Array {
  const out = new Float64Array(totalSamples)
  if (targetHz >= fs * .36 || targetHz < 20) return out
  const w0 = (2 * Math.PI * targetHz) / fs
  const b = Math.max(.02, Math.min(.42, hfDamp))
  const lpDelay = Math.atan2(b * Math.sin(w0), (1 - b) + b * Math.cos(w0)) / w0
  const period = fs / targetHz
  const M = Math.max(2, Math.floor(period - lpDelay - .5))
  const frac = Math.max(.5, Math.min(1.5, period - lpDelay - M))
  const apCoeff = (1 - frac) / (1 + frac)

  // 单周期环路衰减系数，精确对应目标 T60（-60 dB 衰减时间）
  const cyclesFor60 = Math.max(8, t60Sec * targetHz)
  const loopGain = Math.min(.9996, Math.pow(10, -3 / cyclesFor60))

  // 1) 构建羽管拨片激励（带通成形 + 在拨弦点 beta 处的梳状相减，形成真实羽管键琴 sin(pi*n*beta) 谐波谱）
  const excLen = Math.min(M, Math.max(8, Math.round(period)))
  const rawNoise = new Float64Array(excLen)
  let seed = seedInit | 0
  const lpAlpha = 1 - Math.exp(-2 * Math.PI * Math.min(fs * .42, brightCutoffHz) / fs)
  let lp = 0, mean = 0
  for (let i = 0; i < excLen; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const w = seed / 2147483648
    lp += lpAlpha * (w - lp)
    // 叠加轻微三角弦位移斜率，增强基频与低阶谐波骨感而不发空
    const tri = i < excLen * pluckPos
      ? (i / Math.max(1, excLen * pluckPos))
      : (1 - (i - excLen * pluckPos) / Math.max(1, excLen * (1 - pluckPos)))
    const v = .72 * lp + .28 * (tri * 2 - 1)
    rawNoise[i] = v
    mean += v
  }
  mean /= excLen
  for (let i = 0; i < excLen; i++) rawNoise[i] -= mean

  const combShift = Math.max(1, Math.min(excLen - 1, Math.round(pluckPos * excLen)))
  const delayLine = new Float64Array(M)
  for (let i = 0; i < excLen; i++) {
    delayLine[i] = rawNoise[i] - .86 * rawNoise[(i - combShift + excLen) % excLen]
  }

  let ptr = 0, lpPrev = 0, apXPrev = 0, apYPrev = 0
  for (let n = 0; n < totalSamples; n++) {
    const x = delayLine[ptr]
    const lpOut = loopGain * ((1 - b) * x + b * lpPrev)
    lpPrev = x
    const apOut = apCoeff * (lpOut - apYPrev) + apXPrev
    apXPrev = lpOut
    apYPrev = apOut
    delayLine[ptr] = apOut
    ptr = (ptr + 1) % M
    out[n] = apOut
  }
  return out
}

/**
 * 生成双偏振（垂直明脆快衰 + 水平温润长余韵）+ 4尺银亮副弦的物理羽管键琴波形缓冲，
 * 全音域按 2 半音分桶缓存并严格锁定 nominalHz，配合 playbackRate 达 0.000 音分纯律精度。
 */
export function getHarpsichordWaveguide(
  sampleRate: number,
  frequency: number,
  velocity: number,
  spec: SynthHarpsichordSpec = { pluckPos: .135, choir4Mix: .22, soundboardWet: .36 }
): HarpsichordWaveguideSample {
  const sr = Math.max(8000, Math.round(sampleRate))
  const clampedHz = Math.max(52, Math.min(2093, frequency))
  const zoneIndex = Math.round(6 * Math.log2(clampedHz / 55))
  const nominalHz = 55 * 2 ** (zoneIndex / 6)
  const velTier = velocity < .5 ? 0 : velocity < .8 ? 1 : 2
  const cacheKey = `${sr}:${zoneIndex}:${velTier}:${spec.pluckPos.toFixed(3)}:${spec.choir4Mix.toFixed(2)}`
  const cached = harpsichordPcmCache.get(cacheKey)
  if (cached) return cached

  const os = 2
  const fs = sr * os
  const regPos = Math.max(0, Math.min(1, Math.log2(nominalHz / 55) / 5.2))
  // 低音弦衰减更悠长（~3.4s），高音弦短促晶莹（~1.5s）
  const durSec = Math.max(1.55, Math.min(3.65, 3.55 - 1.85 * regPos))
  const N = Math.floor(sr * durSec)
  const totalOs = N * os
  const tierBright = velTier === 0 ? .82 : velTier === 1 ? 1.0 : 1.18

  // 1) 8' 主弦垂直偏振（强耦合共鸣板：起音银亮、较快释放能量）
  const t60Vert = Math.max(.80, (2.25 - 1.05 * regPos))
  const dampVert = Math.min(.30, (.065 + .105 * regPos) / tierBright)
  const cutVert = Math.min(16500, (10200 + 2800 * regPos) * tierBright)
  const strV = synthesizePluckedString(fs, nominalHz, totalOs, spec.pluckPos, t60Vert, dampVert, cutVert, 0x2c1b3c6d ^ (zoneIndex * 6151))

  // 2) 8' 主弦水平偏振（弱耦合共鸣板：严格同频 0 音分，温润绵长的金属歌唱余韵）
  const t60Horiz = Math.max(1.50, (3.85 - 1.85 * regPos))
  const dampHoriz = Math.min(.36, (.12 + .13 * regPos) / tierBright)
  const cutHoriz = Math.min(11800, (5800 + 1800 * regPos) * tierBright)
  const strH = synthesizePluckedString(fs, nominalHz, totalOs, Math.min(.22, spec.pluckPos + .035), t60Horiz, dampHoriz, cutHoriz, 0x51a7c3d1 ^ (zoneIndex * 7919))

  // 3) 4' 高八度副弦（低中音区赋予法式/佛兰德斯羽管键琴招牌银亮光泽，高音区自然淡出避免刺耳）
  const choirWeight = spec.choir4Mix * Math.max(0, 1 - Math.max(0, (nominalHz - 440) / 760))
  const str4 = choirWeight > .01 && nominalHz * 2 < sr * .42
    ? synthesizePluckedString(fs, nominalHz * 2, totalOs, Math.max(.09, spec.pluckPos - .018), t60Vert * .55, Math.min(.36, dampVert * 1.15), Math.min(15000, cutVert * 1.05), 0x7f4a7c15 ^ (zoneIndex * 3571))
    : null

  // 4) 羽管拨片弹离弦瞬态（6ms 脆爽机械拨片声 + 轻度木质琴键骨感，绝非生硬白噪）
  const pcm = new Float32Array(new ArrayBuffer(N * 4))
  let clickSeed = (0x19660d ^ (zoneIndex * 9137 + velTier * 257)) | 0
  let clickBp = 0, clickLow = 0, bodyLp = 0, dcX = 0, dcY = 0
  const fClick = 2 * Math.sin(Math.PI * Math.min(sr * .40, 3200 + 1400 * regPos) / sr)
  const qClick = .72
  const bodyA = 1 - Math.exp(-2 * Math.PI * 520 / sr)
  const fadeOutSamples = Math.min(Math.floor(sr * .06), Math.floor(N * .15))

  for (let n = 0; n < N; n++) {
    const i0 = n * os
    let v = .5 * (strV[i0] + strV[i0 + 1])
    let h = .5 * (strH[i0] + strH[i0 + 1])
    let s4 = str4 ? .5 * (str4[i0] + str4[i0 + 1]) : 0
    // 羽管拨片 1.2ms 极速起音防咔哒 + 云杉琴码低频微暖
    const t = n / sr
    const onset = t < .0012 ? .5 * (1 - Math.cos(Math.PI * (t / .0012))) : 1
    let quill = 0
    if (t < .0085) {
      clickSeed = (Math.imul(clickSeed, 1664525) + 1013904223) | 0
      const w = clickSeed / 2147483648
      clickLow += fClick * clickBp
      clickBp += fClick * (w - clickLow - qClick * clickBp)
      const cEnv = Math.exp(-t / .0022) * Math.sin(Math.PI * Math.min(1, t / .001))
      quill = clickBp * cEnv * (.24 * tierBright)
    }
    const rawStr = .58 * v + .42 * h + choirWeight * s4
    bodyLp += bodyA * (rawStr - bodyLp)
    const sig = (rawStr + .18 * bodyLp + quill) * onset
    dcY = sig - dcX + .995 * dcY
    dcX = sig
    const tailFade = n >= N - fadeOutSamples ? (N - n) / fadeOutSamples : 1
    pcm[n] = dcY * tailFade
  }

  // 按前 180ms 拨弦核心响度归一化，同时严格限制峰值 <= 0.88 杜绝和弦削波
  const normEnd = Math.min(N, Math.floor(sr * .18))
  let rmsCore = 0, maxAbs = 1e-5
  for (let i = 0; i < N; i++) {
    const a = Math.abs(pcm[i])
    if (a > maxAbs) maxAbs = a
    if (i < normEnd) rmsCore += pcm[i] * pcm[i]
  }
  rmsCore = Math.sqrt(rmsCore / Math.max(1, normEnd))
  const gain = Math.min(.26 / Math.max(1e-5, rmsCore), .88 / maxAbs)
  for (let i = 0; i < N; i++) pcm[i] *= gain

  const sample: HarpsichordWaveguideSample = { pcm, sampleRate: sr, nominalHz }
  harpsichordPcmCache.set(cacheKey, sample)
  return sample
}

function harpsichordAudioBuffer(
  context: BaseAudioContext,
  frequency: number,
  velocity: number,
  spec: SynthHarpsichordSpec
): { buffer: AudioBuffer; sample: HarpsichordWaveguideSample } {
  const sample = getHarpsichordWaveguide(context.sampleRate, frequency, velocity, spec)
  let ctxMap = harpsichordAudioBufferCache.get(context)
  if (!ctxMap) { ctxMap = new Map(); harpsichordAudioBufferCache.set(context, ctxMap) }
  const key = `${sample.nominalHz.toFixed(4)}:${sample.pcm.length}:${velocity < .5 ? 0 : velocity < .8 ? 1 : 2}`
  let buffer = ctxMap.get(key)
  if (!buffer) {
    buffer = context.createBuffer(1, sample.pcm.length, sample.sampleRate)
    buffer.getChannelData(0).set(sample.pcm)
    ctxMap.set(key, buffer)
  }
  return { buffer, sample }
}

/** 68ms 立体声云杉共鸣板（Spruce Soundboard）声学脉冲响应：赋予羽管键琴木质箱体共鸣、琴码温度与室内立体感。 */
function harpsichordBodyImpulseBuffer(context: BaseAudioContext): AudioBuffer {
  const cached = harpsichordBodyIrCache.get(context)
  if (cached) return cached
  const sr = context.sampleRate
  const length = Math.max(64, Math.ceil(sr * .068))
  const buffer = context.createBuffer(2, length, sr)
  const modes: ReadonlyArray<[number, number, number]> = [
    [158, .028, .22], [278, .024, .26], [462, .020, .20],
    [885, .016, .16], [1820, .012, .12], [3240, .009, .08]
  ]
  const tapsL: ReadonlyArray<[number, number]> = [
    [.0008, .36], [.0022, -.28], [.0041, .24], [.0068, -.19], [.0104, .16],
    [.0152, -.13], [.0216, .10], [.0298, -.075], [.0402, .052], [.0530, -.032]
  ]
  const tapsR: ReadonlyArray<[number, number]> = [
    [.0012, .34], [.0029, -.26], [.0049, .22], [.0079, -.18], [.0118, .15],
    [.0169, -.12], [.0235, .095], [.0320, -.07], [.0430, .048], [.0560, -.028]
  ]
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    const taps = ch === 0 ? tapsL : tapsR
    for (const [sec, amp] of taps) {
      const idx = Math.min(length - 1, Math.floor(sec * sr))
      data[idx] += amp
    }
    let seed = ch === 0 ? 0x3b8c52a1 : 0x7e42d913
    const phaseShift = ch === 0 ? 0 : .65
    for (let i = 0; i < length; i++) {
      const t = i / sr
      let m = 0
      for (const [hz, tau, amp] of modes) {
        m += amp * Math.exp(-t / tau) * Math.sin(2 * Math.PI * hz * t + phaseShift)
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      const noise = (seed / 2147483648) * .055 * Math.exp(-t / .022)
      data[i] += m * .16 + noise
    }
    // 云杉木板高频自然吸收（~5.6 kHz）
    const a = 1 - Math.exp(-2 * Math.PI * 5600 / sr)
    let lp = 0
    for (let i = 0; i < length; i++) {
      lp += a * (data[i] - lp)
      data[i] = lp * .42
    }
  }
  harpsichordBodyIrCache.set(context, buffer)
  return buffer
}

/** 弹簧回弹逐渐减慢。70%–99% 时按指数衰减并在击力极微弱处自然收停，100% 时持续连弹。 */
function marxophoneStrikes(heldSec?: number, decayRate = 0): number[] {
  const times = [0]
  // 渐弱连弹按击力衰减到 <1.5% 自动止步；持续连弹独立取样沿用 24 击，调度时只积分按键期间。
  const maxByDecay = decayRate > 0 ? Math.max(2, Math.ceil(Math.log(1 / .015) / decayRate) + 1) : Infinity
  const count = Math.min(maxByDecay, Number.isFinite(heldSec) ? Infinity : 24)
  for (let k = 1; k < count; k++) {
    const t = times[k - 1] + .076 + .008 * (1 - Math.exp(-k / 9)) + .0012 * Math.sin(k * 1.73)
    if (heldSec !== undefined && t >= heldSec) break
    times.push(t)
  }
  return times
}

/** Marxophone 力度分层：0/1 单击（<70%），2–5 指数渐弱连弹（70%–99%），6 持续连弹（100%）。 */
function marxophoneTierParams(tier: number): { hardness: number; decayRate: number; initialBounce: number } {
  switch (tier) {
    case 0: return { hardness: .82, decayRate: 0, initialBounce: 0 }
    case 1: return { hardness: 1.05, decayRate: 0, initialBounce: 0 }
    case 2: return { hardness: 1.12, decayRate: .46, initialBounce: .76 }
    case 3: return { hardness: 1.16, decayRate: .29, initialBounce: .80 }
    case 4: return { hardness: 1.20, decayRate: .17, initialBounce: .84 }
    case 5: return { hardness: 1.22, decayRate: .09, initialBounce: .88 }
    default: return { hardness: 1.24, decayRate: 0, initialBounce: .84 }
  }
}

/** 两个极化方向的有损模态。回弹的能量增量取决于上一次击弦留下的振动。 */
function renderMarxophone(
  sr: number, f0: number, length: number, beta: number, tier: number, hits: readonly number[], origin = 0
): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(length)
  const register = Math.log2(f0 / 55) / 5.2
  const stiffness = .000021 * (1 + 9 * register ** 3)
  const limit = Math.min(15500, sr * .43)
  const { hardness, decayRate, initialBounce } = marxophoneTierParams(tier)
  const contactHz = 13800 * hardness
  const strikes = hits.map((time, k) => ({
    start: Math.round(sr * time) - origin,
    force: k === 0
      ? 1
      : decayRate > 0
        ? initialBounce * Math.exp(-decayRate * (k - 1)) * (1 + .045 * Math.sin(2.3 * k))
        : (.84 + .16 * Math.exp(-k / 12)) * (1 + .045 * Math.sin(2.3 * k))
  }))
  const rise = (x: number) => .5 - .5 * Math.cos(Math.PI * Math.min(1, x))
  const dwell = Math.round(sr * .00024)
  const touch = Float64Array.from({ length: dwell }, (_, i) => rise(i / dwell))
  const lift = Float64Array.from({ length: 2 * dwell }, (_, i) => rise(i / (2 * dwell)))

  // 用模态能量（振幅平方）叠加槌做的功。先吸收部分余振，再随弹簧离弦连续加载。
  // 模态相位沿绝对时间推进，触弦期间也不重置。loss 是每秒振幅损耗，始终为正。
  function mode(hz: number, amp: number, phase: number, loss: number, drive: number) {
    if (hz >= limit || Math.abs(amp) < .0001) return
    const w = 2 * Math.PI * hz / sr
    const r = Math.exp(-loss / sr)
    const a = 2 * Math.cos(w) * r, b = r * r
    const retain = .84 - .09 * hz / limit
    let level = 0
    for (let k = 0; k < strikes.length; k++) {
      const { start, force } = strikes[k]
      const end = Math.min(strikes[k + 1]?.start ?? length, start + Math.ceil(11 * sr / loss))
      // 渐弱回弹的轻触按击力比例吸收余振，不让末端轻敲反把自然余音闷死。
      const hitRetain = k === 0 ? retain : 1 - (1 - retain) * Math.min(1, force)
      const damped = level * hitRetain
      const angle = w * (start + origin) + phase
      // 槌与弦同向运动时相对速度较小，回击时各阶获得的能量也随之改变。
      const relativeSpeed = 1 - .23 * damped * Math.cos(angle)
      const kick = k === 0 ? 1 : drive * force * relativeSpeed
      const nextLevel = Math.hypot(damped, kick)
      // 分块开始前只递推击弦之间的能量，无须生成已播放的采样。
      const residual = nextLevel * Math.exp(-loss * (end - start) / sr)
      if (start < 0) {
        level = residual
        continue
      }
      let y = amp * Math.sin(angle), prev = amp * Math.sin(angle - w) / r
      let i = start
      for (; i < start + 3 * dwell; i++) {
        const j = i - start
        pcm[i] += y * (j < dwell
          ? level + (damped - level) * touch[j]
          : damped + (nextLevel - damped) * lift[j - dwell])
        const next = a * y - b * prev
        prev = y
        y = next
      }
      y *= nextLevel
      prev *= nextLevel
      for (; i < end; i++) {
        pcm[i] += y
        const next = a * y - b * prev
        prev = y
        y = next
      }
      level = residual
    }
  }

  const fundamental = Math.sin(Math.PI * beta)
  for (let h = 1; h <= 112; h++) {
    // 以 H1 归一化刚度色散。击弦点的空间节点与有限接触时间共同限制高次泛音。
    const hz = h * f0 * Math.sqrt((1 + stiffness * h * h) / (1 + stiffness))
    if (hz >= limit) break
    const position = Math.sin(Math.PI * beta * h) / (fundamental * h ** .96)
    const bridge = 1 + (.95 + 2.8 * (1 - register) ** 2) / (1 + ((hz - 4100) / 2200) ** 2)
    const amp = h === 1 ? 1 : position * hardness * bridge / (1 + (hz / contactHz) ** 2)
    const phase = .77 * h * (h - 1) + .32 * Math.sin(h * 2.1)
    const treble = hz / 4000
    // 垂直极化快速把击弦冲击泄入云杉琴箱，水平极化自然衰减为清脆的金属箱体余响。
    const slow = 1.05 + .50 * register + .18 * treble ** 1.4
    const fast = 6.4 + 2.2 * register + 2.8 * treble
    mode(hz, amp * (.80 + .28 * treble), phase, fast, .95)
    mode(hz, amp * .20, phase, slow, .58)
    if (h > 1) {
      // 同度双弦的第二个慢模态。仅分裂泛音，拍频在余音中仍可闻。
      const split = .34 + .18 * Math.sqrt(h) + .30 * treble
      mode(hz + split, amp * .055, phase + 1.9 * h, slow + .06, .58)
    }
  }

  // 硬金属铅槌撞击绷紧钢丝的清脆击弦瞬态（含弦轴向金属纵波 + 琴码木质敲击 + 高频金属叮鸣）。
  const axial = 18 * f0
  const contact = new Float32Array(Math.round(.042 * sr))
  for (const [hz, gain, loss] of [
    [1180, .32, 165], [axial, .34, 110], [2 * axial, .22, 165],
    [3380, .52, 210], [5240, .66, 290], [8120, .56, 410], [11600, .38, 560]
  ]) {
    if (hz >= limit) continue
    const w = 2 * Math.PI * hz / sr
    for (let i = 0; i < contact.length; i++) {
      contact[i] += gain * hardness * Math.exp(-loss * i / sr) * Math.sin(w * i)
    }
  }
  for (const { start, force } of strikes) {
    if (start < 0) continue
    for (let i = 0; i < contact.length; i++) {
      pcm[start + i] += contact[i] * force * rise(i / dwell) * rise((contact.length - 1 - i) / (.005 * sr))
    }
  }
  // 只在有限缓冲的末端收至零，前六秒完全由模态的自然损耗决定。
  const fade = Math.round(1.1 * sr)
  if (length > fade) {
    for (let i = 0; i < fade; i++) pcm[length - 1 - i] *= rise(i / fade)
  }
  return pcm
}

/** 羊肠/尼龙弦古希腊里拉琴（黏弹性内阻尼 + 指腹宽接触圆润拨弦，柔和克制无金属感，严格 0 音分锁死）。 */
function renderLyre(
  sr: number, f0: number, length: number, beta: number, tier: number
): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(length)
  const register = Math.max(0, Math.min(1.15, Math.log2(f0 / 55) / 5.0))
  const limit = Math.min(9500, sr * .40)
  const cutHz = [2250, 3150, 4200][tier]
  const fingerWidth = [.044, .036, .029][tier]
  const rise = (x: number) => .5 - .5 * Math.cos(Math.PI * Math.min(1, x))
  // 指腹离弦的柔和起音（约 2.4ms），天然过滤尖锐金属瞬态。
  const releaseSamples = Math.max(8, Math.round(sr * [.0032, .0024, .0018][tier]))
  const onsetCurve = Float64Array.from({ length: releaseSamples }, (_, i) => rise(i / releaseSamples))

  function gutMode(hz: number, amp: number, phase: number, loss: number) {
    if (hz >= limit || Math.abs(amp) < .00008) return
    const w = 2 * Math.PI * hz / sr
    const r = Math.exp(-loss / sr)
    const a = 2 * Math.cos(w) * r, b = r * r
    const end = Math.min(length, Math.ceil(9.5 * sr / loss))
    let y = amp * Math.sin(phase), prev = amp * Math.sin(phase - w) / r
    let i = 0
    for (; i < Math.min(end, releaseSamples); i++) {
      pcm[i] += y * onsetCurve[i]
      const next = a * y - b * prev
      prev = y
      y = next
    }
    for (; i < end; i++) {
      pcm[i] += y
      const next = a * y - b * prev
      prev = y
      y = next
    }
  }

  const fundamental = Math.max(.15, Math.sin(Math.PI * beta))
  for (let h = 1; h <= 28; h++) {
    // 羊肠/尼龙弦几乎无刚度色散，保持纯整数倍泛音，纯律和声清澈无金属打架。
    const hz = h * f0
    if (hz >= limit) break
    const sincArg = Math.PI * h * fingerWidth
    const fingerPad = sincArg < 1e-4 ? 1 : Math.sin(sincArg) / sincArg
    const geom = Math.sin(Math.PI * beta * h) / (fundamental * h ** 1.48)
    const lp = 1 / (1 + (hz / cutHz) ** 2.2)
    const amp = h === 1 ? 1 : geom * fingerPad * lp
    const phase = .41 * h + .18 * Math.sin(h * 1.37)
    const hf = hz / 2400
    // 黏弹性羊肠阻尼：高频泛音在 80–250ms 内柔和消散，留下温润克制的基频与低阶共鸣。
    const fast = 2.6 + 1.5 * register + 5.2 * hf ** 1.7
    const slow = .78 + .44 * register + 3.0 * hf ** 1.85
    gutMode(hz, amp * .62, phase, fast)
    gutMode(hz, amp * .38, phase + .14, slow)
  }

  // 极克制的指腹触弦低中频木质微震与轻触皮肉感（绝不放高频硬拨片脆响）。
  const touchLen = Math.min(length, Math.round(.024 * sr))
  const warmScale = [.65, .85, 1.05][tier]
  for (const [hz, gain, loss] of [
    [350, .09, 130], [780, .06, 210], [1580, .024, 380]
  ]) {
    if (hz >= limit) continue
    const w = 2 * Math.PI * hz / sr
    for (let i = 0; i < touchLen; i++) {
      const env = rise(i / releaseSamples) * Math.exp(-loss * i / sr)
      pcm[i] += gain * warmScale * env * Math.sin(w * i)
    }
  }

  const fade = Math.round(.18 * sr)
  if (length > fade) {
    for (let i = 0; i < fade; i++) pcm[length - 1 - i] *= rise(i / fade)
  }
  return pcm
}

/**
 * 印度西塔尔琴（Sitar）抛物面弧形琴码（Jawari）非线性数字波导弦：
 * - 单侧抛物面琴码擦弦（grazing contact）每周期严格以 f0 速率激发 30+ 阶纯谐波瀑布，
 * - 能量随时间从基频向中高泛音自然“绽放”（bwaaaang 流动泛音），同时通过 Thiran 全通延迟严格锁死 0 音分音高。
 */
function synthesizeSitarJawariString(
  fs: number,
  targetHz: number,
  totalSamples: number,
  pluckPos: number,
  t60Sec: number,
  hfDamp: number,
  seedInit: number,
  velBright: number
): Float64Array {
  const out = new Float64Array(totalSamples)
  if (targetHz >= fs * .34 || targetHz < 20) return out
  const w0 = (2 * Math.PI * targetHz) / fs
  const b = Math.max(.025, Math.min(.32, hfDamp))
  const lpDelay = Math.atan2(b * Math.sin(w0), (1 - b) + b * Math.cos(w0)) / w0
  const period = fs / targetHz
  const M = Math.max(2, Math.floor(period - lpDelay - .5))
  const frac = Math.max(.5, Math.min(1.5, period - lpDelay - M))
  const apCoeff = (1 - frac) / (1 + frac)
  const cyclesFor60 = Math.max(18, t60Sec * targetHz)
  const loopGain = Math.min(.99982, Math.pow(10, -3 / cyclesFor60))

  const excLen = Math.min(M, Math.max(8, Math.round(period)))
  const rawNoise = new Float64Array(excLen)
  let seed = seedInit | 0
  const lpAlpha = 1 - Math.exp(-2 * Math.PI * Math.min(fs * .40, 12800 * velBright) / fs)
  let lp = 0, mean = 0
  for (let i = 0; i < excLen; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const w = seed / 2147483648
    lp += lpAlpha * (w - lp)
    const tri = i < excLen * pluckPos
      ? (i / Math.max(1, excLen * pluckPos))
      : (1 - (i - excLen * pluckPos) / Math.max(1, excLen * (1 - pluckPos)))
    const v = .68 * lp + .32 * (tri * 2 - 1)
    rawNoise[i] = v
    mean += v
  }
  mean /= excLen
  for (let i = 0; i < excLen; i++) rawNoise[i] -= mean
  const combShift = Math.max(1, Math.min(excLen - 1, Math.round(pluckPos * excLen)))
  const delayLine = new Float64Array(M)
  for (let i = 0; i < excLen; i++) {
    delayLine[i] = rawNoise[i] - .84 * rawNoise[(i - combShift + excLen) % excLen]
  }

  // Jawari 弧形骨码擦弦滤波状态（高通提取擦弦瞬态 + 双共振峰塑形出液态流动泛音）
  const buzzHpA = 1 - Math.exp(-2 * Math.PI * 1650 / fs)
  const buzzLpA = 1 - Math.exp(-2 * Math.PI * 9600 / fs)
  const envA = 1 - Math.exp(-2 * Math.PI * 18 / fs)
  const fForm1 = 2 * Math.sin(Math.PI * 1350 / fs), dForm1 = .72
  const fForm2 = 2 * Math.sin(Math.PI * 3150 / fs), dForm2 = .76

  let ptr = 0, lpPrev = 0, apXPrev = 0, apYPrev = 0
  let envTrack = .25, buzzLpState = 0, buzzCap = 0
  let form1Bp = 0, form1Low = 0, form2Bp = 0, form2Low = 0

  for (let n = 0; n < totalSamples; n++) {
    const x = delayLine[ptr]
    const lpOut = loopGain * ((1 - b) * x + b * lpPrev)
    lpPrev = x
    const apOut = apCoeff * (lpOut - apYPrev) + apXPrev
    apXPrev = lpOut
    apYPrev = apOut

    // 跟踪弦振幅包络，使 Jawari 弧面擦弦在 0.05–4.5s 内持续将低频能量泵向丰富上泛音
    envTrack += envA * (Math.abs(apOut) - envTrack)
    const thresh = Math.max(.0015, envTrack * .22)
    let graze = 0
    if (apOut < -thresh) {
      const excess = -(apOut + thresh)
      // 抛物面柔和包裹，既制造饱满谐波瀑布又杜绝硬削波毛刺
      graze = excess / (1 + 2.4 * excess)
    }
    buzzLpState += buzzHpA * (graze - buzzLpState)
    const grazeHp = graze - buzzLpState
    buzzCap += buzzLpA * (grazeHp - buzzCap)

    // 极轻度能量受控的谐波回馈泵入弦环路（< 0.07，严格保持基频稳定不跑音、不发散）
    const pumped = Math.max(-1.6, Math.min(1.6, apOut + (.064 * velBright) * buzzCap))
    delayLine[ptr] = pumped
    ptr = (ptr + 1) % M

    // 弧形骨码声学辐射：基频弦体 + 随时间绽放的流动 Jawari 泛音瀑布
    const t = n / fs
    const bloom = .72 + .62 * (1 - Math.exp(-t / .080))
    const jawariExc = grazeHp * (2.25 * velBright * bloom)
    form1Low += fForm1 * form1Bp
    form1Bp += fForm1 * (jawariExc - form1Low - dForm1 * form1Bp)
    form2Low += fForm2 * form2Bp
    form2Bp += fForm2 * (jawariExc - form2Low - dForm2 * form2Bp)

    out[n] = apOut + .95 * buzzCap * bloom + .52 * form1Bp + .44 * form2Bp
  }
  return out
}

/**
 * 生成 Marxophone / Lyre / Persian Tar / Sitar 四款物理建模拨弦波形缓存（按 2 半音分桶，严格 0 音分校准）。
 */
export function getPluckWaveguide(
  sampleRate: number,
  frequency: number,
  velocity: number,
  spec: SynthPluckModelSpec
): PluckWaveguideSample {
  return pluckSample(sampleRate, frequency, velocity, spec)
}

function pluckSample(
  sampleRate: number,
  frequency: number,
  velocity: number,
  spec: SynthPluckModelSpec,
  heldSec?: number,
  elapsed = 0
): PluckWaveguideSample & { originFrame?: number } {
  const sr = Math.max(8000, Math.round(sampleRate))
  const clampedHz = Math.max(52, Math.min(2093, frequency))
  const zoneIndex = Math.round(6 * Math.log2(clampedHz / 55))
  const nominalHz = 55 * 2 ** (zoneIndex / 6)
  const reboundThreshold = spec.reboundVelocityThreshold ?? .70
  const velTier = spec.kind === 'marxophone'
    ? (velocity >= .995 ? 6 : velocity >= .93 ? 5 : velocity >= .86 ? 4 : velocity >= .78 ? 3 : velocity >= reboundThreshold ? 2 : velocity < .45 ? 0 : 1)
    : (velocity < .5 ? 0 : velocity < .8 ? 1 : 2)
  const spring = spec.kind === 'marxophone' && velTier >= 2
  const rate = frequency / nominalHz
  const marxDecay = spec.kind === 'marxophone' ? marxophoneTierParams(velTier).decayRate : 0
  const hits = spring ? marxophoneStrikes(heldSec === undefined ? undefined : heldSec * rate, marxDecay) : [0]
  // 长连弹从分块前最近的完整击弦开始，保留重采样所需的前置采样。
  let originFrame = 0
  if (spring && elapsed > 0) {
    for (const hit of hits) {
      if (hit > elapsed * rate - .01) break
      originFrame = Math.round(hit * sr)
    }
  }
  const cache = spring ? marxRollCache : pluckPcmCache
  const cacheKey = `${spec.kind}:${sr}:${zoneIndex}:${velTier}:${spec.pluckPos.toFixed(3)}:${hits.length}`
  const cached = originFrame ? undefined : cache.get(cacheKey)
  if (cached) return cached

  const os = 2
  const fs = sr * os
  const regPos = Math.max(0, Math.min(1, Math.log2(nominalHz / 55) / 5.2))
  const tierBright = velTier === 0 ? .84 : velTier === 1 ? 1.0 : 1.18

  let durSec: number
  if (spec.kind === 'marxophone') durSec = 7.45 + hits[hits.length - 1]
  else if (spec.kind === 'sitar') durSec = Math.max(3.8, Math.min(5.8, 5.6 - 1.7 * regPos))
  else if (spec.kind === 'lyre') durSec = Math.max(2.2, Math.min(4.4, 4.3 - 1.9 * regPos))
  else durSec = Math.max(1.25, Math.min(2.75, 2.7 - 1.35 * regPos)) // tar

  const N = Math.floor(sr * durSec) - originFrame
  const totalOs = N * os
  let pcm: Float32Array<ArrayBuffer>
  const fadeOutSamples = Math.min(Math.floor(sr * .08), Math.floor(N * .15))

  if (spec.kind === 'marxophone') {
    pcm = renderMarxophone(sr, nominalHz, N, spec.pluckPos, velTier, hits, originFrame)
  } else if (spec.kind === 'lyre') {
    pcm = renderLyre(sr, nominalHz, N, spec.pluckPos, velTier)
  } else if (spec.kind === 'tar') {
    pcm = new Float32Array(new ArrayBuffer(N * 4))
    // 波斯塔尔琴（Persian Tar）：双复弦 + 黄铜 Mezrab 脆击 + 羊皮共鸣膜（Poust）中低频弹性敲击瞬态
    const t60V = Math.max(.70, 1.85 - .95 * regPos)
    const t60H = Math.max(1.25, 3.05 - 1.50 * regPos)
    const dampV = Math.min(.26, (.065 + .095 * regPos) / tierBright)
    const dampH = Math.min(.34, (.115 + .125 * regPos) / tierBright)
    const strV = synthesizePluckedString(fs, nominalHz, totalOs, spec.pluckPos, t60V, dampV, Math.min(16500, 11800 * tierBright), 0x8d5f2a19 ^ (zoneIndex * 5113))
    const strH = synthesizePluckedString(fs, nominalHz, totalOs, Math.min(.23, spec.pluckPos + .038), t60H, dampH, Math.min(12000, 7400 * tierBright), 0x4c9e7b21 ^ (zoneIndex * 8191))

    let seed = (0x5e3a1f87 ^ (zoneIndex * 6311 + velTier * 179)) | 0
    let mezBp = 0, mezLow = 0, barkBp = 0, barkLow = 0, dcX = 0, dcY = 0
    const fMez = 2 * Math.sin(Math.PI * Math.min(sr * .40, 4200 + 1400 * regPos) / sr)
    const fBark = 2 * Math.sin(Math.PI * 1080 / sr)
    for (let n = 0; n < N; n++) {
      const i0 = n * os
      const t = n / sr
      const v = .5 * (strV[i0] + strV[i0 + 1])
      const h = .5 * (strH[i0] + strH[i0 + 1])
      const onset = t < .0010 ? .5 * (1 - Math.cos(Math.PI * (t / .0010))) : 1
      let mezrab = 0, skinPop = 0
      if (t < .014) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0
        const w = seed / 2147483648
        mezLow += fMez * mezBp
        mezBp += fMez * (w - mezLow - .62 * mezBp)
        mezrab = mezBp * Math.exp(-t / .0021) * (.28 * tierBright)
        // 羊皮共鸣膜（Poust）在拨击瞬间发出的 305 Hz 紧绷皮膜弹性鼓点
        skinPop = Math.sin(2 * Math.PI * (305 + 45 * Math.exp(-t / .004)) * t) * Math.exp(-t / .0055) * (.18 * tierBright)
      }
      const rawStr = .62 * v + .38 * h
      barkLow += fBark * barkBp
      barkBp += fBark * (rawStr - barkLow - .95 * barkBp)
      const sig = (rawStr + .34 * barkBp + mezrab + skinPop) * onset
      dcY = sig - dcX + .995 * dcY
      dcX = sig
      const tailFade = n >= N - fadeOutSamples ? (N - n) / fadeOutSamples : 1
      pcm[n] = dcY * tailFade
    }
  } else {
    pcm = new Float32Array(new ArrayBuffer(N * 4))
    // 印度西塔尔琴（Sitar）：Jawari 抛物面骨码主弦 + 水平余韵副弦 + 纯谐波 Taraf 共鸣弦群渐入闪烁
    const t60J = Math.max(2.6, 5.4 - 2.1 * regPos)
    const t60H = Math.max(3.2, 6.2 - 2.3 * regPos)
    const dampJ = Math.min(.20, (.042 + .068 * regPos) / tierBright)
    const dampH = Math.min(.26, (.075 + .090 * regPos) / tierBright)
    const strJ = synthesizeSitarJawariString(fs, nominalHz, totalOs, spec.pluckPos, t60J, dampJ, 0x2a7f9c51 ^ (zoneIndex * 7331), tierBright)
    const strH = synthesizePluckedString(fs, nominalHz, totalOs, Math.min(.22, spec.pluckPos + .04), t60H, dampH, 10500, 0x9b4e2d63 ^ (zoneIndex * 4679))

    // 纯谐波 Taraf 共鸣弦群（2x / 3x / 4x 严格整数倍泛音，兼容任何纯律/高限/微分音阶绝不打架）
    const taraf2 = nominalHz * 2 < sr * .42
      ? synthesizePluckedString(fs, nominalHz * 2, totalOs, .18, t60H * .78, .08, 12000, 0x13579bdf ^ (zoneIndex * 1993)) : null
    const taraf3 = nominalHz * 3 < sr * .42
      ? synthesizePluckedString(fs, nominalHz * 3, totalOs, .16, t60H * .68, .10, 12000, 0x2468ace0 ^ (zoneIndex * 2741)) : null
    const taraf4 = nominalHz * 4 < sr * .42
      ? synthesizePluckedString(fs, nominalHz * 4, totalOs, .15, t60H * .58, .12, 13000, 0x369cf258 ^ (zoneIndex * 3517)) : null

    let seed = (0x6c4a8e21 ^ (zoneIndex * 8831 + velTier * 211)) | 0
    let mizBp = 0, mizLow = 0, dcX = 0, dcY = 0
    const fMiz = 2 * Math.sin(Math.PI * Math.min(sr * .40, 4400 + 1200 * regPos) / sr)
    for (let n = 0; n < N; n++) {
      const i0 = n * os
      const t = n / sr
      const j = .5 * (strJ[i0] + strJ[i0 + 1])
      const h = .5 * (strH[i0] + strH[i0 + 1])
      // 共鸣弦群滞后 65ms 缓慢绽放，形成银色泛音光晕
      const tarafSwell = 1 - Math.exp(-t / .075)
      const t2 = taraf2 ? .5 * (taraf2[i0] + taraf2[i0 + 1]) : 0
      const t3 = taraf3 ? .5 * (taraf3[i0] + taraf3[i0 + 1]) : 0
      const t4 = taraf4 ? .5 * (taraf4[i0] + taraf4[i0 + 1]) : 0
      const tarafSum = (.22 * t2 + .18 * t3 + .12 * t4) * tarafSwell
      const onset = t < .0012 ? .5 * (1 - Math.cos(Math.PI * (t / .0012))) : 1
      let mizrab = 0
      if (t < .009) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0
        const w = seed / 2147483648
        mizLow += fMiz * mizBp
        mizBp += fMiz * (w - mizLow - .58 * mizBp)
        mizrab = mizBp * Math.exp(-t / .0020) * (.22 * tierBright)
      }
      const sig = (.68 * j + .32 * h + tarafSum + mizrab) * onset
      dcY = sig - dcX + .996 * dcY
      dcX = sig
      const tailFade = n >= N - fadeOutSamples ? (N - n) / fadeOutSamples : 1
      pcm[n] = dcY * tailFade
    }
  }

  // 连弹响度以首次击弦为准，避免短按因缺少后续回弹而被额外放大。
  const normStart = spec.kind === 'marxophone' && !spring ? Math.floor(sr * .015) : 0
  const normEnd = Math.min(N, Math.floor(sr * (spring ? .075 : spec.kind === 'marxophone' ? .26 : .22)))
  const reference = originFrame ? renderMarxophone(sr, nominalHz, normEnd, spec.pluckPos, velTier, [0]) : pcm
  let rmsCore = 0, maxAbs = 1e-5
  for (let i = 0; i < (spring ? normEnd : N); i++) {
    const a = Math.abs(reference[i])
    if (a > maxAbs) maxAbs = a
    if (i >= normStart && i < normEnd) rmsCore += a * a
  }
  rmsCore = Math.sqrt(rmsCore / Math.max(1, normEnd - normStart))
  const targetRms = spec.kind === 'marxophone' ? .26 : .27
  const gain = Math.min(targetRms / Math.max(1e-5, rmsCore), .88 / maxAbs)
  // 仅对连弹的极少数叠加峰值软限幅，不能让未来的峰值改变前一个分块的增益。
  for (let i = 0; i < N; i++) {
    const x = pcm[i] * gain
    pcm[i] = spring && Math.abs(x) > .86
      ? Math.sign(x) * (.86 + .02 * Math.tanh((Math.abs(x) - .86) / .02))
      : x
  }

  const sample: PluckWaveguideSample = { pcm, sampleRate: sr, nominalHz }
  if (originFrame) return { ...sample, originFrame }
  // 连弹的音长组合很多，限制额外缓存，淘汰后允许关联的 AudioBuffer 一起回收。
  if (spring && cache.size >= 16) cache.delete(cache.keys().next().value!)
  cache.set(cacheKey, sample)
  return sample
}

function pluckAudioBuffer(
  context: BaseAudioContext,
  frequency: number,
  velocity: number,
  spec: SynthPluckModelSpec,
  heldSec: number,
  elapsed: number
): { buffer: AudioBuffer; sample: PluckWaveguideSample; originSec: number } {
  // OfflineAudioContext 的长度只覆盖本次导出分块。多留少量采样供播放速率插值。
  const frames = 'length' in context && typeof context.length === 'number' ? context.length : 0
  const until = frames ? Math.min(heldSec, elapsed + frames / context.sampleRate + .01) : heldSec
  const sample = pluckSample(context.sampleRate, frequency, velocity, spec, until, frames ? elapsed : 0)
  let ctxMap = pluckAudioBufferCache.get(context)
  if (!ctxMap) { ctxMap = new WeakMap(); pluckAudioBufferCache.set(context, ctxMap) }
  let buffer = ctxMap.get(sample)
  if (!buffer) {
    buffer = context.createBuffer(1, sample.pcm.length, sample.sampleRate)
    buffer.getChannelData(0).set(sample.pcm)
    ctxMap.set(sample, buffer)
  }
  return { buffer, sample, originSec: (sample.originFrame ?? 0) / sample.sampleRate }
}

/** 各款世界拨弦乐器专属立体声琴体共鸣脉冲响应（齐特云杉箱 / 雪松龟甲里拉腔 / 波斯羊皮双瓢腔 / 印度葫芦共鸣腔）。 */
function pluckBodyImpulseBuffer(context: BaseAudioContext, kind: PluckInstrumentKind): AudioBuffer {
  let map = pluckBodyIrCache.get(context)
  if (!map) { map = new Map(); pluckBodyIrCache.set(context, map) }
  const cached = map.get(kind)
  if (cached) return cached
  const sr = context.sampleRate
  const irSec = kind === 'marxophone' ? .135 : kind === 'lyre' ? .088 : kind === 'sitar' ? .076 : .058
  const length = Math.max(64, Math.ceil(sr * irSec))
  const buffer = context.createBuffer(2, length, sr)

  const configs: Record<PluckInstrumentKind, {
    modes: ReadonlyArray<[number, number, number]>
    cutoffHz: number
    scale: number
    seedL: number
    seedR: number
  }> = {
    marxophone: {
      // 空心云杉齐特琴箱：亥姆霍兹腔体共鸣 + 面板木质共振 + 金属弦枕高频反射，营造真实箱体共鸣而非干电子延音。
      modes: [[218, .048, .30], [392, .040, .38], [685, .032, .36], [1120, .025, .32], [1740, .020, .28], [3180, .016, .24], [5620, .012, .20]],
      cutoffHz: 13500, scale: .42, seedL: 0x19283746, seedR: 0x64738291
    },
    lyre: {
      // 雪松木与龟甲温润共鸣腔：柔和低中频木质呼吸，高频温和滚降，杜绝金属刺耳反射。
      modes: [[182, .036, .30], [336, .030, .34], [610, .024, .26], [1040, .018, .18], [1760, .013, .10]],
      cutoffHz: 4100, scale: .46, seedL: 0x2b4d6f81, seedR: 0x816f4d2b
    },
    tar: {
      // 紧绷羊皮膜（Poust）285Hz/1080Hz 显著中频颗粒 + 双瓢桑木空腔 515Hz
      modes: [[285, .018, .32], [515, .020, .28], [1080, .015, .30], [2180, .011, .18], [3850, .008, .14]],
      cutoffHz: 6400, scale: .48, seedL: 0x5c3e1a97, seedR: 0x79a1e3c5
    },
    sitar: {
      // 印度葫芦共鸣腔（Tumba）深邃空灵的多重泛音峰
      modes: [[132, .034, .28], [258, .030, .30], [515, .026, .26], [1040, .022, .24], [2120, .018, .20], [3750, .014, .16]],
      cutoffHz: 7600, scale: .46, seedL: 0x4e7b2d93, seedR: 0x39d2b7e4
    }
  }
  const cfg = configs[kind]
  const tapsL: ReadonlyArray<[number, number]> = [
    [.0009, .34], [.0024, -.26], [.0045, .23], [.0074, -.18], [.0112, .15],
    [.0164, -.12], [.0232, .095], [.0320, -.068], [.0430, .045]
  ]
  const tapsR: ReadonlyArray<[number, number]> = [
    [.0013, .32], [.0031, -.25], [.0053, .21], [.0085, -.17], [.0128, .14],
    [.0182, -.11], [.0255, .088], [.0348, -.062], [.0460, .040]
  ]
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    const taps = ch === 0 ? tapsL : tapsR
    for (const [sec, amp] of taps) {
      const idx = Math.min(length - 1, Math.floor(sec * sr))
      data[idx] += amp
    }
    let seed = ch === 0 ? cfg.seedL : cfg.seedR
    const phaseShift = ch === 0 ? 0 : .72
    for (let i = 0; i < length; i++) {
      const t = i / sr
      let m = 0
      for (const [hz, tau, amp] of cfg.modes) {
        m += amp * Math.exp(-t / tau) * Math.sin(2 * Math.PI * hz * t + phaseShift)
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      const noise = (seed / 2147483648) * .055 * Math.exp(-t / .024)
      data[i] += m * .18 + noise
    }
    const a = 1 - Math.exp(-2 * Math.PI * cfg.cutoffHz / sr)
    let lp = 0
    for (let i = 0; i < length; i++) {
      lp += a * (data[i] - lp)
      data[i] = lp * cfg.scale
    }
  }
  map.set(kind, buffer)
  return buffer
}

/** 印度西塔尔/坦布拉（Jawari/Tanpura）持续 Drone 专用 44 阶梳状泛音波（严格 0 音分锁死纯律频率）。 */
function sitarDronePeriodicWave(context: BaseAudioContext, frequency: number): PeriodicWave {
  const maxH = Math.max(4, Math.min(48, Math.floor(context.sampleRate * .42 / Math.max(20, frequency))))
  const bucket = Math.round(Math.log2(Math.max(20, frequency)) * 12)
  const cache = waveCache(context)
  const key = `sitar-drone:${bucket}:${maxH}`
  const cached = cache.get(key)
  if (cached) return cached

  const real = new Float32Array(maxH + 1), imag = new Float32Array(maxH + 1)
  let sumSq = 0
  for (let h = 1; h <= maxH; h++) {
    const fH = h * frequency
    // 抛物面 Jawari 梳状泛音分布 + 葫芦双共振峰（1.1kHz / 2.9kHz）+ 自然滚降，泛音极丰沛且不刺耳
    const jawariComb = .55 + .45 * Math.abs(Math.sin(Math.PI * h * .145))
    const formant = .55
      + 1.05 * Math.exp(-.5 * ((fH - 1150) / 520) ** 2)
      + 1.15 * Math.exp(-.5 * ((fH - 2950) / 920) ** 2)
      + .65 * Math.exp(-.5 * ((fH - 5200) / 1400) ** 2)
    const rolloff = 1 / Math.sqrt(1 + (fH / 6400) ** 3.6)
    const amp = (jawariComb / Math.pow(h, .48)) * formant * rolloff
    sumSq += amp * amp
    const phase = .37 * h * (h - 1)
    real[h] = amp * Math.sin(phase)
    imag[h] = amp * Math.cos(phase)
  }
  const scale = .42 / Math.sqrt(Math.max(1e-6, sumSq) / 2)
  for (let h = 1; h <= maxH; h++) { real[h] *= scale; imag[h] *= scale }
  const wave = makePeriodicWave(context, real, imag, true)
  cache.set(key, wave)
  return wave
}

/** 计算固定频率声学共振峰包络（Meyer/Benade 木管双簧共振峰，直接在傅里叶域塑形，杜绝失真与酸味扫频）。 */
function acousticReedEnvelope(model: SynthReedModel, freqHz: number, lowReg: number): number {
  let gain = .26
  for (const band of model.spectralFormants) {
    const w = band.weight + (band.lowRegWeight ?? 0) * lowReg
    gain += w * Math.exp(-.5 * ((freqHz - band.centerHz) / band.widthHz) ** 2)
  }
  if (model.spectralNotch) {
    const n = model.spectralNotch
    gain *= 1 - n.depth * Math.exp(-.5 * ((freqHz - n.centerHz) / n.widthHz) ** 2)
  }
  // Benade 音孔辐射与湿苇片质量自然滚降：高于 rolloffHz 平滑衰减，彻底消除塑料高频毛刺
  const rolloffExp = model.bore === 'aulos' ? 4.0 : 4.2
  const rolloff = 1 / Math.sqrt(1 + (freqHz / model.rolloffHz) ** rolloffExp)
  return gain * rolloff
}

/** 生成木质管体核心波（低阶温润谐波）与双簧泛音主波（完整按声学共振峰塑形的相干谐波谱）。 */
function acousticReedWaves(
  context: BaseAudioContext,
  presetId: string,
  model: SynthReedModel,
  frequency: number
): { core: PeriodicWave; reed: PeriodicWave } {
  const nyquistHarmonic = Math.floor(context.sampleRate * .44 / Math.max(1, frequency))
  const maximum = Math.max(2, Math.min(104, nyquistHarmonic))
  // 按 1/12 八度分桶缓存，既精确贴合固定 Hz 共振峰又几乎零 CPU 开销
  const freqBucket = Math.round(Math.log2(Math.max(20, frequency)) * 12)
  const cache = waveCache(context)
  const coreKey = `areed-core:${presetId}:${freqBucket}:${maximum}`
  const reedKey = `areed-body:${presetId}:${freqBucket}:${maximum}`
  const cachedCore = cache.get(coreKey)
  const cachedReed = cache.get(reedKey)
  if (cachedCore && cachedReed) return { core: cachedCore, reed: cachedReed }

  const lowReg = Math.max(0, Math.min(1, (360 - frequency) / 260))
  const isAulos = model.bore === 'aulos'
  const coreReal = new Float32Array(4), coreImag = new Float32Array(4)
  const reedReal = new Float32Array(maximum + 1), reedImag = new Float32Array(maximum + 1)

  // 1) 木管基频核心：扎实深沉基频 + 圆柱管奇次木质暖度（偶次克制，贴近 Duduk/Aulos 圆柱木管底盘）
  coreImag[1] = 1.0 + (isAulos ? .40 : .25) * lowReg
  if (maximum >= 2) coreImag[2] = (isAulos ? .08 : .22) * acousticReedEnvelope(model, frequency * 2, lowReg) * .38
  if (maximum >= 3) coreImag[3] = (isAulos ? .34 : .18) * acousticReedEnvelope(model, frequency * 3, lowReg) * .42
  const coreRms = Math.sqrt((coreImag[1] ** 2 + coreImag[2] ** 2 + coreImag[3] ** 2) / 2)
  const coreScale = .64 / Math.max(1e-6, coreRms)
  for (let h = 1; h <= 3; h++) coreImag[h] *= coreScale

  // 2) 双簧上泛音体（h = 2..maximum）：按奇偶比 + 固定 Hz 木管共振峰直接塑形，平滑交替相位（温润真实、绝不炸耳）
  let reedSumSq = 0
  const decayExp = isAulos ? .58 : .70
  for (let h = 2; h <= maximum; h++) {
    const freqH = h * frequency
    const parity = h % 2 === 1 ? model.oddWeight : model.evenWeight
    const src = parity / Math.pow(h, decayExp)
    const amp = src * acousticReedEnvelope(model, freqH, lowReg)
    reedSumSq += amp * amp
    const sign = (h % 4 === 1 || h % 4 === 2) ? 1 : -1
    const phase = .085 * (h - 1)
    reedReal[h] = amp * sign * Math.sin(phase)
    reedImag[h] = amp * sign * Math.cos(phase)
  }
  const reedRms = Math.sqrt(Math.max(1e-6, reedSumSq) / 2)
  const targetReedRms = (.60 + .17 * lowReg) * Math.min(1, reedRms / .35)
  const reedScale = targetReedRms / Math.max(1e-6, reedRms)
  for (let h = 2; h <= maximum; h++) {
    reedReal[h] *= reedScale
    reedImag[h] *= reedScale
  }

  const core = makePeriodicWave(context, coreReal, coreImag, true)
  const reed = makePeriodicWave(context, reedReal, reedImag, true)
  cache.set(coreKey, core)
  cache.set(reedKey, reed)
  return { core, reed }
}

/** 52ms 立体声木质管体与近场空气反射脉冲响应（赋予真实物理乐器木质感与空间实体，零拖尾浑浊）。 */
function woodBodyImpulseBuffer(context: BaseAudioContext): AudioBuffer {
  const cached = woodBodyIrCache.get(context)
  if (cached) return cached
  const sr = context.sampleRate
  const length = Math.max(64, Math.ceil(sr * .054))
  const buffer = context.createBuffer(2, length, sr)
  const tapsL: ReadonlyArray<[number, number]> = [
    [.0009, .38], [.0021, -.26], [.0038, .24], [.0062, -.19], [.0095, .17],
    [.0134, -.13], [.0185, .11], [.0242, -.085], [.0315, .06], [.0405, -.038]
  ]
  const tapsR: ReadonlyArray<[number, number]> = [
    [.0013, .35], [.0027, -.25], [.0045, .22], [.0071, -.18], [.0108, .15],
    [.0151, -.12], [.0203, .10], [.0268, -.078], [.0340, .052], [.0430, -.032]
  ]
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    const taps = ch === 0 ? tapsL : tapsR
    let seed = ch === 0 ? 0x41c64e6d : 0x6b43a9b5
    for (const [sec, amp] of taps) {
      const idx = Math.min(length - 1, Math.floor(sec * sr))
      data[idx] += amp
    }
    // 叠加极细微木管漫反射底纹并做木质吸收低通（~2.6 kHz）
    for (let i = Math.floor(sr * .002); i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      const decay = Math.exp(-(i / sr) / .015)
      data[i] += (seed / 2147483648) * .032 * decay
    }
    let lp = 0
    const alpha = Math.min(.55, 2 * Math.PI * 2600 / sr)
    for (let i = 0; i < length; i++) {
      lp += alpha * (data[i] - lp)
      data[i] = lp * .85
    }
  }
  woodBodyIrCache.set(context, buffer)
  return buffer
}

/** 确定性 2 秒无缝循环的细微气声噪声，用于管乐长音的真实空气感。 */
function continuousAirNoiseBuffer(context: BaseAudioContext): AudioBuffer {
  const cached = continuousAirNoiseCache.get(context)
  if (cached) return cached
  const length = Math.ceil(context.sampleRate * 2)
  const buffer = context.createBuffer(1, length, context.sampleRate)
  const data = buffer.getChannelData(0)
  let seed = 0x2c91f4a3, b0 = 0, b1 = 0, b2 = 0
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const white = seed / 2147483648
    b0 = .996 * b0 + white * .031
    b1 = .982 * b1 + white * .034
    b2 = .940 * b2 + white * .052
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * .28) * 1.25))
  }
  continuousAirNoiseCache.set(context, buffer)
  return buffer
}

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
  elapsed = 0,
  articulation?: SynthArticulation
): ScheduledSynthVoice {
  const preset = synthPreset(presetId)
  const sources: AudioScheduledSourceNode[] = []
  const nodes: AudioNode[] = []
  if (preset.silent) return { sources, nodes }

  const supportsLegato = preset.sustain >= .35 && !preset.harpsichordModel && !preset.pluckModel
  const isLegatoIn = Boolean(supportsLegato && articulation?.legatoIn)
  const isLegatoOut = Boolean(supportsLegato && articulation?.legatoOut)
  const isSamePitchIn = isLegatoIn && articulation?.samePitchElapsedSec !== undefined
  const isSamePitchOut = isLegatoOut && Boolean(articulation?.samePitchOut)
  const slurElapsed = isLegatoIn ? (articulation?.slurElapsedSec ?? 0) : 0
  const phaseCarrySec = isSamePitchIn ? (articulation?.samePitchElapsedSec ?? 0) : 0
  const phraseSteps = supportsLegato && articulation?.phraseSteps && articulation.phraseSteps.length > 1
    ? articulation.phraseSteps
    : undefined

  // 若启用单管连续连奏乐句，计算任意时间点上的当前步骤（支持离线分块 elapsed > 0 中途续接）
  const activeStepAt = (tSec: number): SynthPhraseStep | undefined => {
    if (!phraseSteps) return undefined
    let current = phraseSteps[0]
    for (let i = 1; i < phraseSteps.length; i++) {
      if (phraseSteps[i].offsetSec <= tSec + 1e-6) current = phraseSteps[i]
      else break
    }
    return current
  }
  const initialStep = activeStepAt(elapsed)
  const initialFreq = initialStep?.frequency ?? frequency
  const initialVel = initialStep?.velocity ?? velocity
  const gainFor = (vel: number, freq: number): number =>
    Math.max(.0001, Math.min(1.25, vel) * preset.level * perceivedLevelCompensation(freq))

  const envelope = context.createGain()
  const peak = gainFor(initialVel, initialFreq)
  const originalRelease = Math.max(.005, duration)
  const freeRing = preset.pluckModel?.kind === 'marxophone'
  const releaseAt = at + originalRelease
  const sustainPeak = peak * preset.sustain

  const LEGATO_IN_SEC = .020
  const legatoHoldSec = isLegatoOut ? (isSamePitchOut ? 0 : .005) : 0
  const detachedReleaseSec = (!isLegatoOut && supportsLegato && articulation?.gapAfterSec !== undefined)
    ? Math.max(.016, Math.min(preset.release, articulation.gapAfterSec * .72))
    : preset.release
  const effectiveReleaseSec = isLegatoOut ? (isSamePitchOut ? LEGATO_IN_SEC : .022) : detachedReleaseSec

  const firstStepSpan = phraseSteps ? Math.max(.005, phraseSteps[0].durationSec) : originalRelease
  const attackDuration = isLegatoIn
    ? Math.min(LEGATO_IN_SEC, Math.max(.001, firstStepSpan * .5))
    : Math.min(preset.attack, Math.max(.001, firstStepSpan))
  const attackEnd = at + attackDuration
  const attackTarget = isLegatoIn ? Math.max(.0001, sustainPeak) : peak
  const decayDuration = isLegatoIn ? 0 : Math.min(preset.decay, Math.max(0, firstStepSpan - attackDuration))
  const decayEnd = attackEnd + decayDuration

  const finalStep = phraseSteps ? phraseSteps[phraseSteps.length - 1] : undefined
  const finalSustainPeak = finalStep ? gainFor(finalStep.velocity, finalStep.frequency) * preset.sustain : sustainPeak
  const releaseValue = phraseSteps
    ? finalSustainPeak
    : isLegatoIn
      ? (duration <= attackDuration
        ? attackTarget * Math.max(.05, duration / Math.max(.001, attackDuration))
        : sustainPeak)
      : (duration <= preset.attack
        ? peak * Math.max(.05, duration / Math.max(.001, preset.attack))
        : duration < preset.attack + preset.decay
          ? peak + (sustainPeak - peak) * ((duration - preset.attack) / Math.max(.001, preset.decay))
          : sustainPeak)
  const end = at + originalRelease + legatoHoldSec + effectiveReleaseSec - elapsed
  const stopAt = Math.max(at, end + .06)

  if (elapsed === 0) {
    envelope.gain.setValueAtTime(.0001, at)
    envelope.gain.linearRampToValueAtTime(attackTarget, attackEnd)
    if (decayDuration > 0) envelope.gain.exponentialRampToValueAtTime(Math.max(.0001, sustainPeak), decayEnd)
  } else if (freeRing || elapsed <= originalRelease) {
    envelope.gain.setValueAtTime(Math.max(.0001, sustainPeak), at)
  } else if (isLegatoOut) {
    const fadeElapsed = elapsed - (originalRelease + legatoHoldSec)
    const linProgress = Math.min(1, Math.max(0, fadeElapsed / Math.max(.001, effectiveReleaseSec)))
    const curLevel = Math.max(.0001, releaseValue * (1 - linProgress))
    envelope.gain.setValueAtTime(curLevel, at)
  } else {
    const releaseProgress = Math.min(1, Math.max(0, (elapsed - originalRelease) / Math.max(.001, effectiveReleaseSec)))
    const level = Math.max(.0001, releaseValue)
    envelope.gain.setValueAtTime(level * (.0001 / level) ** releaseProgress, at)
  }
  // 单管连续乐句内，在每个后续音符边界平滑跟随新音符力度（绝不归零断气）
  if (phraseSteps) {
    let prevLevel = Math.max(.0001, sustainPeak)
    for (let i = 1; i < phraseSteps.length; i++) {
      const step = phraseSteps[i]
      if (step.offsetSec <= elapsed + 1e-6) {
        prevLevel = Math.max(.0001, gainFor(step.velocity, step.frequency) * preset.sustain)
        continue
      }
      const stepAt = at + (step.offsetSec - elapsed)
      const nextLevel = Math.max(.0001, gainFor(step.velocity, step.frequency) * preset.sustain)
      const glide = Math.min(.018, Math.max(.004, step.durationSec * .35))
      envelope.gain.setValueAtTime(prevLevel, stepAt)
      if (Math.abs(nextLevel - prevLevel) > 1e-5) envelope.gain.linearRampToValueAtTime(nextLevel, stepAt + glide)
      prevLevel = nextLevel
    }
  }
  if (elapsed <= originalRelease) {
    envelope.gain.setValueAtTime(Math.max(.0001, releaseValue), releaseAt - elapsed)
  }
  if (legatoHoldSec > 0 && elapsed <= originalRelease + legatoHoldSec) {
    envelope.gain.setValueAtTime(Math.max(.0001, releaseValue), at + Math.max(0, originalRelease + legatoHoldSec - elapsed))
  }
  if (end > at && !freeRing) {
    if (isLegatoOut) envelope.gain.linearRampToValueAtTime(.0001, end)
    else envelope.gain.exponentialRampToValueAtTime(.0001, end)
  }
  nodes.push(envelope)

  // 辅助函数：把连续乐句的音高变化（~15ms 指法换音）绑定到任意频率/速率 AudioParam
  const schedulePhrasePitch = (param: AudioParam, toValue: (hz: number) => number) => {
    const startVal = Math.max(1e-4, toValue(initialFreq))
    param.setValueAtTime(startVal, at)
    if (!phraseSteps) return
    let prevVal = startVal
    for (let i = 1; i < phraseSteps.length; i++) {
      const step = phraseSteps[i]
      if (step.offsetSec <= elapsed + 1e-6) {
        prevVal = Math.max(1e-4, toValue(step.frequency))
        continue
      }
      const stepAt = at + (step.offsetSec - elapsed)
      const nextVal = Math.max(1e-4, toValue(step.frequency))
      const glide = Math.min(.015, Math.max(.003, step.durationSec * .28))
      param.setValueAtTime(prevVal, stepAt)
      if (Math.abs(nextVal - prevVal) / Math.max(1e-4, prevVal) > 1e-5) {
        param.exponentialRampToValueAtTime(nextVal, stepAt + glide)
      }
      prevVal = nextVal
    }
  }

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
      if (elapsed === 0 && !isLegatoIn) {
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
  } else if (preset.formantLfo && filters[0] && !preset.reedModel) {
    lfoTargets.push(filters[0].frequency)
  }

  // 慢速共振峰/低通呼吸 LFO（只动音色不动音高，可选起音延迟淡入，连奏乐句内自然延续）
  if (preset.formantLfo && lfoTargets.length) {
    const { rateHz, depthHz, delay = 0, ramp = 0 } = preset.formantLfo
    const modElapsed = elapsed + slurElapsed
    if (delay <= 0 || slurElapsed + originalRelease + effectiveReleaseSec > delay) {
      const lfo = context.createOscillator()
      const lfoGain = context.createGain()
      lfo.type = 'sine'
      lfo.frequency.value = rateHz
      if (modElapsed > 0) lfo.setPeriodicWave(resumePeriodicWave(context, rateHz, modElapsed))
      if (delay > 0 || ramp > 0) {
        const fStart = at + Math.max(0, delay - modElapsed)
        const fFull = at + Math.max(0, delay + ramp - modElapsed)
        if (modElapsed >= delay + ramp) {
          lfoGain.gain.setValueAtTime(depthHz, at)
        } else if (modElapsed > delay) {
          const progress = (modElapsed - delay) / Math.max(.01, ramp)
          lfoGain.gain.setValueAtTime(depthHz * progress, at)
          lfoGain.gain.linearRampToValueAtTime(depthHz, fFull)
        } else {
          lfoGain.gain.setValueAtTime(0, at)
          lfoGain.gain.setValueAtTime(0, fStart)
          lfoGain.gain.linearRampToValueAtTime(depthHz, fFull)
        }
      } else {
        lfoGain.gain.value = depthHz
      }
      lfo.connect(lfoGain)
      for (const target of lfoTargets) lfoGain.connect(target)
      lfo.start(at); lfo.stop(stopAt)
      sources.push(lfo); nodes.push(lfoGain)
    }
  }

  // 可选起音气声/擦弦/拨弦瞬态噪声（仅在非连奏的断奏/句首起音时触发）
  if (preset.transient && !isLegatoIn && elapsed === 0 && velocity > .02) {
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
  const periodicWave = additivePeriodicWave(context, preset, initialFreq)
  if (periodicWave) {
    const oscillator = context.createOscillator()
    const oscElapsed = elapsed + phaseCarrySec
    oscillator.setPeriodicWave(oscElapsed > 0 ? resumePeriodicWave(context, initialFreq, oscElapsed, periodicWave) : periodicWave)
    oscillator.frequency.value = initialFreq
    if (phraseSteps) schedulePhrasePitch(oscillator.frequency, hz => hz)
    oscillator.connect(voiceInput)
    oscillator.start(at); oscillator.stop(stopAt)
    sources.push(oscillator)
    return { sources, nodes }
  }

  // Välimäki et al. (2004) 双偏振数字波导弦 + 云杉共鸣板立体声卷积羽管键琴引擎
  if (preset.harpsichordModel) {
    const hSpec = preset.harpsichordModel
    const { buffer, sample } = harpsichordAudioBuffer(context, frequency, velocity, hSpec)
    const rate = frequency / sample.nominalHz
    const startOffset = Math.max(0, elapsed * rate)
    const bufDuration = buffer.length / Math.max(1, buffer.sampleRate)
    if (startOffset >= bufDuration - .001) return { sources, nodes }

    // 1) 云杉共鸣板立体声卷积 + 干声直通母线
    const bodyMix = context.createGain()
    const dryGain = context.createGain()
    dryGain.gain.value = .74
    bodyMix.connect(dryGain); dryGain.connect(voiceInput)
    nodes.push(bodyMix, dryGain)

    if (hSpec.soundboardWet > 0) {
      const conv = context.createConvolver()
      conv.normalize = false
      conv.buffer = harpsichordBodyImpulseBuffer(context)
      const wetGain = context.createGain()
      wetGain.gain.value = hSpec.soundboardWet
      bodyMix.connect(conv); conv.connect(wetGain); wetGain.connect(voiceInput)
      nodes.push(conv, wetGain)
    }

    // 2) 力度响应银亮搁架（轻触温润如古琴，强击金属泛音清越）
    const sheen = context.createBiquadFilter()
    sheen.type = 'highshelf'
    sheen.frequency.value = clampFreq(context, 2800, 1200)
    sheen.gain.value = (Math.min(1.15, Math.max(.2, velocity)) - .68) * 4.5
    sheen.connect(bodyMix)
    nodes.push(sheen)

    // 3) 物理拨弦波导缓冲源（精确按 frequency / nominalHz 校准到 0.000 音分，松键由包络 68ms 止音毡干脆止音）
    const src = context.createBufferSource()
    src.buffer = buffer
    src.playbackRate.value = rate
    src.connect(sheen)
    const remainingBufSec = Math.max(.005, (bufDuration - startOffset) / Math.max(.1, rate))
    src.start(at, startOffset)
    src.stop(Math.min(stopAt, at + remainingBufSec + .02))
    sources.push(src)
    return { sources, nodes }
  }

  // 物理建模世界拨弦引擎（Marxophone 弹簧连弹齐特琴 / 古希腊里拉琴 / 波斯塔尔琴 / 印度西塔尔琴 Jawari + Drone）
  if (preset.pluckModel) {
    const pSpec = preset.pluckModel
    const { buffer, sample, originSec } = pluckAudioBuffer(context, frequency, velocity, pSpec, originalRelease, elapsed)
    const rate = frequency / sample.nominalHz
    const startOffset = Math.max(0, elapsed * rate - originSec)
    const bufDuration = buffer.length / Math.max(1, buffer.sampleRate)

    // 1) 专属立体声琴体共鸣 IR + 干声直通母线
    const bodyMix = context.createGain()
    const dryGain = context.createGain()
    dryGain.gain.value = pSpec.kind === 'marxophone' ? .56 : pSpec.kind === 'lyre' ? .64 : pSpec.kind === 'sitar' ? .72 : .74
    bodyMix.connect(dryGain); dryGain.connect(voiceInput)
    nodes.push(bodyMix, dryGain)

    if (pSpec.bodyWet > 0) {
      const conv = context.createConvolver()
      conv.normalize = false
      conv.buffer = pluckBodyImpulseBuffer(context, pSpec.kind)
      const wetGain = context.createGain()
      wetGain.gain.value = pSpec.bodyWet
      bodyMix.connect(conv); conv.connect(wetGain); wetGain.connect(voiceInput)
      nodes.push(conv, wetGain)
    }

    // 2) 各乐器专属明暗光泽与力度塑形
    const sheen = context.createBiquadFilter()
    sheen.type = 'highshelf'
    sheen.frequency.value = clampFreq(context, pSpec.kind === 'marxophone' ? 2800 : pSpec.kind === 'lyre' ? 2600 : pSpec.kind === 'tar' ? 2600 : 2400, 1200)
    const baseTilt = pSpec.kind === 'marxophone' ? 3.2 : pSpec.kind === 'lyre' ? -1.8 : pSpec.kind === 'sitar' ? 1.6 : .8
    sheen.gain.value = baseTilt + (Math.min(1.15, Math.max(.2, velocity)) - .65) * (pSpec.kind === 'lyre' ? 2.6 : 4.2)
    sheen.connect(bodyMix)
    nodes.push(sheen)

    // 3) 物理波导拨弦主源（严格 0 音分校准）
    // 弹簧击弦已按实际松键时间积分，分块续播直接读取同一条相位连续的波形。
    if (startOffset < bufDuration - .001) {
      const src = context.createBufferSource()
      src.buffer = buffer
      src.playbackRate.value = rate
      src.connect(sheen)
      const remainingBufSec = Math.max(.005, (bufDuration - startOffset) / Math.max(.1, rate))
      src.start(at, startOffset)
      src.stop(Math.min(stopAt, at + remainingBufSec + .02))
      sources.push(src)
    }

    // 4) Sitar 专属：长按时自动绽放的活态 Jawari / Tanpura 泛音持续 Drone 层（严格 0 音分锁死，绝不跑音）
    if (pSpec.kind === 'sitar' && (pSpec.droneLevel ?? 0) > 0 && originalRelease > .45) {
      const droneWave = sitarDronePeriodicWave(context, frequency)
      const droneOsc = context.createOscillator()
      droneOsc.setPeriodicWave(elapsed > 0 ? resumePeriodicWave(context, frequency, elapsed, droneWave) : droneWave)
      droneOsc.frequency.value = frequency

      // 两个固定中心频点的宽频葫芦共振峰（仅调制增益不扫频，产生 Tanpura 般的流动泛音呼吸）
      const shimmerPeak = context.createBiquadFilter()
      shimmerPeak.type = 'peaking'
      shimmerPeak.frequency.value = clampFreq(context, 2350, 900)
      shimmerPeak.Q.value = .85
      shimmerPeak.gain.value = 1.5

      const droneGain = context.createGain()
      const droneTarget = (pSpec.droneLevel ?? .36) * (.75 + .35 * Math.min(1.1, velocity))
      const swellStart = .32
      const swellFull = 1.75
      if (elapsed >= swellFull) {
        droneGain.gain.setValueAtTime(droneTarget, at)
      } else if (elapsed > swellStart) {
        const p = (elapsed - swellStart) / (swellFull - swellStart)
        droneGain.gain.setValueAtTime(Math.max(.0001, droneTarget * p), at)
        droneGain.gain.linearRampToValueAtTime(droneTarget, at + (swellFull - elapsed))
      } else {
        droneGain.gain.setValueAtTime(.0001, at)
        droneGain.gain.setValueAtTime(.0001, at + (swellStart - elapsed))
        droneGain.gain.linearRampToValueAtTime(droneTarget, at + (swellFull - elapsed))
      }

      const breatheAmp = context.createGain()
      breatheAmp.gain.value = 1

      // 慢速有机双 LFO：轻柔呼吸泛音光泽与响度，赋予无限延展的印度 Drone 生命力
      const lfoA = context.createOscillator()
      lfoA.type = 'sine'
      lfoA.frequency.value = .29
      if (elapsed > 0) lfoA.setPeriodicWave(resumePeriodicWave(context, .29, elapsed))
      const lfoAGain = context.createGain()
      lfoAGain.gain.value = 3.8
      lfoA.connect(lfoAGain); lfoAGain.connect(shimmerPeak.gain)

      const lfoB = context.createOscillator()
      lfoB.type = 'sine'
      lfoB.frequency.value = .47
      if (elapsed > 0) lfoB.setPeriodicWave(resumePeriodicWave(context, .47, elapsed))
      const lfoBGain = context.createGain()
      lfoBGain.gain.value = .14
      lfoB.connect(lfoBGain); lfoBGain.connect(breatheAmp.gain)

      droneOsc.connect(shimmerPeak)
      shimmerPeak.connect(breatheAmp)
      breatheAmp.connect(droneGain)
      droneGain.connect(bodyMix)

      droneOsc.start(at); droneOsc.stop(stopAt)
      lfoA.start(at); lfoA.stop(stopAt)
      lfoB.start(at); lfoB.stop(stopAt)
      sources.push(droneOsc, lfoA, lfoB)
      nodes.push(shimmerPeak, breatheAmp, droneGain, lfoAGain, lfoBGain)
    }

    return { sources, nodes }
  }

  // Polychronopoulos et al. (2021, IEEE Access 10.1109/ACCESS.2021.3095720) 耦合双簧激励器 + 1D 圆柱音孔数字波导引擎
  if (preset.aulosWaveguide) {
    const wgSpec = preset.aulosWaveguide
    const { buffer, sample } = aulosAudioBuffer(context, frequency, velocity, wgSpec)
    const rate = initialFreq / sample.exactLoopHz

    // 1) 52ms 立体声木质管体与近场空气反射母线
    const bodyMix = context.createGain()
    const dryGain = context.createGain()
    dryGain.gain.value = .82
    bodyMix.connect(dryGain); dryGain.connect(voiceInput)
    nodes.push(bodyMix, dryGain)

    if (wgSpec.woodBodyWet > 0) {
      const conv = context.createConvolver()
      conv.normalize = false
      conv.buffer = woodBodyImpulseBuffer(context)
      const wetGain = context.createGain()
      wetGain.gain.value = wgSpec.woodBodyWet
      bodyMix.connect(conv); conv.connect(wetGain); wetGain.connect(voiceInput)
      nodes.push(conv, wetGain)
    }

    // 2) 宽频固定中心苇片呼吸滤波器（Q=0.75，绝不扫频，仅配合腹式气震微调高频簧片明暗与音量呼吸）
    const presenceFilter = context.createBiquadFilter()
    presenceFilter.type = 'peaking'
    presenceFilter.frequency.value = clampFreq(context, 2380, 1200)
    presenceFilter.Q.value = .75
    presenceFilter.gain.value = (Math.min(1.1, Math.max(.2, initialVel)) - .65) * 3.2
    const breathAmp = context.createGain()
    breathAmp.gain.value = 1
    presenceFilter.connect(breathAmp)
    breathAmp.connect(bodyMix)
    nodes.push(presenceFilter, breathAmp)

    // 3) 时域波导音源（单管连续连奏乐句直接在同一波导上平滑切指变音高，不断气、无切音缝隙）
    const wgSource = context.createBufferSource()
    wgSource.buffer = buffer
    wgSource.loop = true
    wgSource.loopStart = sample.loopStartSec
    wgSource.loopEnd = sample.loopEndSec
    wgSource.playbackRate.value = rate
    if (phraseSteps) schedulePhrasePitch(wgSource.playbackRate, hz => hz / sample.exactLoopHz)
    wgSource.connect(presenceFilter)
    const bufElapsed = Math.max(0, elapsed * rate)
    const loopSpan = Math.max(1e-4, sample.loopEndSec - sample.loopStartSec)
    let startOffset: number
    if (isLegatoIn) {
      const rawLoopPhase = isSamePitchIn
        ? ((phaseCarrySec + elapsed) * rate - (articulation?.samePitchFromAttack ? sample.loopStartSec : 0))
        : bufElapsed
      startOffset = sample.loopStartSec + (((rawLoopPhase % loopSpan) + loopSpan) % loopSpan)
    } else {
      startOffset = bufElapsed < sample.loopEndSec
        ? bufElapsed
        : sample.loopStartSec + ((bufElapsed - sample.loopStartSec) % loopSpan)
    }
    wgSource.start(at, startOffset)
    wgSource.stop(stopAt)
    sources.push(wgSource)

    // 4) 延迟渐入腹式长音气震（连奏乐句内连续呼吸，断奏间隔后重新归零稳固起音）
    const vib = wgSpec.breathVibrato
    const vibElapsed = elapsed + slurElapsed
    if (slurElapsed + originalRelease + effectiveReleaseSec > vib.delay) {
      const vibOsc = context.createOscillator()
      vibOsc.type = 'sine'
      vibOsc.frequency.value = vib.rateHz
      if (vibElapsed > 0) vibOsc.setPeriodicWave(resumePeriodicWave(context, vib.rateHz, vibElapsed))

      const scheduleRamp = (param: AudioParam, target: number) => {
        const vStart = at + Math.max(0, vib.delay - vibElapsed)
        const vFull = at + Math.max(0, vib.delay + vib.ramp - vibElapsed)
        if (vibElapsed >= vib.delay + vib.ramp) {
          param.setValueAtTime(target, at)
        } else if (vibElapsed > vib.delay) {
          const progress = (vibElapsed - vib.delay) / Math.max(.01, vib.ramp)
          param.setValueAtTime(target * progress, at)
          param.linearRampToValueAtTime(target, vFull)
        } else {
          param.setValueAtTime(0, at)
          param.setValueAtTime(0, vStart)
          param.linearRampToValueAtTime(target, vFull)
        }
      }

      const ampVib = context.createGain()
      scheduleRamp(ampVib.gain, vib.ampDepth)
      vibOsc.connect(ampVib); ampVib.connect(breathAmp.gain)
      nodes.push(ampVib)

      const presVib = context.createGain()
      scheduleRamp(presVib.gain, vib.presenceDb)
      vibOsc.connect(presVib); presVib.connect(presenceFilter.gain)
      nodes.push(presVib)

      vibOsc.start(at); vibOsc.stop(stopAt)
      sources.push(vibOsc)
    }

    return { sources, nodes }
  }

  // 声学频谱塑形 + 木质腔体卷积双簧引擎（Oboe：无失真、无酸味扫频、严格 0 音分锁音）
  if (preset.reedModel) {
    const model = preset.reedModel
    const { core: coreWave, reed: reedWave } = acousticReedWaves(context, preset.id, model, frequency)
    const velNorm = Math.max(.15, Math.min(1.15, velocity))
    const lowReg = Math.max(0, Math.min(1, (360 - frequency) / 260))
    const oscElapsed = elapsed + phaseCarrySec

    // 1) 木质管体与近场声学反射母线（52ms 立体声木管腔体卷积 + 干声直通，赋予实体木管温度）
    const bodyMix = context.createGain()
    const dryGain = context.createGain()
    dryGain.gain.value = .82
    bodyMix.connect(dryGain); dryGain.connect(voiceInput)
    nodes.push(bodyMix, dryGain)

    if (model.woodBodyWet > 0) {
      const conv = context.createConvolver()
      conv.normalize = false
      conv.buffer = woodBodyImpulseBuffer(context)
      const wetGain = context.createGain()
      wetGain.gain.value = model.woodBodyWet
      bodyMix.connect(conv); conv.connect(wetGain); wetGain.connect(voiceInput)
      nodes.push(conv, wetGain)
    }

    // 2) 木管基频核心层（严格单频锁死纯律 Hz，低音区偏 Duduk 浑厚底盘，迅速起声）
    const coreGain = context.createGain()
    const baseCoreGain = model.coreGain * (1 + (model.lowCoreBoost ?? 0) * lowReg)
    coreGain.gain.setValueAtTime(baseCoreGain, at)
    coreGain.connect(bodyMix)
    const coreOsc = context.createOscillator()
    coreOsc.setPeriodicWave(oscElapsed > 0 ? resumePeriodicWave(context, initialFreq, oscElapsed, coreWave) : coreWave)
    coreOsc.frequency.value = initialFreq
    if (phraseSteps) schedulePhrasePitch(coreOsc.frequency, hz => hz)
    coreOsc.connect(coreGain)
    coreOsc.start(at); coreOsc.stop(stopAt)
    sources.push(coreOsc); nodes.push(coreGain)

    // 3) 双簧上泛音层（连奏时双簧已处于振动开启态，跳过 reedBloomSeconds）
    const reedGain = context.createGain()
    const baseReedGain = model.reedGain * (.56 + .52 * velNorm)
    const bloomStart = baseReedGain * .32
    const bloomSec = isLegatoIn ? 0 : Math.min(model.reedBloomSeconds, originalRelease * .65)
    if (bloomSec <= 0 || elapsed >= bloomSec) {
      reedGain.gain.setValueAtTime(baseReedGain, at)
    } else if (elapsed === 0) {
      reedGain.gain.setValueAtTime(bloomStart, at)
      reedGain.gain.linearRampToValueAtTime(baseReedGain, at + bloomSec)
    } else {
      reedGain.gain.setValueAtTime(bloomStart + (baseReedGain - bloomStart) * (elapsed / bloomSec), at)
      reedGain.gain.linearRampToValueAtTime(baseReedGain, at + (bloomSec - elapsed))
    }
    reedGain.connect(bodyMix)
    const reedOsc = context.createOscillator()
    reedOsc.setPeriodicWave(oscElapsed > 0 ? resumePeriodicWave(context, initialFreq, oscElapsed, reedWave) : reedWave)
    reedOsc.frequency.value = initialFreq
    if (phraseSteps) schedulePhrasePitch(reedOsc.frequency, hz => hz)
    reedOsc.connect(reedGain)
    reedOsc.start(at); reedOsc.stop(stopAt)
    sources.push(reedOsc); nodes.push(reedGain)

    // 4) 细微管内吹气空气感（贴合管体主共振峰频段，温润不发嘶）
    let airGain: GainNode | null = null
    const baseAirGain = model.airNoiseGain * (.7 + .4 * velNorm)
    if (model.airNoiseGain > 0) {
      const airSrc = context.createBufferSource()
      airSrc.buffer = continuousAirNoiseBuffer(context)
      airSrc.loop = true
      const airBp = context.createBiquadFilter()
      airBp.type = 'bandpass'
      airBp.frequency.value = clampFreq(context, model.airNoiseFreq, 800)
      airBp.Q.value = 1.15
      airGain = context.createGain()
      airGain.gain.setValueAtTime(baseAirGain, at)
      airSrc.connect(airBp); airBp.connect(airGain); airGain.connect(bodyMix)
      const airOffset = (elapsed + slurElapsed) > 0 ? (elapsed + slurElapsed) % airSrc.buffer.duration : 0
      airSrc.start(at, airOffset); airSrc.stop(stopAt)
      sources.push(airSrc); nodes.push(airBp, airGain)
    }

    // 5) 长音腹式气震（连奏乐句内自然连续呼吸，断奏间隔后重新归零）
    const vib = model.breathVibrato
    const vibElapsed = elapsed + slurElapsed
    if (slurElapsed + originalRelease + effectiveReleaseSec > vib.delay) {
      const vibOsc = context.createOscillator()
      vibOsc.type = 'sine'
      vibOsc.frequency.value = vib.rateHz
      if (vibElapsed > 0) vibOsc.setPeriodicWave(resumePeriodicWave(context, vib.rateHz, vibElapsed))

      const scheduleRamp = (param: AudioParam, target: number) => {
        const vStart = at + Math.max(0, vib.delay - vibElapsed)
        const vFull = at + Math.max(0, vib.delay + vib.ramp - vibElapsed)
        if (vibElapsed >= vib.delay + vib.ramp) {
          param.setValueAtTime(target, at)
        } else if (vibElapsed > vib.delay) {
          const progress = (vibElapsed - vib.delay) / Math.max(.01, vib.ramp)
          param.setValueAtTime(target * progress, at)
          param.linearRampToValueAtTime(target, vFull)
        } else {
          param.setValueAtTime(0, at)
          param.setValueAtTime(0, vStart)
          param.linearRampToValueAtTime(target, vFull)
        }
      }

      const reedVibGain = context.createGain()
      scheduleRamp(reedVibGain.gain, baseReedGain * vib.reedDepth)
      vibOsc.connect(reedVibGain); reedVibGain.connect(reedGain.gain)
      nodes.push(reedVibGain)

      const coreVibGain = context.createGain()
      scheduleRamp(coreVibGain.gain, baseCoreGain * vib.coreDepth)
      vibOsc.connect(coreVibGain); coreVibGain.connect(coreGain.gain)
      nodes.push(coreVibGain)

      if (airGain) {
        const airVibGain = context.createGain()
        scheduleRamp(airVibGain.gain, baseAirGain * .35)
        vibOsc.connect(airVibGain); airVibGain.connect(airGain.gain)
        nodes.push(airVibGain)
      }

      vibOsc.start(at); vibOsc.stop(stopAt)
      sources.push(vibOsc)
    }

    return { sources, nodes }
  }

  // 可选延迟柔和音量呼吸（仅调制增益，绝不触碰音高/detune，连奏乐句内连续）
  let layerBus: AudioNode = voiceInput
  if (preset.breath && slurElapsed + originalRelease + effectiveReleaseSec > preset.breath.delay) {
    const breathElapsed = elapsed + slurElapsed
    const breathAmp = context.createGain()
    breathAmp.gain.value = 1
    const breathOsc = context.createOscillator()
    const breathDepth = context.createGain()
    breathOsc.type = 'sine'
    breathOsc.frequency.value = preset.breath.rateHz
    if (breathElapsed > 0) breathOsc.setPeriodicWave(resumePeriodicWave(context, preset.breath.rateHz, breathElapsed))
    const bStart = at + Math.max(0, preset.breath.delay - breathElapsed)
    const bFull = at + Math.max(0, preset.breath.delay + preset.breath.ramp - breathElapsed)
    if (breathElapsed >= preset.breath.delay + preset.breath.ramp) {
      breathDepth.gain.setValueAtTime(preset.breath.depthGain, at)
    } else if (breathElapsed > preset.breath.delay) {
      const ratio = (breathElapsed - preset.breath.delay) / Math.max(.01, preset.breath.ramp)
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
  const fmElapsedTotal = elapsed + phaseCarrySec
  if (preset.fm && initialFreq * preset.fm.ratio < context.sampleRate * .46) {
    const mod = context.createOscillator()
    const modFreq = initialFreq * preset.fm.ratio
    mod.type = preset.fm.waveform ?? 'sine'
    mod.frequency.value = modFreq
    if (phraseSteps) schedulePhrasePitch(mod.frequency, hz => Math.min(context.sampleRate * .46, hz * preset.fm!.ratio))
    if (fmElapsedTotal > 0) mod.setPeriodicWave(resumePeriodicWave(context, modFreq, fmElapsedTotal))
    const modGain = context.createGain()
    const rawPeakDev = frequency * preset.fm.indexPeak
    const sustainDev = Math.max(.001, frequency * preset.fm.indexSustain)
    const peakDev = isSamePitchIn ? sustainDev : (isLegatoIn ? sustainDev + .35 * (rawPeakDev - sustainDev) : rawPeakDev)
    const fmAttack = Math.min(preset.fm.attack, originalRelease)
    if (isSamePitchIn) {
      modGain.gain.setValueAtTime(sustainDev, at)
    } else if (elapsed === 0) {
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
    const layerFrequency = initialFreq * layer.ratio
    if (layerFrequency >= context.sampleRate * .47) continue
    const oscillator = context.createOscillator()
    const layerGain = context.createGain()
    const basicWave = layer.chipWave === 'fc-triangle'
      ? fcTrianglePeriodicWave(context, layerFrequency)
      : bandLimitedBasicWave(context, layer.waveform, layerFrequency, layer.pulseWidth)
    const oscElapsed = elapsed + phaseCarrySec
    const extraPhase = oscElapsed > 0 && fmOutput && layerIndex === 0 && preset.fm
      ? fmAccumulatedPhaseRad(initialFreq, preset.fm, originalRelease + phaseCarrySec, oscElapsed)
      : 0
    if (oscElapsed > 0) oscillator.setPeriodicWave(resumePeriodicWave(context, layerFrequency, oscElapsed, basicWave, extraPhase))
    else if (basicWave) oscillator.setPeriodicWave(basicWave)
    else oscillator.type = layer.waveform
    oscillator.frequency.value = layerFrequency
    if (phraseSteps) schedulePhrasePitch(oscillator.frequency, hz => Math.min(context.sampleRate * .47, hz * layer.ratio))

    const baseGain = layer.gain / layerTotal
    if (layer.decay && layer.decay > 0) {
      const sustainRatio = Math.max(.001, layer.sustain ?? 1)
      const sustainGain = Math.max(.0001, baseGain * sustainRatio)
      if (isLegatoIn) {
        layerGain.gain.setValueAtTime(sustainGain, at)
      } else if (elapsed === 0) {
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
