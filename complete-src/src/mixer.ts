import { DRUM_VOICES } from './drums'
import type {
  DelayDivision, DrumVoiceId, JiProject, MasterSettings, ReverbSpace, Track,
  TrackCompressorSettings, TrackDelaySettings, TrackDriveSettings, TrackEqSettings, TrackReverbSettings
} from './types'

const limit = (value: unknown, fallback: number, min: number, max: number) => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

const VALID_DIVISIONS: readonly DelayDivision[] = ['1/16', '1/8', '1/8d', '1/4', '1/4d', '1/3', '1/2']
const VALID_SPACES: readonly ReverbSpace[] = ['chamber', 'hall', 'air', 'plate']

export const DELAY_DIVISION_BEATS: Record<DelayDivision, number> = {
  '1/16': .25, '1/8': .5, '1/8d': .75, '1/4': 1, '1/4d': 1.5, '1/3': 1 / 3, '1/2': 2
}

export const REVERB_SPACE_LABELS: Record<ReverbSpace, string> = {
  chamber: 'Chamber', hall: 'Hall', air: 'Air Space', plate: 'Plate'
}

export function eqSettings(track: Pick<Track, 'eq'>): Required<TrackEqSettings> {
  return {
    enabled: track.eq?.enabled !== false,
    lowCut: limit(track.eq?.lowCut, 20, 20, 600),
    highCut: limit(track.eq?.highCut, 20000, 1200, 20000),
    low: limit(track.eq?.low, 0, -18, 18),
    lowFreq: limit(track.eq?.lowFreq, 160, 40, 420),
    mid: limit(track.eq?.mid, 0, -18, 18),
    midFreq: limit(track.eq?.midFreq, 1000, 220, 6000),
    midQ: limit(track.eq?.midQ, .85, .3, 6),
    high: limit(track.eq?.high, 0, -18, 18),
    highFreq: limit(track.eq?.highFreq, 6000, 2200, 14000)
  }
}

export function compressorSettings(track: Pick<Track, 'compressor'>): TrackCompressorSettings {
  return {
    enabled: Boolean(track.compressor?.enabled),
    threshold: limit(track.compressor?.threshold, -18, -40, 0),
    ratio: limit(track.compressor?.ratio, 3.5, 1, 16),
    attack: limit(track.compressor?.attack, .012, .001, .1),
    release: limit(track.compressor?.release, .18, .05, .8),
    makeup: limit(track.compressor?.makeup, 0, 0, 12)
  }
}

export function driveSettings(track: Pick<Track, 'drive'>): TrackDriveSettings {
  return {
    enabled: Boolean(track.drive?.enabled),
    amount: limit(track.drive?.amount, .28, 0, 1),
    tone: limit(track.drive?.tone, 7200, 1200, 16000),
    mix: limit(track.drive?.mix, .5, 0, 1)
  }
}

export function delaySettings(track: Pick<Track, 'delay'>): TrackDelaySettings {
  const div = track.delay?.division
  return {
    enabled: Boolean(track.delay?.enabled),
    sync: track.delay?.sync !== false,
    division: VALID_DIVISIONS.includes(div as DelayDivision) ? (div as DelayDivision) : '1/8d',
    timeMs: limit(track.delay?.timeMs, 360, 40, 1200),
    feedback: limit(track.delay?.feedback, .32, 0, .82),
    damping: limit(track.delay?.damping, 5200, 1000, 14000),
    pingPong: track.delay?.pingPong !== false,
    mix: limit(track.delay?.mix, .22, 0, .75)
  }
}

export function reverbSettings(track: Pick<Track, 'reverb'>): Required<TrackReverbSettings> {
  const space = track.reverb?.space
  return {
    enabled: track.reverb?.enabled !== false,
    space: VALID_SPACES.includes(space as ReverbSpace) ? (space as ReverbSpace) : 'chamber',
    preDelay: limit(track.reverb?.preDelay, .018, 0, .12),
    damping: limit(track.reverb?.damping, 5600, 1800, 14000),
    mix: limit(track.reverb?.mix, 0, 0, .75),
    decay: limit(track.reverb?.decay, 1.6, .2, 6)
  }
}

export function masterSettings(project: Pick<JiProject, 'master'>): MasterSettings {
  return {
    volume: limit(project.master?.volume, .85, 0, 1.25),
    limiterEnabled: project.master?.limiterEnabled !== false,
    limiterThreshold: limit(project.master?.limiterThreshold, -10, -24, 0)
  }
}

export function delayTimeSeconds(delay: TrackDelaySettings, bpm = 120): number {
  const safeBpm = Math.max(20, Math.min(400, Number(bpm) || 120))
  const seconds = delay.sync ? (60 / safeBpm) * DELAY_DIVISION_BEATS[delay.division] : delay.timeMs / 1000
  return Math.max(.025, Math.min(3.5, seconds))
}

