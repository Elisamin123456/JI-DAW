import type { Direction, RatioSpec } from './types'

export const PRIME_COLORS: Record<number, string> = {
  2: '#aaaaaa',
  3: '#f27992',
  5: '#6cd985',
  7: '#b598ee',
  11: '#ffc247',
  13: '#b5b500',
  17: '#ed9877',
  19: '#c8cdd6',
  23: '#5d9bff',
  29: '#e879d4',
  31: '#5ce8b8'
}

const COLOR_NAMES: Record<number, string> = {
  2: '灰色', 3: '红色', 5: '绿色', 7: '紫色', 11: '橙色', 13: '黄绿色', 17: '珊瑚色',
  19: '灰色', 23: '亮蓝色', 29: '品红色', 31: '薄荷青'
}

export interface IntervalConnectionStyle {
  color: string
  width: number
  /** 原工程 lineConfig.t：关联音音线上的连接位置，0/0.5/1 = 左/中/右。 */
  childAnchor: number
  /** 原工程 lineConfig.b：父音端在关联音时间区间内的水平位置。 */
  parentAnchor: number
  /** 原工程 lineConfig.m：连接线中点的水平偏移。 */
  middleOffset: number
}

const INTERVAL_NAMES = new Map<string, string>([
  ['1/1', '纯一度'], ['16/15', '纯律小二度'], ['10/9', '小全音'], ['9/8', '大全音'],
  ['6/5', '纯律小三度'], ['5/4', '纯律大三度'], ['4/3', '纯四度'], ['45/32', '增四度'],
  ['64/45', '减五度'], ['3/2', '纯五度'], ['8/5', '纯律小六度'], ['5/3', '纯律大六度'],
  ['7/4', '自然七度'], ['15/8', '纯律大七度'], ['2/1', '纯八度'], ['11/8', '第 11 谐音'],
  ['13/8', '第 13 谐音'], ['81/80', '合成逗号'], ['64/63', '七限逗号'], ['33/32', '十一限微分音'],
  ['17/8', '第 17 谐音'], ['17/16', '十七限小二度'], ['32/17', '下行十七限大七度'],
  ['19/16', '十九限小三度'], ['32/19', '下行十九限大六度']
])

export function gcd(a: number, b: number): number {
  a = Math.abs(Math.trunc(a)); b = Math.abs(Math.trunc(b))
  while (b) [a, b] = [b, a % b]
  return a || 1
}

export function normalizeRatio(numerator: number, denominator: number): [number, number] {
  const g = gcd(numerator, denominator)
  return [Math.trunc(numerator / g), Math.trunc(denominator / g)]
}

export function parseRatio(numerator: string | number, denominator: string | number, direction: Direction): RatioSpec {
  const n = Number(numerator)
  const d = Number(denominator)
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) {
    throw new Error('分子与分母必须是正整数')
  }
  if (n > 1_000_000_000 || d > 1_000_000_000) throw new Error('分子与分母请勿超过 10 亿')
  let [nn, dd] = normalizeRatio(n, d)
  if (nn < dd) [nn, dd] = [dd, nn]
  return { numerator: nn, denominator: dd, direction }
}

export function ratioValue(ratio: RatioSpec): number {
  const value = ratio.numerator / ratio.denominator
  return ratio.direction === 'up' ? value : 1 / value
}

const factorCache = new Map<number, ReadonlyArray<readonly [number, number]>>()

export function primeFactors(value: number): ReadonlyArray<readonly [number, number]> {
  if (!Number.isSafeInteger(value) || value < 2) return []
  const cached = factorCache.get(value)
  if (cached) return cached
  let remainder = value
  const factors: Array<[number, number]> = []
  for (let prime = 2; prime * prime <= remainder; prime += prime === 2 ? 1 : 2) {
    let exponent = 0
    while (remainder % prime === 0) { remainder /= prime; exponent++ }
    if (exponent) factors.push([prime, exponent])
  }
  if (remainder > 1) factors.push([remainder, 1])
  if (factorCache.size < 4096) factorCache.set(value, factors)
  return factors
}

export function primeLimit(ratio: RatioSpec): number {
  return Math.max(primeFactors(ratio.numerator).at(-1)?.[0] ?? 2, primeFactors(ratio.denominator).at(-1)?.[0] ?? 2)
}

function primeColor(limit: number): string {
  return PRIME_COLORS[limit] ?? `hsl(${(limit * 137.507764) % 360} 90% 87%)`
}

