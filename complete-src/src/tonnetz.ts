import { primeFactors, PRIME_COLORS } from './ratio'
import { pitchClassSpelling, spellPrimeExponentsFromPitch, TONIC_NAMES } from './tuning'
import type { RatioSpec } from './types'

export interface GeneratorRatio {
  numerator: number
  denominator: number
  label: string
}

export interface TonnetzPreset {
  id: string
  label: string
  x: GeneratorRatio
  y: GeneratorRatio
}

export type TonnetzRelationKind = 'P' | 'L' | 'R' | 'rootX' | 'rootY'

export interface TonnetzRelationStyle {
  kind: TonnetzRelationKind
  color: string
  dash: readonly number[]
}

export interface TonnetzAnchor {
  frequency: number
  step: string
  accidental: number
  octave: number
  label?: string
}

export interface TonnetzPitchNode {
  i: number
  j: number
  key: string
  spelling: string
  octave: number
  displayName: string
  pitchClassName: string
  primeLimit: number
  color: string
  exactRatio: number
  /** 兼容旧调用，等于 exactRatio。 */
  readonly reducedRatio: number
  cents: number
  frequency: number
  audible: boolean
  ratioText: string
  ratioFromAnchor?: RatioSpec
}

export type TonnetzTriadKind = 'otonal' | 'utonal'

export interface TonnetzChordShape {
  id: string
  name: string
  suffix: string
  offsets: ReadonlyArray<readonly [number, number]>
  color: string
  defaultVisible: boolean
  builtin?: boolean
  baseTriad?: TonnetzTriadKind
}

export interface TonnetzChord {
  id: string
  shapeId: string
  shapeName: string
  color: string
  i: number
  j: number
  cx: number
  cy: number
  label: string
  displayName: string
  rootKey: string
  vertices: TonnetzPitchNode[]
  /** 晶格坐标系中逆时针排列的凸包。 */
  polygonVertices: TonnetzPitchNode[]
  /** 按实际频率升序排列。 */
  frequencies: number[]
  audible: boolean
  harmonicRatio: string
  ratioSummary: string
  baseTriad?: TonnetzTriadKind
}

export interface TonnetzTriad extends TonnetzChord {
  kind: TonnetzTriadKind
  vertices: [TonnetzPitchNode, TonnetzPitchNode, TonnetzPitchNode]
  frequencies: [number, number, number]
  /** 其余两声部按频率升序排列的音程大小，方向由根音位置决定。 */
  ratiosFromRoot: [Pick<RatioSpec, 'numerator' | 'denominator'>, Pick<RatioSpec, 'numerator' | 'denominator'>]
}

export const BUILTIN_TONNETZ_CHORD_SHAPES: ReadonlyArray<TonnetzChordShape> = [
  { id: 'triad-o', name: '大三', suffix: '', offsets: [[0, 0], [1, 0], [0, 1]],
    color: '#f2c16b', defaultVisible: true, builtin: true, baseTriad: 'otonal' },
  { id: 'triad-u', name: '小三', suffix: 'm', offsets: [[0, 1], [1, 0], [1, 1]],
    color: '#6fb6ff', defaultVisible: true, builtin: true, baseTriad: 'utonal' },
  { id: 'maj7', name: '大七', suffix: 'maj7', offsets: [[0, 0], [1, 0], [0, 1], [1, 1]],
    color: '#6cd985', defaultVisible: false, builtin: true },
  { id: 'm7', name: '小七', suffix: 'm7', offsets: [[0, 1], [1, 0], [1, 1], [2, 0]],
    color: '#b598ee', defaultVisible: false, builtin: true },
  { id: 'dom7', name: '属七', suffix: '7', offsets: [[0, 0], [1, 0], [0, 1], [2, -1]],
    color: '#f27992', defaultVisible: false, builtin: true },
  { id: 'mMaj7', name: '小大七', suffix: 'mMaj7', offsets: [[0, 1], [1, 0], [1, 1], [1, 2]],
    color: '#ed9877', defaultVisible: false, builtin: true },
  { id: 'add9', name: '加九', suffix: 'add9', offsets: [[0, 0], [1, 0], [0, 1], [2, 0]],
    color: '#5ce8b8', defaultVisible: false, builtin: true }
]