/** 估算轨道延迟与混响的尾音长度（秒），保证离线 MP3 导出不会提前截断空间尾音。 */
export function trackTailSeconds(track: Pick<Track, 'delay' | 'reverb'>, bpm = 120): number {
  const reverb = reverbSettings(track)
  const delay = delaySettings(track)
  const revTail = reverb.enabled && reverb.mix > .001 ? reverb.decay + reverb.preDelay : 0
  let dlyTail = 0
  if (delay.enabled && delay.mix > .001) {
    const dt = delayTimeSeconds(delay, bpm)
    const fb = Math.min(.82, delay.feedback)
    const threshold = .005 / Math.max(.02, delay.mix)
    const repeats = fb <= .02 ? 1 : Math.max(1, Math.min(32, Math.ceil(Math.log(Math.min(.5, threshold)) / Math.log(fb))))
    dlyTail = Math.min(18, dt * repeats)
  }
  return Math.max(revTail, dlyTail)
}

export interface FxPreset {
  id: string
  group: string
  name: string
  apply: (track: Track) => void
}

export const FX_PRESETS: readonly FxPreset[] = [
  {
    id: 'ji-transparent', group: '纯律与原声', name: '纯律透明',
    apply: track => {
      track.eq = { enabled: true, lowCut: 45, highCut: 20000, low: 0, lowFreq: 140, mid: -1.5, midFreq: 320, midQ: 1.2, high: 1.2, highFreq: 9500 }
      track.compressor = { enabled: false, threshold: -20, ratio: 2, attack: .025, release: .22, makeup: 0 }
      track.drive = { enabled: false, amount: .1, tone: 9000, mix: .2 }
      track.delay = { enabled: false, sync: true, division: '1/4', timeMs: 480, feedback: .18, damping: 5400, pingPong: true, mix: .1 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .02, damping: 6800, mix: .12, decay: 1.5 }
    }
  },
  {
    id: 'ji-hall', group: '纯律与原声', name: '纯律音乐厅',
    apply: track => {
      track.eq = { enabled: true, lowCut: 55, highCut: 16500, low: .8, lowFreq: 145, mid: -1.5, midFreq: 380, midQ: 1, high: 1.8, highFreq: 7600 }
      track.compressor = { enabled: false, threshold: -20, ratio: 2.2, attack: .02, release: .24, makeup: 0 }
      track.drive = { enabled: false, amount: .12, tone: 7800, mix: .25 }
      track.delay = { enabled: false, sync: true, division: '1/4', timeMs: 500, feedback: .2, damping: 4400, pingPong: false, mix: .1 }
      track.reverb = { enabled: true, space: 'hall', preDelay: .034, damping: 5200, mix: .3, decay: 3.1 }
    }
  },
  {
    id: 'clean-solo', group: '纯律与原声', name: '清澈独奏',
    apply: track => {
      track.eq = { enabled: true, lowCut: 85, highCut: 18000, low: -1.5, lowFreq: 160, mid: 1.5, midFreq: 1850, midQ: 1.15, high: 2.2, highFreq: 6800 }
      track.compressor = { enabled: true, threshold: -18, ratio: 2.6, attack: .016, release: .18, makeup: 1.5 }
      track.drive = { enabled: false, amount: .16, tone: 8200, mix: .3 }
      track.delay = { enabled: true, sync: true, division: '1/8d', timeMs: 360, feedback: .22, damping: 4600, pingPong: true, mix: .14 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .024, damping: 6200, mix: .18, decay: 1.8 }
    }
  },
  {
    id: 'piano-intimate', group: '纯律与原声', name: '近场木质钢琴',
    apply: track => {
      track.eq = { enabled: true, lowCut: 42, highCut: 13500, low: 1.8, lowFreq: 125, mid: -2.2, midFreq: 420, midQ: 1.35, high: 1, highFreq: 5400 }
      track.compressor = { enabled: true, threshold: -21, ratio: 2.4, attack: .024, release: .22, makeup: 1 }
      track.drive = { enabled: true, amount: .16, tone: 7200, mix: .28 }
      track.delay = { enabled: false, sync: true, division: '1/8', timeMs: 250, feedback: .16, damping: 3800, pingPong: false, mix: .08 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .016, damping: 4800, mix: .16, decay: 1.4 }
    }
  },
  {
    id: 'lead-presence', group: '旋律与合成器', name: '穿透主音',
    apply: track => {
      track.eq = { enabled: true, lowCut: 120, highCut: 15000, low: -2, lowFreq: 180, mid: 2.8, midFreq: 2600, midQ: 1.3, high: 1.8, highFreq: 7200 }
      track.compressor = { enabled: true, threshold: -16, ratio: 3.8, attack: .009, release: .14, makeup: 2 }
      track.drive = { enabled: true, amount: .22, tone: 8600, mix: .32 }
      track.delay = { enabled: true, sync: true, division: '1/8d', timeMs: 360, feedback: .26, damping: 4200, pingPong: true, mix: .18 }
      track.reverb = { enabled: true, space: 'plate', preDelay: .022, damping: 5600, mix: .16, decay: 1.7 }
    }
  },
  {
    id: 'pc98-fm-polish', group: '旋律与合成器', name: 'PC-98 / FM 润色',
    apply: track => {
      track.eq = { enabled: true, lowCut: 90, highCut: 11200, low: 2, lowFreq: 240, mid: -2, midFreq: 3100, midQ: 1.6, high: -1.5, highFreq: 7000 }
      track.compressor = { enabled: true, threshold: -19, ratio: 3, attack: .012, release: .16, makeup: 1.5 }
      track.drive = { enabled: true, amount: .26, tone: 6400, mix: .42 }
      track.delay = { enabled: true, sync: true, division: '1/8', timeMs: 250, feedback: .2, damping: 3800, pingPong: true, mix: .12 }
      track.reverb = { enabled: true, space: 'plate', preDelay: .014, damping: 4800, mix: .15, decay: 1.3 }
    }
  },
  {
    id: 'synth-pluck', group: '旋律与合成器', name: '紧凑拨弦',
    apply: track => {
      track.eq = { enabled: true, lowCut: 110, highCut: 16000, low: -1.5, lowFreq: 170, mid: 2, midFreq: 1450, midQ: 1.25, high: 2.5, highFreq: 6400 }
      track.compressor = { enabled: true, threshold: -17, ratio: 3.4, attack: .018, release: .12, makeup: 1.5 }
      track.drive = { enabled: false, amount: .18, tone: 7600, mix: .3 }
      track.delay = { enabled: true, sync: true, division: '1/16', timeMs: 125, feedback: .28, damping: 5000, pingPong: true, mix: .18 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .012, damping: 5800, mix: .12, decay: 1.1 }
    }
  },
  {
    id: 'bass-tight', group: '低音与鼓组', name: '紧实低音',
    apply: track => {
      track.eq = { enabled: true, lowCut: 32, highCut: 4800, low: 2.8, lowFreq: 85, mid: -2.5, midFreq: 360, midQ: 1.3, high: 1.5, highFreq: 2400 }
      track.compressor = { enabled: true, threshold: -20, ratio: 4.5, attack: .014, release: .14, makeup: 2.5 }
      track.drive = { enabled: true, amount: .28, tone: 3400, mix: .38 }
      track.delay = { enabled: false, sync: true, division: '1/8', timeMs: 250, feedback: .15, damping: 2400, pingPong: false, mix: 0 }
      track.reverb = { enabled: false, space: 'chamber', preDelay: .01, damping: 3000, mix: 0, decay: .8 }
    }
  },
  {
    id: 'bass-sub-warm', group: '低音与鼓组', name: '暖厚深低音',
    apply: track => {
      track.eq = { enabled: true, lowCut: 28, highCut: 1900, low: 3.5, lowFreq: 75, mid: -2, midFreq: 280, midQ: 1.1, high: -3, highFreq: 2200 }
      track.compressor = { enabled: true, threshold: -22, ratio: 5, attack: .018, release: .16, makeup: 3 }
      track.drive = { enabled: true, amount: .34, tone: 2200, mix: .45 }
      track.delay = { enabled: false, sync: true, division: '1/4', timeMs: 500, feedback: .1, damping: 1800, pingPong: false, mix: 0 }
      track.reverb = { enabled: false, space: 'chamber', preDelay: .01, damping: 2200, mix: 0, decay: .6 }
    }
  },
  {
    id: 'drum-punch', group: '低音与鼓组', name: '鼓组冲击',
    apply: track => {
      track.eq = { enabled: true, lowCut: 36, highCut: 16800, low: 2.5, lowFreq: 95, mid: -3, midFreq: 380, midQ: 1.4, high: 2.8, highFreq: 7800 }
      track.compressor = { enabled: true, threshold: -16, ratio: 4, attack: .028, release: .11, makeup: 2.5 }
      track.drive = { enabled: true, amount: .24, tone: 8200, mix: .32 }
      track.delay = { enabled: false, sync: true, division: '1/8', timeMs: 250, feedback: .12, damping: 4200, pingPong: false, mix: 0 }
      track.reverb = { enabled: true, space: 'plate', preDelay: .012, damping: 5400, mix: .09, decay: .9 }
    }
  },
  {
    id: 'drum-room', group: '低音与鼓组', name: '自然鼓房',
    apply: track => {
      track.eq = { enabled: true, lowCut: 40, highCut: 14000, low: 1.5, lowFreq: 105, mid: -1.5, midFreq: 480, midQ: 1, high: 1.5, highFreq: 6200 }
      track.compressor = { enabled: true, threshold: -19, ratio: 3.2, attack: .02, release: .15, makeup: 2 }
      track.drive = { enabled: true, amount: .2, tone: 6800, mix: .28 }
      track.delay = { enabled: false, sync: true, division: '1/8', timeMs: 250, feedback: .12, damping: 3800, pingPong: false, mix: 0 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .014, damping: 4600, mix: .18, decay: 1.2 }
    }
  },
  {
    id: 'pad-velvet', group: '铺底与空间', name: '丝绒铺底',
    apply: track => {
      track.eq = { enabled: true, lowCut: 140, highCut: 8600, low: -1.5, lowFreq: 190, mid: -2, midFreq: 620, midQ: .9, high: 1, highFreq: 5200 }
      track.compressor = { enabled: true, threshold: -22, ratio: 2.4, attack: .035, release: .32, makeup: 1 }
      track.drive = { enabled: false, amount: .14, tone: 5800, mix: .25 }
      track.delay = { enabled: true, sync: true, division: '1/4d', timeMs: 720, feedback: .3, damping: 3600, pingPong: true, mix: .16 }
      track.reverb = { enabled: true, space: 'hall', preDelay: .042, damping: 4400, mix: .38, decay: 3.8 }
    }
  },
  {
    id: 'air-shimmer', group: '铺底与空间', name: '极光大空间',
    apply: track => {
      track.eq = { enabled: true, lowCut: 110, highCut: 19000, low: -2, lowFreq: 170, mid: 0, midFreq: 1200, midQ: .85, high: 4, highFreq: 6200 }
      track.compressor = { enabled: false, threshold: -18, ratio: 2.5, attack: .02, release: .25, makeup: 0 }
      track.drive = { enabled: false, amount: .12, tone: 9000, mix: .25 }
      track.delay = { enabled: true, sync: true, division: '1/4', timeMs: 480, feedback: .36, damping: 6200, pingPong: true, mix: .22 }
      track.reverb = { enabled: true, space: 'air', preDelay: .045, damping: 9200, mix: .42, decay: 4.5 }
    }
  },
  {
    id: 'tape-warmth', group: '复古与创意', name: '模拟磁带',
    apply: track => {
      track.eq = { enabled: true, lowCut: 45, highCut: 9800, low: 2.2, lowFreq: 130, mid: 1, midFreq: 820, midQ: .75, high: -2, highFreq: 5200 }
      track.compressor = { enabled: true, threshold: -20, ratio: 3.6, attack: .018, release: .22, makeup: 2 }
      track.drive = { enabled: true, amount: .45, tone: 5400, mix: .62 }
      track.delay = { enabled: true, sync: true, division: '1/8', timeMs: 250, feedback: .26, damping: 3200, pingPong: false, mix: .14 }
      track.reverb = { enabled: true, space: 'plate', preDelay: .015, damping: 4200, mix: .18, decay: 1.9 }
    }
  },
  {
    id: 'lofi-vinyl', group: '复古与创意', name: 'Lo-Fi 复古',
    apply: track => {
      track.eq = { enabled: true, lowCut: 185, highCut: 3600, low: -1.5, lowFreq: 210, mid: 3, midFreq: 780, midQ: 1.1, high: -4, highFreq: 3200 }
      track.compressor = { enabled: true, threshold: -22, ratio: 4.8, attack: .01, release: .18, makeup: 2.5 }
      track.drive = { enabled: true, amount: .58, tone: 3200, mix: .72 }
      track.delay = { enabled: true, sync: true, division: '1/8', timeMs: 260, feedback: .28, damping: 2200, pingPong: false, mix: .16 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .01, damping: 2600, mix: .2, decay: 1.3 }
    }
  },
  {
    id: 'radio-bandpass', group: '复古与创意', name: '电话 / 收音机',
    apply: track => {
      track.eq = { enabled: true, lowCut: 380, highCut: 2800, low: -6, lowFreq: 260, mid: 5, midFreq: 1350, midQ: 1.8, high: -6, highFreq: 3400 }
      track.compressor = { enabled: true, threshold: -26, ratio: 7.5, attack: .005, release: .1, makeup: 4 }
      track.drive = { enabled: true, amount: .65, tone: 2800, mix: .78 }
      track.delay = { enabled: false, sync: true, division: '1/8', timeMs: 220, feedback: .15, damping: 2400, pingPong: false, mix: 0 }
      track.reverb = { enabled: false, space: 'chamber', preDelay: .008, damping: 2800, mix: 0, decay: .6 }
    }
  },
  {
    id: 'reset', group: '基础', name: '干声复位',
    apply: track => {
      track.eq = { enabled: true, lowCut: 20, highCut: 20000, low: 0, lowFreq: 160, mid: 0, midFreq: 1000, midQ: .85, high: 0, highFreq: 6000 }
      track.compressor = { enabled: false, threshold: -18, ratio: 3.5, attack: .012, release: .18, makeup: 0 }
      track.drive = { enabled: false, amount: .28, tone: 7200, mix: .5 }
      track.delay = { enabled: false, sync: true, division: '1/8d', timeMs: 360, feedback: .32, damping: 5200, pingPong: true, mix: .22 }
      track.reverb = { enabled: true, space: 'chamber', preDelay: .018, damping: 5600, mix: 0, decay: 1.6 }
    }
  }
]