export function intervalColor(ratio?: RatioSpec): string {
  return ratio ? primeColor(primeLimit(ratio)) : '#f2ad3f'
}

/**
 * 逐项复现旧版 pitchIntervals 的 c/w/t/b/m，而不是使用统一曲线。
 * 7 限与 11 限在上下行时会交换左右端点；13/17 限保留原有外弯。
 */
export function intervalConnectionStyle(ratio: RatioSpec): IntervalConnectionStyle {
  const limit = primeLimit(ratio)
  const down = ratio.direction === 'down'
  switch (limit) {
    case 2: return { color: PRIME_COLORS[2], width: 4, childAnchor: .5, parentAnchor: .5, middleOffset: 0 }
    case 3: return { color: PRIME_COLORS[3], width: 9, childAnchor: 0, parentAnchor: 0, middleOffset: 0 }
    case 5: return { color: PRIME_COLORS[5], width: 9, childAnchor: 1, parentAnchor: 1, middleOffset: 0 }
    case 7: return { color: PRIME_COLORS[7], width: 9, childAnchor: down ? 0 : 1, parentAnchor: down ? 1 : 0, middleOffset: 0 }
    case 11: return { color: PRIME_COLORS[11], width: 9, childAnchor: down ? 1 : 0, parentAnchor: down ? 0 : 1, middleOffset: 0 }
    case 13: return { color: PRIME_COLORS[13], width: 9, childAnchor: 0, parentAnchor: 0, middleOffset: -16 }
    case 17: return { color: PRIME_COLORS[17], width: 9, childAnchor: 1, parentAnchor: 1, middleOffset: 16 }
    case 19: return { color: PRIME_COLORS[19], width: 9, childAnchor: 0.62, parentAnchor: 0.62, middleOffset: 0 }
    default: return { color: primeColor(limit), width: 9, childAnchor: .5, parentAnchor: .5, middleOffset: 0 }
  }
}

export function intervalConnectionAnchors(childBaseX: number, childLength: number, style: IntervalConnectionStyle) {
  const inset = Math.min(style.width / 2, childLength / 2)
  const at = (anchor: number) => childBaseX + Math.max(inset, Math.min(childLength - inset, childLength * anchor))
  return { childX: at(style.childAnchor), parentX: at(style.parentAnchor) }
}

export interface VerticalConnectionLayoutItem {
  limit: number
  baseX: number
  noteLeft: number
  noteRight: number
  topY: number
  bottomY: number
  lineWidth: number
  markerY?: number
  markerOuterRadius?: number
}

const VERTICAL_OVERLAP_GAP = 2

function verticalClearanceX(a: VerticalConnectionLayoutItem, b: VerticalConnectionLayoutItem): number {
  let required = 0
  if (a.topY < b.bottomY - 1.5 && b.topY < a.bottomY - 1.5) {
    required = Math.max(required, (a.lineWidth + b.lineWidth) / 2 + VERTICAL_OVERLAP_GAP)
  }
  const ar = a.markerOuterRadius ?? 0
  const br = b.markerOuterRadius ?? 0
  if (ar > 0 && br > 0 && a.markerY !== undefined && b.markerY !== undefined) {
    const dy = Math.abs(a.markerY - b.markerY)
    const sum = ar + br + VERTICAL_OVERLAP_GAP
    if (dy < sum) required = Math.max(required, Math.sqrt(sum * sum - dy * dy) + 0.5)
  }
  if (ar > 0 && a.markerY !== undefined && a.markerY + ar + VERTICAL_OVERLAP_GAP > b.topY && a.markerY - ar - VERTICAL_OVERLAP_GAP < b.bottomY) {
    required = Math.max(required, ar + b.lineWidth / 2 + VERTICAL_OVERLAP_GAP)
  }
  if (br > 0 && b.markerY !== undefined && b.markerY + br + VERTICAL_OVERLAP_GAP > a.topY && b.markerY - br - VERTICAL_OVERLAP_GAP < a.bottomY) {
    required = Math.max(required, br + a.lineWidth / 2 + VERTICAL_OVERLAP_GAP)
  }
  return required
}

/**
 * 竖直同素数限连接线防重叠布局：自下而上保留下方线段原位，上方重叠线段（含中点空心圆）向音符中心偏移错开。
 */