export interface TonnetzChordEdge {
  kind: TonnetzRelationKind
  fromId: string
  toId: string
  x1: number
  y1: number
  x2: number
  y2: number
}

export const TONNETZ_RELATION_STYLES: ReadonlyArray<TonnetzRelationStyle> = [
  { kind: 'P', color: '#f2c16b', dash: [7, 4] },
  { kind: 'L', color: '#6fb6ff', dash: [3, 3] },
  { kind: 'R', color: '#f27992', dash: [7, 3, 1.8, 3] },
  { kind: 'rootX', color: '#6cd985', dash: [1.8, 3.2] },
  { kind: 'rootY', color: '#b598ee', dash: [9, 3, 2, 3, 2, 3] }
]

export const TONNETZ_PRESETS: ReadonlyArray<TonnetzPreset> = [
  { id: '3x5', label: '3/2 × 5/4', x: makeGen(3, 2), y: makeGen(5, 4) },
  { id: '5x3', label: '5/4 × 3/2', x: makeGen(5, 4), y: makeGen(3, 2) },
  { id: '3x6', label: '3/2 × 6/5', x: makeGen(3, 2), y: makeGen(6, 5) },
  { id: '3x7', label: '3/2 × 7/4', x: makeGen(3, 2), y: makeGen(7, 4) },
  { id: '5x7', label: '5/4 × 7/4', x: makeGen(5, 4), y: makeGen(7, 4) },
  { id: '3x11', label: '3/2 × 11/8', x: makeGen(3, 2), y: makeGen(11, 8) },
  { id: '5x11', label: '5/4 × 11/8', x: makeGen(5, 4), y: makeGen(11, 8) },
  { id: '7x11', label: '7/4 × 11/8', x: makeGen(7, 4), y: makeGen(11, 8) },
  { id: '3x13', label: '3/2 × 13/8', x: makeGen(3, 2), y: makeGen(13, 8) }
]

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

function bigGcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b]
  return a
}

function makeGen(n: number, d: number): GeneratorRatio {
  return { numerator: n, denominator: d, label: `${n}/${d}` }
}

/** 只约去公因子，保留生程的方向和完整音程。 */
export function parseGeneratorRatio(raw: string): GeneratorRatio | null {
  const match = /^(\d+)\s*[:：/÷]\s*(\d+)$/.exec(raw.trim())
  if (!match) return null
  const n = BigInt(match[1]), d = BigInt(match[2])
  if (!n || !d || n === d) return null
  const g = bigGcd(n, d)
  if (n / g > MAX_SAFE || d / g > MAX_SAFE) return null
  return makeGen(Number(n / g), Number(d / g))
}

/** 图例中显示精确的音律学乘除/变换名称。 */
export function relationDisplayLabel(kind: TonnetzRelationKind, genX: GeneratorRatio, genY: GeneratorRatio): string {
  switch (kind) {
    case 'P': return 'P'
    case 'L': return 'L'
    case 'R': return 'R'
    case 'rootX': return `×/÷ ${genX.label}`
    case 'rootY': return `×/÷ ${genY.label}`
  }
}

type Reflection = 'P' | 'L' | 'R'

// 五限三和弦按共同五度、小三度、大三度识别 P/L/R（含转位）。
// 其他生程保留水平、对角、竖直的几何约定。对角边取高音与低音之比。
function reflectionEdges(x: GeneratorRatio, y: GeneratorRatio) {
  const a = BigInt(x.numerator) * BigInt(y.denominator)
  const b = BigInt(y.numerator) * BigInt(x.denominator)
  const g = bigGcd(a, b)
  const diagonal = a >= b ? `${a / g}/${b / g}` : `${b / g}/${a / g}`
  const edges = [
    { name: '水平', interval: x.label, di: 0, dj: -1, kind: 'P' as Reflection },
    { name: '对角', interval: diagonal, di: 0, dj: 0, kind: 'L' as Reflection },
    { name: '竖直', interval: y.label, di: -1, dj: 0, kind: 'R' as Reflection }
  ]
  const conventional: Record<string, Reflection> = {
    '3/2': 'P', '4/3': 'P', '6/5': 'L', '5/3': 'L', '5/4': 'R', '8/5': 'R'
  }
  const kinds = edges.map(edge => conventional[edge.interval])
  if (kinds.every(Boolean) && new Set(kinds).size === 3) {
    edges.forEach((edge, index) => { edge.kind = kinds[index] })
  }
  return edges
}