const LEGACY_DRUM_IDS = new Map(DRUM_VOICES.map(voice => [`midi-${voice.midi}` as DrumVoiceId, voice.id]))
export function drumLevel(track: Track, id: DrumVoiceId): number {
  const legacyId = track.instrument?.kind === 'sf2' ? LEGACY_DRUM_IDS.get(id) : undefined
  return limit(track.drumVolumes?.[id] ?? (legacyId ? track.drumVolumes?.[legacyId] : undefined), 1, 0, 2)
}
export function levelText(level: number): string { return level <= 0 ? '−∞ dB' : `${(20 * Math.log10(level)).toFixed(1)} dB` }

/** 解析计算参数化 EQ（含高低切与三段参量）在指定频率（Hz）处的总增益（dB），供交互式频响曲线实时绘制。 */
export function eqResponseDb(eq: Required<TrackEqSettings>, freqHz: number, sampleRate = 48000): number {
  if (!eq.enabled) return 0
  const biquadDb = (type: 'highpass' | 'lowpass' | 'lowshelf' | 'peaking' | 'highshelf', f0: number, q: number, gainDb: number) => {
    const w0 = 2 * Math.PI * Math.min(sampleRate * .45, Math.max(10, f0)) / sampleRate
    const cos = Math.cos(w0), sin = Math.sin(w0)
    const A = 10 ** (gainDb / 40)
    let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0
    if (type === 'highpass') {
      const alpha = sin / (2 * q)
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha
    } else if (type === 'lowpass') {
      const alpha = sin / (2 * q)
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha
    } else if (type === 'peaking') {
      const alpha = sin / (2 * q)
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A
    } else if (type === 'lowshelf') {
      const alpha = sin / 2 * Math.sqrt(2)
      const s = 2 * Math.sqrt(A) * alpha
      b0 = A * ((A + 1) - (A - 1) * cos + s)
      b1 = 2 * A * ((A - 1) - (A + 1) * cos)
      b2 = A * ((A + 1) - (A - 1) * cos - s)
      a0 = (A + 1) + (A - 1) * cos + s
      a1 = -2 * ((A - 1) + (A + 1) * cos)
      a2 = (A + 1) + (A - 1) * cos - s
    } else {
      const alpha = sin / 2 * Math.sqrt(2)
      const s = 2 * Math.sqrt(A) * alpha
      b0 = A * ((A + 1) + (A - 1) * cos + s)
      b1 = -2 * A * ((A - 1) + (A + 1) * cos)
      b2 = A * ((A + 1) + (A - 1) * cos - s)
      a0 = (A + 1) - (A - 1) * cos + s
      a1 = 2 * ((A - 1) - (A + 1) * cos)
      a2 = (A + 1) - (A - 1) * cos - s
    }
    const w = 2 * Math.PI * freqHz / sampleRate
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w)
    const numR = b0 + b1 * c1 + b2 * c2, numI = -(b1 * s1 + b2 * s2)
    const denR = a0 + a1 * c1 + a2 * c2, denI = -(a1 * s1 + a2 * s2)
    const mag = Math.sqrt((numR * numR + numI * numI) / Math.max(1e-24, denR * denR + denI * denI))
    return 20 * Math.log10(Math.max(1e-6, mag))
  }
  let db = 0
  if (eq.lowCut > 22) db += biquadDb('highpass', eq.lowCut, .707, 0)
  if (Math.abs(eq.low) > .01) db += biquadDb('lowshelf', eq.lowFreq, .707, eq.low)
  if (Math.abs(eq.mid) > .01) db += biquadDb('peaking', eq.midFreq, eq.midQ, eq.mid)
  if (Math.abs(eq.high) > .01) db += biquadDb('highshelf', eq.highFreq, .707, eq.high)
  if (eq.highCut < 19800) db += biquadDb('lowpass', eq.highCut, .707, 0)
  return db
}