export function resolveVerticalConnectionOffsets(items: readonly VerticalConnectionLayoutItem[]): number[] {
  const result = items.map(item => item.baseX)
  const byLimit = new Map<number, number[]>()
  items.forEach((item, index) => {
    const group = byLimit.get(item.limit)
    if (group) group.push(index)
    else byLimit.set(item.limit, [index])
  })
  for (const indices of byLimit.values()) {
    if (indices.length < 2) continue
    // SVG Y 越大越靠下；自下而上（bottomY 从大到小，同底时 topY 从大到小即先放较矮者）。
    indices.sort((i, j) => (items[j].bottomY - items[i].bottomY) || (items[j].topY - items[i].topY) || (i - j))
    const placed: Array<{ index: number; x: number }> = []
    for (const index of indices) {
      const item = items[index]
      const noteWidth = Math.max(0, item.noteRight - item.noteLeft)
      const inset = Math.min(item.lineWidth / 2, noteWidth / 2)
      const minX = item.noteLeft + inset
      const maxX = item.noteRight - inset
      const centerX = (item.noteLeft + item.noteRight) / 2
      const centered = Math.abs(item.baseX - centerX) <= 0.5
      const primaryDir = item.baseX > centerX ? -1 : 1
      const collidesAt = (candidateX: number): { blockerX: number; clearance: number } | null => {
        for (const other of placed) {
          const clearance = verticalClearanceX(item, items[other.index])
          if (clearance > 0 && Math.abs(candidateX - other.x) < clearance - 0.1) {
            return { blockerX: other.x, clearance }
          }
        }
        return null
      }
      const searchInDir = (dir: number): number | null => {
        let candidate = item.baseX
        for (let step = 0; step < 16; step++) {
          const hit = collidesAt(candidate)
          if (!hit) return candidate
          const next = dir < 0 ? hit.blockerX - hit.clearance : hit.blockerX + hit.clearance
          if (dir < 0 ? next >= candidate - 0.1 : next <= candidate + 0.1) candidate += dir * hit.clearance
          else candidate = next
          if (candidate < minX - 0.5 || candidate > maxX + 0.5) return null
        }
        return null
      }
      let chosen = item.baseX
      if (collidesAt(chosen)) {
        const first = searchInDir(primaryDir)
        if (first !== null) {
          chosen = first
        } else if (centered) {
          const alt = searchInDir(-primaryDir)
          chosen = alt !== null ? alt : clampX(centerX, minX, maxX)
        } else {
          // 音符极窄时尽量朝中心错开，避免越出音符范围。
          const hit = collidesAt(chosen)!
          const nudged = primaryDir < 0 ? hit.blockerX - hit.clearance : hit.blockerX + hit.clearance
          chosen = clampX(nudged, minX, maxX)
        }
      }
      result[index] = chosen
      placed.push({ index, x: chosen })
    }
  }
  return result
}

function clampX(value: number, min: number, max: number): number {
  return min <= max ? Math.max(min, Math.min(max, value)) : (min + max) / 2
}

export function centsOf(ratio: RatioSpec): number {
  return 1200 * Math.log2(ratioValue(ratio))
}

function octaveReducedKey(ratio: RatioSpec): string {
  let n = ratio.direction === 'up' ? ratio.numerator : ratio.denominator
  let d = ratio.direction === 'up' ? ratio.denominator : ratio.numerator
  while (n / d >= 2) d *= 2
  while (n / d < 1) n *= 2
  ;[n, d] = normalizeRatio(n, d)
  return `${n}/${d}`
}

export function intervalName(ratio?: RatioSpec): string {
  if (!ratio) return '独立基音'
  const [n, d] = normalizeRatio(ratio.numerator, ratio.denominator)
  const exactKey = ratio.direction === 'up' ? `${n}/${d}` : `${d}/${n}`
  const base = INTERVAL_NAMES.get(exactKey) ?? INTERVAL_NAMES.get(octaveReducedKey(ratio)) ?? `${primeLimit(ratio)} 限纯律音程`
  return ratio.direction === 'down' && !base.startsWith('下行') ? `下行${base}` : base
}

export function ratioLabel(ratio: RatioSpec): string {
  const sign = ratio.direction === 'down' ? '↓' : '↑'
  return `${sign}${ratio.numerator}/${ratio.denominator}`
}

export function ratioDescription(ratio: RatioSpec): string {
  const limit = primeLimit(ratio)
  const colorName = COLOR_NAMES[limit] ?? '亮色'
  return `${ratio.numerator}/${ratio.denominator} · ${Math.abs(centsOf(ratio)).toFixed(3)} 音分 · ${limit} 限（${colorName}）`
}