export function relationTooltip(kind: TonnetzRelationKind, genX: GeneratorRatio, genY: GeneratorRatio): string {
  if (kind === 'rootX') return `横轴平移：向右 ×${genX.label}，向左 ÷${genX.label}`
  if (kind === 'rootY') return `纵轴平移：向上 ×${genY.label}，向下 ÷${genY.label}`
  const edge = reflectionEdges(genX, genY).find(e => e.kind === kind)!
  return `${kind} 变换：跨${edge.name}边翻转，保留共同音程 ${edge.interval}`
}

/** 有向邻接边标签：从当前焦点和弦出发，区分向右/上（×）与向左/下（÷）。 */
export function directedEdgeTag(edge: TonnetzChordEdge, focusedTriadId: string, genX: GeneratorRatio, genY: GeneratorRatio): string {
  const forward = edge.fromId === focusedTriadId
  switch (edge.kind) {
    case 'P': return 'P'
    case 'L': return 'L'
    case 'R': return 'R'
    case 'rootX': return `${forward ? '×' : '÷'}${genX.label}`
    case 'rootY': return `${forward ? '×' : '÷'}${genY.label}`
  }
}

function superscriptDigits(n: number): string {
  return [...String(n)].map(ch => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(ch)] ?? ch).join('')
}

type Exponents = Map<number, number>
type Fraction = readonly [bigint, bigint]

function generatorPrimeMap(gen: GeneratorRatio): Exponents {
  const map = new Map(primeFactors(gen.numerator))
  for (const [p, e] of primeFactors(gen.denominator)) map.set(p, (map.get(p) ?? 0) - e)
  return map
}

function latticeExponents(genX: GeneratorRatio, genY: GeneratorRatio) {
  const x = generatorPrimeMap(genX), y = generatorPrimeMap(genY)
  const primes = [...new Set([...x.keys(), ...y.keys()])].sort((a, b) => a - b)
  return (i: number, j: number): Exponents => {
    const result = new Map<number, number>()
    for (const p of primes) {
      const e = i * (x.get(p) ?? 0) + j * (y.get(p) ?? 0)
      if (e) result.set(p, e)
    }
    return result
  }
}

// 各质因数只在分子或分母的一侧出现，所得分数已经最简。
function fraction(exponents: Exponents): Fraction {
  let n = 1n, d = 1n
  for (const [p, e] of exponents) {
    if (e > 0) n *= BigInt(p) ** BigInt(e)
    else d *= BigInt(p) ** BigInt(-e)
  }
  return [n, d]
}

function fractionValue(n: bigint, d: bigint): number {
  if (n <= MAX_SAFE && d <= MAX_SAFE) return Number(n) / Number(d)
  // 先在整数域确定二进制数量级，再按双精度的最低有效位就近舍入，避免大分数溢出。
  let exponent = n.toString(2).length - d.toString(2).length
  if (exponent >= 0 ? n < (d << BigInt(exponent)) : (n << BigInt(-exponent)) < d) exponent--
  if (exponent > 1023) return Infinity
  const unit = Math.max(-1074, exponent - 52)
  if (unit < 0) n <<= BigInt(-unit)
  else d <<= BigInt(unit)
  let significand = n / d
  const twiceRemainder = 2n * (n % d)
  if (twiceRemainder > d || (twiceRemainder === d && significand % 2n)) significand++
  return Number(significand) * 2 ** unit
}

function ratioSpec(n: bigint, d: bigint): RatioSpec | null {
  if (n > MAX_SAFE || d > MAX_SAFE) return null
  return n >= d
    ? { numerator: Number(n), denominator: Number(d), direction: 'up' }
    : { numerator: Number(d), denominator: Number(n), direction: 'down' }
}