// 柔和模拟磁带饱和曲线缓存（确定性，不产生奇异尖峰）
const driveCurves = new Map<number, Float32Array<ArrayBuffer>>()
function saturationCurve(amount: number): Float32Array<ArrayBuffer> {
  const key = Math.round(amount * 100)
  const cached = driveCurves.get(key)
  if (cached) return cached
  const size = 2048
  const curve = new Float32Array(new ArrayBuffer(size * 4))
  const k = 1 + (key / 100) * 6.5
  const norm = Math.tanh(k)
  for (let i = 0; i < size; i++) {
    const x = (i * 2) / (size - 1) - 1
    // 极轻度偶次谐波偏置（模拟磁带暖度）+ 柔对称 tanh
    curve[i] = (Math.tanh(k * (x + .04 * (key / 100) * x * x)) / norm)
  }
  driveCurves.set(key, curve)
  return curve
}

// 多空间确定性立体声卷积脉冲响应（带每上下文 LRU 上限，实时与离线导出严格一致）
const MAX_IMPULSE_CACHE = 12
const impulses = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()
function spaceImpulse(context: BaseAudioContext, space: ReverbSpace, decay: number, dampingHz: number): AudioBuffer {
  let cache = impulses.get(context)
  if (!cache) { cache = new Map(); impulses.set(context, cache) }
  const dKey = Math.round(decay * 10) / 10
  const dampKey = Math.round(dampingHz / 200) * 200
  const key = `${space}:${dKey}:${dampKey}`
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key); cache.set(key, cached)
    return cached
  }
  const rate = context.sampleRate
  const buffer = context.createBuffer(2, Math.max(128, Math.ceil(dKey * rate)), rate)
  const cfg = {
    chamber: { erTimes: [.011, .021, .034, .051, .073], erGain: .36, tailStart: .024, tailGain: .075, diffuseRamp: .035, airBoost: 1 },
    hall: { erTimes: [.019, .037, .058, .083, .112, .148], erGain: .32, tailStart: .042, tailGain: .082, diffuseRamp: .085, airBoost: 1 },
    air: { erTimes: [.025, .055, .092, .136], erGain: .22, tailStart: .05, tailGain: .088, diffuseRamp: .14, airBoost: 1.35 },
    plate: { erTimes: [.004, .009, .015, .023], erGain: .42, tailStart: .008, tailGain: .086, diffuseRamp: .018, airBoost: 1.15 }
  }[space]
  const baseCutoff = Math.max(1200, Math.min(rate * .42, dampKey * cfg.airBoost))
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    let seed = (space.charCodeAt(0) * 131 + 7919) + channel * 104729, smooth = 0
    const startIdx = Math.round(cfg.tailStart * rate)
    for (let i = startIdx; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      const t = i / rate
      // 随时间高频自然阻尼衰减（空气吸收特性）
      const dynamicCutoff = Math.max(600, baseCutoff * Math.exp(-1.2 * t / Math.max(.3, dKey)))
      const alpha = 1 - Math.exp(-2 * Math.PI * dynamicCutoff / rate)
      smooth += alpha * (seed / 2147483648 - smooth)
      const env = Math.exp(-6.91 * t / dKey) * Math.min(1, (t - cfg.tailStart) / cfg.diffuseRamp)
      data[i] = smooth * env * cfg.tailGain
    }
    cfg.erTimes.forEach((t, idx) => {
      const at = Math.round((t + channel * (space === 'plate' ? .0009 : .0019)) * rate)
      if (at < data.length) data[at] += (idx % 2 ? -cfg.erGain * .78 : cfg.erGain) * Math.exp(-t * 7.5)
    })
  }
  if (cache.size >= MAX_IMPULSE_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, buffer)
  return buffer
}

export interface TrackBus {
  input: GainNode
  lowCut: BiquadFilterNode
  highCut: BiquadFilterNode
  eq: BiquadFilterNode[]
  comp: DynamicsCompressorNode
  compDry: GainNode
  compWet: GainNode
  compMakeup: GainNode
  compSum: GainNode
  driveShaper: WaveShaperNode
  driveTone: BiquadFilterNode
  driveDry: GainNode
  driveWet: GainNode
  driveSum: GainNode
  delayRightIn: GainNode
  delayLeft: DelayNode
  delayRight: DelayNode
  delayFbLeft: GainNode
  delayFbRight: GainNode
  delayCrossLR: GainNode
  delayCrossRL: GainNode
  delayDampL: BiquadFilterNode
  delayDampR: BiquadFilterNode
  delayWet: GainNode
  reverbPreDelay: DelayNode
  convolver: ConvolverNode
  wet: GainNode
  gain: GainNode
  panner: StereoPannerNode
  analyser?: AnalyserNode
  meterBuffer?: Float32Array<ArrayBuffer>
  nodes: AudioNode[]
  reverbKey: string
  driveKey: number
}

export function createTrackBus(context: BaseAudioContext, destination: AudioNode, track: Track, bpm = 120): TrackBus {
  const input = context.createGain()
  const lowCut = context.createBiquadFilter()
  lowCut.type = 'highpass'; lowCut.Q.value = .707; lowCut.frequency.value = 10
  const highCut = context.createBiquadFilter()
  highCut.type = 'lowpass'; highCut.Q.value = .707; highCut.frequency.value = 22000

  const eq = (['lowshelf', 'peaking', 'highshelf'] as const).map((type, index) => {
    const filter = context.createBiquadFilter(); filter.type = type
    filter.frequency.value = [160, 1000, 6000][index]; filter.Q.value = .85
    return filter
  })

  // 压缩器（带独立旁通交叉）
  const comp = context.createDynamicsCompressor()
  const compDry = context.createGain()
  const compWet = context.createGain()
  const compMakeup = context.createGain()
  const compSum = context.createGain()
  comp.knee.value = 10

  // 温暖染色 / 柔饱和
  const driveShaper = context.createWaveShaper()
  driveShaper.oversample = '2x'
  const driveTone = context.createBiquadFilter()
  driveTone.type = 'lowpass'; driveTone.Q.value = .4
  const driveDry = context.createGain()
  const driveWet = context.createGain()
  const driveSum = context.createGain()

  // 立体声 / 乒乓节拍延迟（通过声道分离器保持非乒乓模式的真立体声）
  const delayInput = context.createGain()
  const delaySplitter = context.createChannelSplitter(2)
  const delayRightIn = context.createGain()
  const delayLeft = context.createDelay(3.6)
  const delayRight = context.createDelay(3.6)
  const delayDampL = context.createBiquadFilter(); delayDampL.type = 'lowpass'; delayDampL.Q.value = .35
  const delayDampR = context.createBiquadFilter(); delayDampR.type = 'lowpass'; delayDampR.Q.value = .35
  const delayFbLeft = context.createGain()
  const delayFbRight = context.createGain()
  const delayCrossLR = context.createGain()
  const delayCrossRL = context.createGain()
  const delayMerger = context.createChannelMerger(2)
  const delayWet = context.createGain()

  // 多空间卷积混响（带预延迟）
  const reverbPreDelay = context.createDelay(.2)
  const convolver = context.createConvolver()
  convolver.normalize = false
  const wet = context.createGain()

  const gain = context.createGain()
  const panner = context.createStereoPanner()

  // 串联主干：input → lowCut → EQ(3) → highCut → Comp(dry/wet) → Drive(dry/wet) → send(Delay, Reverb) + dry → gain → panner → destination
  input.connect(lowCut); lowCut.connect(eq[0]); eq[0].connect(eq[1]); eq[1].connect(eq[2]); eq[2].connect(highCut)
  highCut.connect(compDry); compDry.connect(compSum)
  highCut.connect(comp); comp.connect(compMakeup); compMakeup.connect(compWet); compWet.connect(compSum)

  compSum.connect(driveDry); driveDry.connect(driveSum)
  compSum.connect(driveShaper); driveShaper.connect(driveTone); driveTone.connect(driveWet); driveWet.connect(driveSum)

  // 主干直通
  driveSum.connect(gain)

  // 并联立体声 / 乒乓延迟（关闭乒乓时左右声道独立直通，开启乒乓时由左声道交替弹跳）
  driveSum.connect(delayInput)
  delayInput.connect(delaySplitter)
  delaySplitter.connect(delayLeft, 0)
  delaySplitter.connect(delayRightIn, 1); delayRightIn.connect(delayRight)
  delayLeft.connect(delayDampL)
  delayDampL.connect(delayMerger, 0, 0)
  delayDampL.connect(delayFbLeft); delayFbLeft.connect(delayLeft)
  delayDampL.connect(delayCrossLR); delayCrossLR.connect(delayRight)

  delayRight.connect(delayDampR)
  delayDampR.connect(delayMerger, 0, 1)
  delayDampR.connect(delayFbRight); delayFbRight.connect(delayRight)
  delayDampR.connect(delayCrossRL); delayCrossRL.connect(delayLeft)
  delayMerger.connect(delayWet); delayWet.connect(gain)

  // 并联多空间卷积混响
  driveSum.connect(reverbPreDelay); reverbPreDelay.connect(convolver); convolver.connect(wet); wet.connect(gain)

  gain.connect(panner)

  const nodes: AudioNode[] = [
    input, lowCut, highCut, ...eq, comp, compDry, compWet, compMakeup, compSum,
    driveShaper, driveTone, driveDry, driveWet, driveSum,
    delayInput, delaySplitter, delayRightIn, delayLeft, delayRight, delayDampL, delayDampR, delayFbLeft, delayFbRight, delayCrossLR, delayCrossRL, delayMerger, delayWet,
    reverbPreDelay, convolver, wet, gain, panner
  ]

  let analyser: AnalyserNode | undefined
  let meterBuffer: Float32Array<ArrayBuffer> | undefined
  if (typeof AudioContext !== 'undefined' && context instanceof AudioContext) {
    analyser = context.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = .72
    meterBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
    panner.connect(analyser)
    analyser.connect(destination)
    nodes.push(analyser)
  } else {
    panner.connect(destination)
  }

  const bus: TrackBus = {
    input, lowCut, highCut, eq, comp, compDry, compWet, compMakeup, compSum,
    driveShaper, driveTone, driveDry, driveWet, driveSum,
    delayRightIn, delayLeft, delayRight, delayFbLeft, delayFbRight, delayCrossLR, delayCrossRL, delayDampL, delayDampR, delayWet,
    reverbPreDelay, convolver, wet, gain, panner, analyser, meterBuffer, nodes,
    reverbKey: '', driveKey: -1
  }
  updateTrackBus(context, bus, track, false, bpm)
  return bus
}