function tonicAnchor(tonicPitchClass: number, tonicHz: number): TonnetzAnchor {
  const pc = ((tonicPitchClass % 12) + 12) % 12
  const frequency = tonicHz > 0 && Number.isFinite(tonicHz) ? tonicHz : 261.625565
  const octave = Math.round((69 + 12 * Math.log2(frequency / 440) - pc) / 12) - 1
  return { frequency, step: TONIC_NAMES[pc][0], accidental: pitchClassSpelling(pc, 0).accidental, octave }
}

function makeNode(i: number, j: number, anchor: TonnetzAnchor, ex: Exponents): TonnetzPitchNode {
  const { spelling, octave, primeLimit } = spellPrimeExponentsFromPitch(anchor, ex)
  const [n, d] = fraction(ex)
  const exactRatio = fractionValue(n, d)
  const frequency = anchor.frequency * exactRatio
  const ratioText = n <= 999999n && d <= 999999n
    ? `${n}/${d}`
    : [...ex].map(([p, e]) => `${p}^${e}`).join('·')
  const originLabel = i === 0 && j === 0 ? anchor.label : undefined
  const suffix = primeLimit >= 5 ? superscriptDigits(primeLimit) : originLabel?.match(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/)?.[0] ?? ''
  return {
    i, j, key: `${i},${j}`, spelling, octave, primeLimit,
    displayName: originLabel ?? spelling + octave + suffix,
    pitchClassName: spelling + suffix,
    color: primeLimit <= 1 ? '#e8e7f2' : PRIME_COLORS[primeLimit] ?? `hsl(${(primeLimit * 137.507764) % 360} 86% 78%)`,
    exactRatio, reducedRatio: exactRatio, cents: 1200 * Math.log2(exactRatio), frequency,
    audible: Number.isFinite(frequency) && frequency >= 8 && frequency <= 24000,
    ratioText, ratioFromAnchor: n === d ? undefined : ratioSpec(n, d) ?? undefined
  }
}

export function buildTonnetzNode(
  i: number, j: number, tonicPitchClass: number, tonicHz: number,
  genX: GeneratorRatio, genY: GeneratorRatio, anchor?: TonnetzAnchor
): TonnetzPitchNode {
  return makeNode(i, j, anchor ?? tonicAnchor(tonicPitchClass, tonicHz), latticeExponents(genX, genY)(i, j))
}

type Point = readonly [number, number]

/** 从最下行的最左点起算。未组成图形时返回空数组。 */
export function normalizeCustomChordOffsets(points: ReadonlyArray<Point>): Array<[number, number]> {
  const unique = new Map<string, Point>()
  for (const [i, j] of points) {
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) return []
    unique.set(`${i},${j}`, [i, j])
  }
  if (unique.size < 2) return []
  const sorted = [...unique.values()].sort(([i, j], [x, y]) => j - y || i - x)
  const [x, y] = sorted[0]
  return sorted.map(([i, j]) => [i - x, j - y])
}

// 凸包与谐波比都具有平移不变性，每种图形在整个网格上只计算一次。
function hullIndices(points: readonly Point[]): number[] {
  const order = points.map((_, k) => k).sort((a, b) => points[a][0] - points[b][0] || points[a][1] - points[b][1])
  function half(indices: number[]) {
    const hull: number[] = []
    for (const k of indices) {
      const [x, y] = points[k]
      while (hull.length >= 2) {
        const [a, b] = points[hull[hull.length - 2]]
        const [c, d] = points[hull[hull.length - 1]]
        if ((c - a) * (y - b) > (d - b) * (x - a)) break
        hull.pop()
      }
      hull.push(k)
    }
    hull.pop()
    return hull
  }
  return [...half(order), ...half(order.reverse())]
}

// 精确识别原位及转位，只确定功能根音，不移动任何声部。
function analyzeTriadTemplate(kind: TonnetzTriadKind, harmonicRatio: string, order: number[]) {
  switch (harmonicRatio) {
    case '4:5:6': return { rootIdx: order[0], quality: 'major' }
    case '5:6:8': return { rootIdx: order[2], quality: 'major' }
    case '3:4:5': return { rootIdx: order[1], quality: 'major' }
    case '10:12:15': return { rootIdx: order[0], quality: 'minor' }
    case '12:15:20': return { rootIdx: order[2], quality: 'minor' }
    case '15:20:24': return { rootIdx: order[1], quality: 'minor' }
    default: return { rootIdx: kind === 'otonal' ? 0 : 2, quality: kind }
  }
}

function chordTemplate(shape: TonnetzChordShape, exponents: ReturnType<typeof latticeExponents>) {
  const fractions = shape.offsets.map(([i, j]) => fraction(exponents(i, j)))
  const common = fractions.reduce((lcm, [, d]) => lcm / bigGcd(lcm, d) * d, 1n)
  const voices = fractions.map(([n, d]) => n * (common / d))
  const divisor = voices.reduce(bigGcd)
  const order = voices.map((_, k) => k).sort((a, b) => voices[a] < voices[b] ? -1 : voices[a] > voices[b] ? 1 : 0)
  const harmonicRatio = order.map(k => voices[k] / divisor).join(':')
  const { rootIdx, quality } = shape.baseTriad
    ? analyzeTriadTemplate(shape.baseTriad, harmonicRatio, order)
    : { rootIdx: 0, quality: undefined }
  const root = voices[rootIdx]
  const intervals = order.map((k): Fraction => {
    const g = bigGcd(voices[k], root)
    return [voices[k] / g, root / g]
  })
  const summary = intervals.map(([n, d]) => n === d ? '1' : `${n}/${d}`).join(' : ')
  const ratioSummary = `${harmonicRatio}  (${summary})`
  const hull = hullIndices(shape.offsets)
  const prefix = shape.baseTriad === 'otonal' ? 'O' : shape.baseTriad === 'utonal' ? 'U' : shape.id
  const ratiosFromRoot = shape.baseTriad ? intervals.flatMap(([n, d], index) => {
    if (order[index] === rootIdx) return []
    const ratio = ratioSpec(n, d)
    if (!ratio) throw new RangeError('三和弦音程超出安全整数范围')
    return [{ numerator: ratio.numerator, denominator: ratio.denominator }]
  }) as TonnetzTriad['ratiosFromRoot'] : undefined
  return { shape, order, rootIdx, quality, harmonicRatio, ratioSummary, hull, prefix, ratiosFromRoot }
}

function makeChord(template: ReturnType<typeof chordTemplate>, i: number, j: number, vertices: TonnetzPitchNode[]): TonnetzChord {
  const { shape, order, rootIdx, harmonicRatio, ratioSummary, hull, prefix } = template
  const root = vertices[rootIdx]
  return {
    id: `${prefix}:${i},${j}`, shapeId: shape.id, shapeName: shape.name, color: shape.color,
    i, j, rootKey: root.key, vertices,
    cx: vertices.reduce((sum, v) => sum + v.i, 0) / vertices.length,
    cy: vertices.reduce((sum, v) => sum + v.j, 0) / vertices.length,
    label: root.spelling + shape.suffix, displayName: root.pitchClassName + shape.suffix,
    polygonVertices: hull.map(k => vertices[k]),
    frequencies: order.map(k => vertices[k].frequency),
    audible: vertices.every(v => v.audible),
    harmonicRatio, ratioSummary, baseTriad: shape.baseTriad
  }
}

function makeTriad(chord: TonnetzChord, template: ReturnType<typeof chordTemplate>): TonnetzTriad {
  const { quality, rootIdx, ratiosFromRoot } = template
  const root = chord.vertices[rootIdx]
  const name = root.primeLimit > 5 ? root.pitchClassName : root.spelling
  const format = (pitch: string) => quality === 'major' ? pitch : quality === 'minor' ? pitch.toLowerCase() + 'm'
    : `${template.prefix}·${root.pitchClassName}`
  return {
    ...chord, label: format(name), displayName: format(root.pitchClassName),
    kind: quality === 'utonal' || quality === 'minor' ? 'utonal' : 'otonal',
    vertices: chord.vertices as TonnetzTriad['vertices'],
    frequencies: chord.frequencies as TonnetzTriad['frequencies'],
    ratiosFromRoot: ratiosFromRoot!
  }
}