export function updateTrackBus(context: BaseAudioContext, bus: TrackBus, track: Track, silent = false, bpm = 120): void {
  const at = context.currentTime
  const set = (param: AudioParam, value: number) => {
    param.cancelScheduledValues(at)
    if (at === 0) param.value = value
    else param.setTargetAtTime(value, at, .008)
  }

  set(bus.gain.gain, silent ? 0 : limit(track.volume, .8, 0, 1.25))
  set(bus.panner.pan, limit(track.pan, 0, -1, 1))

  // Parametric EQ (HPF + Low/Mid/High + LPF)
  const eq = eqSettings(track)
  set(bus.lowCut.frequency, eq.enabled && eq.lowCut > 22 ? eq.lowCut : 10)
  set(bus.eq[0].frequency, eq.lowFreq); set(bus.eq[0].gain, eq.enabled ? eq.low : 0)
  set(bus.eq[1].frequency, eq.midFreq); set(bus.eq[1].Q, eq.midQ); set(bus.eq[1].gain, eq.enabled ? eq.mid : 0)
  set(bus.eq[2].frequency, eq.highFreq); set(bus.eq[2].gain, eq.enabled ? eq.high : 0)
  set(bus.highCut.frequency, eq.enabled && eq.highCut < 19800 ? eq.highCut : Math.min(22000, context.sampleRate * .48))

  // Dynamics Compressor
  const comp = compressorSettings(track)
  set(bus.comp.threshold, comp.threshold)
  set(bus.comp.ratio, comp.ratio)
  set(bus.comp.attack, comp.attack)
  set(bus.comp.release, comp.release)
  set(bus.compMakeup.gain, 10 ** (comp.makeup / 20))
  set(bus.compDry.gain, comp.enabled ? 0 : 1)
  set(bus.compWet.gain, comp.enabled ? 1 : 0)

  // Warmth / Tape Drive
  const drive = driveSettings(track)
  const driveKey = Math.round(drive.amount * 100)
  if (drive.enabled && bus.driveKey !== driveKey) {
    bus.driveShaper.curve = saturationCurve(drive.amount)
    bus.driveKey = driveKey
  }
  set(bus.driveTone.frequency, drive.tone)
  const dWet = drive.enabled && drive.amount > .001 ? drive.mix : 0
  set(bus.driveDry.gain, 1 - dWet * .85)
  set(bus.driveWet.gain, dWet)

  // Stereo / Ping-Pong Delay
  const delay = delaySettings(track)
  const dt = delayTimeSeconds(delay, bpm)
  set(bus.delayRightIn.gain, delay.pingPong ? 0 : 1)
  set(bus.delayLeft.delayTime, dt)
  set(bus.delayRight.delayTime, delay.pingPong ? dt : Math.min(3.5, dt * 1.015))
  set(bus.delayDampL.frequency, delay.damping)
  set(bus.delayDampR.frequency, delay.damping)
  const fb = delay.enabled ? delay.feedback : 0
  set(bus.delayFbLeft.gain, delay.pingPong ? 0 : fb)
  set(bus.delayFbRight.gain, delay.pingPong ? 0 : fb)
  set(bus.delayCrossLR.gain, delay.pingPong ? (delay.enabled ? Math.max(.65, fb) : 0) : 0)
  set(bus.delayCrossRL.gain, delay.pingPong ? fb : 0)
  set(bus.delayWet.gain, delay.enabled ? delay.mix : 0)

  // Multi-Space Convolver Reverb
  const reverb = reverbSettings(track)
  const activeReverb = reverb.enabled && reverb.mix > 0
  const revKey = `${reverb.space}:${Math.round(reverb.decay * 10) / 10}:${Math.round(reverb.damping / 200) * 200}`
  if (activeReverb && bus.reverbKey !== revKey) {
    bus.convolver.buffer = spaceImpulse(context, reverb.space, reverb.decay, reverb.damping)
    bus.reverbKey = revKey
  }
  set(bus.reverbPreDelay.delayTime, reverb.preDelay)
  set(bus.wet.gain, activeReverb ? reverb.mix : 0)
}

export function applyMasterBus(
  context: BaseAudioContext,
  compressor: DynamicsCompressorNode,
  masterGain: GainNode,
  settings: MasterSettings
): void {
  const at = context.currentTime
  const set = (param: AudioParam, value: number) => {
    param.cancelScheduledValues(at)
    if (at === 0) param.value = value
    else param.setTargetAtTime(value, at, .01)
  }
  set(compressor.threshold, settings.limiterEnabled ? settings.limiterThreshold : 0)
  set(compressor.knee, settings.limiterEnabled ? 10 : 0)
  set(compressor.ratio, settings.limiterEnabled ? 10 : 1)
  set(compressor.attack, .002)
  set(compressor.release, .14)
  set(masterGain.gain, settings.volume)
}