export function previewCustomChordShape(
  points: ReadonlyArray<Point>, anchor: TonnetzAnchor, genX: GeneratorRatio, genY: GeneratorRatio
): TonnetzChord | null {
  const offsets = normalizeCustomChordOffsets(points)
  if (!offsets.length) return null
  const shape = { id: 'custom', name: '自定义', suffix: '', color: '#5ce8b8', defaultVisible: false, offsets }
  const exponents = latticeExponents(genX, genY)
  const vertices = offsets.map(([i, j]) => makeNode(i, j, anchor, exponents(i, j)))
  return makeChord(chordTemplate(shape, exponents), 0, 0, vertices)
}

/** 指定的父音须在图形内，否则使用和弦根音。任一连线无法精确表示时整体返回 null。 */
export function buildChordVoicing(
  chord: TonnetzChord, genX: GeneratorRatio, genY: GeneratorRatio, anchorNodeKey?: string
): { rootNode: TonnetzPitchNode; links: Array<{ node: TonnetzPitchNode; fromKey: string; ratio: RatioSpec }> } | null {
  const rootNode = chord.vertices.find(v => v.key === anchorNodeKey) ?? chord.vertices.find(v => v.key === chord.rootKey)
  if (!rootNode) return null
  const exponents = latticeExponents(genX, genY)
  const links = []
  for (const node of chord.vertices) {
    if (node.key === rootNode.key) continue
    const ratio = ratioSpec(...fraction(exponents(node.i - rootNode.i, node.j - rootNode.j)))
    if (!ratio) return null
    links.push({ node, fromKey: rootNode.key, ratio })
  }
  return { rootNode, links }
}

export function tonnetzChordName(triad: TonnetzTriad): string {
  return triad.displayName
}

/** 旧 UI 可能整体移调 frequencies，按原始顶点的音高顺序取出对应声部。 */
export function tonnetzVoicing(triad: TonnetzTriad) {
  const sorted = [...triad.vertices].sort((a, b) => a.frequency - b.frequency)
  const rootIndex = sorted.findIndex(v => v.key === triad.rootKey)
  return {
    root: triad.frequencies[rootIndex],
    children: triad.ratiosFromRoot.map(({ numerator, denominator }, index) => {
      const down = index < rootIndex
      const ratio: RatioSpec = { numerator, denominator, direction: down ? 'down' : 'up' }
      return { frequency: triad.frequencies[down ? index : index + 1], ratio }
    })
  }
}

export function tonnetzStep(edges: readonly TonnetzChordEdge[], from: string, to: string, x: GeneratorRatio, y: GeneratorRatio): string | null {
  const edge = edges.find(e => (e.fromId === from && e.toId === to) || (e.fromId === to && e.toId === from))
  return edge ? directedEdgeTag(edge, from, x, y) : null
}

export function buildTonnetzGrid(options: {
  iMin: number
  iMax: number
  jMin: number
  jMax: number
  tonicPitchClass: number
  tonicHz: number
  genX: GeneratorRatio
  genY: GeneratorRatio
  anchor?: TonnetzAnchor
  shapes?: ReadonlyArray<TonnetzChordShape>
}) {
  const { iMin, iMax, jMin, jMax, genX, genY } = options
  const anchor = options.anchor ?? tonicAnchor(options.tonicPitchClass, options.tonicHz)
  const exponents = latticeExponents(genX, genY)
  const nodes: TonnetzPitchNode[] = []
  const nodeMap = new Map<string, TonnetzPitchNode>()
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const node = makeNode(i, j, anchor, exponents(i, j))
      nodes.push(node)
      nodeMap.set(node.key, node)
    }
  }

  const chords: TonnetzChord[] = []
  const chordMap = new Map<string, TonnetzChord>()
  const triads: TonnetzTriad[] = []
  const triadMap = new Map<string, TonnetzTriad>()
  const shapes = options.shapes ?? BUILTIN_TONNETZ_CHORD_SHAPES.filter(s => s.defaultVisible)
  const templates = shapes.filter(s => s.offsets.length >= 2).map(s => chordTemplate(s, exponents))
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      for (const template of templates) {
        const vertices: TonnetzPitchNode[] = []
        for (const [di, dj] of template.shape.offsets) {
          const node = nodeMap.get(`${i + di},${j + dj}`)
          if (!node) break
          vertices.push(node)
        }
        if (vertices.length !== template.shape.offsets.length) continue
        let chord = makeChord(template, i, j, vertices)
        if (template.shape.baseTriad) {
          const triad = makeTriad(chord, template)
          triads.push(triad)
          triadMap.set(triad.id, triad)
          chord = triad
        }
        chords.push(chord)
        chordMap.set(chord.id, chord)
      }
    }
  }

  const reflections = reflectionEdges(genX, genY)
  // 5 类同方向和弦连线：P、L、R、横轴平移（×/÷ X）、纵轴平移（×/÷ Y）
  const edges: TonnetzChordEdge[] = []
  const pushEdge = (kind: TonnetzRelationKind, from: TonnetzTriad | undefined, to: TonnetzTriad | undefined) => {
    if (!from || !to) return
    edges.push({ kind, fromId: from.id, toId: to.id, x1: from.cx, y1: from.cy, x2: to.cx, y2: to.cy })
  }
  for (let j = jMin; j < jMax; j++) {
    for (let i = iMin; i < iMax; i++) {
      const o = triadMap.get(`O:${i},${j}`)
      const u = triadMap.get(`U:${i},${j}`)
      for (const { kind, di, dj } of reflections) {
        pushEdge(kind, o, triadMap.get(`U:${i + di},${j + dj}`))
      }
      // 横轴平移：向右 ×X，向左 ÷X
      pushEdge('rootX', o, triadMap.get(`O:${i + 1},${j}`))
      pushEdge('rootX', u, triadMap.get(`U:${i + 1},${j}`))
      // 纵轴平移：向上 ×Y，向下 ÷Y
      pushEdge('rootY', o, triadMap.get(`O:${i},${j + 1}`))
      pushEdge('rootY', u, triadMap.get(`U:${i},${j + 1}`))
    }
  }

  return { nodes, nodeMap, triads, triadMap, edges, chords, chordMap }
}

/** 第四参可直接传 grid.chords。旧调用仍可传 grid.triads 和音分容差。 */
export function matchFrequenciesOnTonnetz(
  frequencies: ReadonlyArray<number>,
  tonicHz: number,
  nodes: ReadonlyArray<TonnetzPitchNode>,
  triads: ReadonlyArray<TonnetzChord>,
  toleranceCents: number | ReadonlyArray<TonnetzChord> = 8,
  chords: ReadonlyArray<TonnetzChord> = triads
): { activeNodeKeys: Set<string>; activeTriadIds: Set<string>; activeChordIds: Set<string> } {
  const tolerance = typeof toleranceCents === 'number' ? toleranceCents : 8
  if (typeof toleranceCents !== 'number') chords = toleranceCents
  const activeNodeKeys = new Set<string>()
  const origin = nodes.find(node => node.i === 0 && node.j === 0)
  const baseHz = origin?.frequency ?? (tonicHz > 0 && Number.isFinite(tonicHz) ? tonicHz : 261.625565)
  for (const hz of frequencies) {
    if (!(hz > 0) || !Number.isFinite(hz)) continue
    const cents = 1200 * Math.log2(hz / baseHz)
    let best: TonnetzPitchNode | null = null
    let bestDiff = Infinity
    for (const node of nodes) {
      const diff = hz === node.frequency ? 0 : Math.abs(cents - node.cents)
      if (diff <= tolerance && (!best || diff < bestDiff - 1e-8 ||
        (Math.abs(diff - bestDiff) < 1e-8 && Math.hypot(node.i, node.j) < Math.hypot(best.i, best.j)))) {
        bestDiff = diff
        best = node
      }
    }
    if (best) activeNodeKeys.add(best.key)
  }

  const activeTriadIds = new Set<string>()
  const activeChordIds = new Set<string>()
  for (const chord of chords) {
    if (chord.vertices.every(v => activeNodeKeys.has(v.key))) {
      activeChordIds.add(chord.id)
      if (chord.baseTriad) activeTriadIds.add(chord.id)
    }
  }
  return { activeNodeKeys, activeTriadIds, activeChordIds }
}
