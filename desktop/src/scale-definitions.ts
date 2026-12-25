import { parseRatio, primeFactors } from './ratio'
import { meter } from './timing'
import { jiPresetIntervals, LEGACY_PITCH_RATIOS, nearestTunedFrequency, PITCH_MODES, tuningTonicFrequency } from './tuning'
import type { JiProject, RatioSpec, ScaleDefinition, ScaleDegreeNode } from './types'

export interface ResolvedScaleNode extends ScaleDegreeNode {
  numerator: number
  denominator: number
  frequency: number
  octaveRatio: number
  primeLimit: number
  isTonic: boolean
}

export interface ScaleGuideLine {
  frequency: number
  tonic: boolean
  style: 'solid' | 'dashed'
  limit: number
  numerator: number
  denominator: number
}

export interface ScaleDefinitionSegment {
  startBeat: number
  endBeat: number
  definition: ScaleDefinition
}

export interface ScalePresetMeta {
  id: string
  name: string
  buildNodes: () => ScaleDegreeNode[]
}

function child(id: string, parentId: string, n: number, d: number, direction: RatioSpec['direction'] = 'up'): ScaleDegreeNode {
  return { id, parentId, ratio: parseRatio(n, d, direction) }
}

export function buildScaleNodesFromRatios(ratios: ReadonlyArray<readonly [number, number]>): ScaleDegreeNode[] {
  const nodes: ScaleDegreeNode[] = [{ id: 'tonic' }]
  for (const [n, d] of ratios) {
    if (n === d) continue
    try {
      nodes.push(child(`degree-${nodes.length}`, 'tonic', n, d, n < d ? 'down' : 'up'))
    } catch { /* Skip invalid legacy intervals. */ }
  }
  return nodes
}

function modePreset(id: string, name: string): ScalePresetMeta {
  return {
    id, name,
    buildNodes: () => buildScaleNodesFromRatios(PITCH_MODES[id].map(index =>
      id === 'locrian' && index === 6 ? [64, 45] : LEGACY_PITCH_RATIOS[index]))
  }
}

export const SCALE_PRESETS: readonly ScalePresetMeta[] = [
  {
    id: 'ionian', name: '纯律自然大调',
    buildNodes: () => [
      { id: 'root' },
      child('f', 'root', 3, 2, 'down'), child('a', 'f', 5, 4),
      child('e', 'root', 5, 4), child('g', 'root', 3, 2),
      child('b', 'g', 5, 4), child('d', 'g', 3, 2)
    ]
  },
  modePreset('aeolian', '纯律自然小调'),
  modePreset('dorian', '多利亚调式'),
  modePreset('phrygian', '弗里吉亚调式'),
  modePreset('lydian', '利底亚调式'),
  modePreset('mixolydian', '混合利底亚调式'),
  modePreset('locrian', '洛克里亚调式'),
  modePreset('major-pentatonic', '大调五声音阶'),
  modePreset('minor-pentatonic', '小调五声音阶'),
  modePreset('chromatic', '十二音纯律'),
  {
    id: 'pythagorean-major', name: '毕达哥拉斯大调',
    buildNodes: () => [
      { id: 'root' }, child('f', 'root', 3, 2, 'down'),
      child('g', 'root', 3, 2), child('d', 'g', 3, 2), child('a', 'd', 3, 2),
      child('e', 'a', 3, 2), child('b', 'e', 3, 2)
    ]
  },
  {
    id: 'septimal-ji', name: '七限纯律',
    buildNodes: () => buildScaleNodesFromRatios(jiPresetIntervals({
      jiPreset: 'septimal-ji', pitchMode: 'chromatic', pitchTonic: 0, pitchRatios: []
    }).map(({ numerator, denominator }) => [numerator, denominator]))
  }
]

export function buildPresetScaleNodes(presetId: string): ScaleDegreeNode[] {
  return (SCALE_PRESETS.find(preset => preset.id === presetId) ?? SCALE_PRESETS[0]).buildNodes()
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const cleanText = (value: unknown) => typeof value === 'string' ? value.trim() : ''

function cleanRatio(raw: unknown): RatioSpec | undefined {
  if (!isRecord(raw) || typeof raw.numerator !== 'number' || typeof raw.denominator !== 'number'
    || (raw.direction !== 'up' && raw.direction !== 'down')) return
  try { return parseRatio(raw.numerator, raw.denominator, raw.direction) } catch { return }
}

// With one parent per node, cycles and orphans are unreachable from the first root.
// Traverse iteratively so deep chains do not consume the call stack.
function rootedTree(raw: unknown) {
  const byId = new Map<string, ScaleDegreeNode>()
  const children = new Map<string, ScaleDegreeNode[]>()
  const queue: ScaleDegreeNode[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue
    const id = cleanText(item.id), label = cleanText(item.label)
    if (!id || byId.has(id)) continue
    const node: ScaleDegreeNode = { id }
    if (label) node.label = label
    if (item.parentId === undefined) {
      if (queue.length) continue
      queue.push(node)
    } else {
      const parentId = cleanText(item.parentId), ratio = cleanRatio(item.ratio)
      if (!parentId || !ratio || parentId === id) continue
      node.parentId = parentId
      node.ratio = ratio
      const siblings = children.get(parentId) ?? []
      siblings.push(node)
      children.set(parentId, siblings)
    }
    byId.set(id, node)
  }
  for (const node of queue) {
    for (const next of children.get(node.id) ?? []) queue.push(next)
  }
  const reachable = new Set(queue)
  return { ordered: queue, nodes: [...byId.values()].filter(node => reachable.has(node)) }
}

function normalizeDefinition(raw: Record<string, unknown>): ScaleDefinition {
  const name = cleanText(raw.name), presetId = cleanText(raw.presetId)
  const { bar, tonicHz } = raw
  const nodes = raw.nodes === undefined && presetId ? buildPresetScaleNodes(presetId) : rootedTree(raw.nodes).nodes
  const definition: ScaleDefinition = {
    id: cleanText(raw.id), kind: 'scale',
    bar: typeof bar === 'number' && Number.isSafeInteger(Math.round(bar)) ? Math.max(1, Math.round(bar)) : 1,
    nodes: nodes.length ? nodes : [{ id: 'tonic' }]
  }
  if (name) definition.name = name
  if (presetId) definition.presetId = presetId
  if (typeof tonicHz === 'number' && tonicHz >= 8 && tonicHz <= 24000) definition.tonicHz = tonicHz
  return definition
}

export function createScaleDefinition(options: {
  id: string
  bar: number
  name?: string
  tonicHz?: number
  presetId?: string
  nodes?: ScaleDegreeNode[]
}): ScaleDefinition {
  return normalizeDefinition(options)
}

export function sanitizeScaleDefinitions(raw: unknown): ScaleDefinition[] {
  if (!Array.isArray(raw)) return []
  const definitions: ScaleDefinition[] = []
  for (const item of raw) {
    if (!isRecord(item) || item.kind !== 'scale' || !cleanText(item.id)
      || typeof item.bar !== 'number' || !Number.isSafeInteger(item.bar) || item.bar < 1) continue
    definitions.push(normalizeDefinition(item))
  }
  return definitions.sort((a, b) => a.bar - b.bar)
}

interface ExactRatio {
  n: bigint
  d: bigint
  powers: Map<number, number>
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b]
  return a
}

function derive(parent: ExactRatio, ratio: RatioSpec): ExactRatio {
  const { numerator, denominator, direction } = ratio
  const [n, d] = direction === 'up' ? [numerator, denominator] : [denominator, numerator]
  // Factor only individual edges. Factoring the rounded Number of a long
  // product would lose primes, including those cancelled later in the chain.
  const powers = new Map(parent.powers)
  for (const [prime, count] of primeFactors(n)) powers.set(prime, (powers.get(prime) ?? 0) + count)
  for (const [prime, count] of primeFactors(d)) powers.set(prime, (powers.get(prime) ?? 0) - count)
  for (const [prime, count] of powers) if (!count) powers.delete(prime)
  // Both inputs are reduced, so only opposite terms can cancel. Keep one
  // operand of each GCD small even for chains thousands of nodes deep.
  const up = BigInt(n), down = BigInt(d)
  const a = gcd(parent.n, down), b = gcd(parent.d, up)
  return { n: (parent.n / a) * (up / b), d: (parent.d / b) * (down / a), powers }
}

function octaveClass({ n, d }: ExactRatio) {
  // Bit lengths give the octave to within one, even beyond Number.MAX_VALUE.
  const shift = BigInt(n.toString(2).length - d.toString(2).length)
  if (shift > 0n) d <<= shift
  else n <<= -shift
  if (n < d) n *= 2n
  // Octave shifts can only introduce common factors of two. The lowest
  // set bit of n | d is the largest power of two dividing both terms.
  const divisor = (n | d) & -(n | d)
  return { n: n / divisor, d: d / divisor }
}

function quotient(n: bigint, d: bigint): number {
  const top = Number(n), bottom = Number(d)
  if (Number.isFinite(top) && Number.isFinite(bottom)) return top / bottom
  const a = Math.max(0, n.toString(2).length - 54), b = Math.max(0, d.toString(2).length - 54)
  return Number(n >> BigInt(a)) / Number(d >> BigInt(b)) * 2 ** (a - b)
}

function resolveTree(nodes: readonly ScaleDegreeNode[], tonicHz: number) {
  const tree = rootedTree(nodes)
  const ratios = new Map<string, ExactRatio>()
  for (const node of tree.ordered) {
    ratios.set(node.id, node.parentId && node.ratio
      ? derive(ratios.get(node.parentId)!, node.ratio)
      : { n: 1n, d: 1n, powers: new Map() })
  }
  return tree.nodes.map(node => {
    const exact = ratios.get(node.id)!
    const octave = octaveClass(exact)
    const resolved: ResolvedScaleNode = {
      ...node, numerator: Number(exact.n), denominator: Number(exact.d),
      frequency: tonicHz * quotient(exact.n, exact.d),
      octaveRatio: Math.min(2 - Number.EPSILON, quotient(octave.n, octave.d)),
      primeLimit: Math.max(1, ...exact.powers.keys()), isTonic: !node.parentId
    }
    return { resolved, octave }
  })
}

export function resolveScaleNodes(nodes: readonly ScaleDegreeNode[], tonicHz: number): ResolvedScaleNode[] {
  return resolveTree(nodes, tonicHz).map(entry => entry.resolved)
}

export function effectiveScaleDefinitions(project: Pick<JiProject, 'scaleDefinitions'>): ScaleDefinition[] {
  const byBar = new Map<number, ScaleDefinition>()
  for (const definition of project.scaleDefinitions ?? []) byBar.set(definition.bar, definition)
  return [...byBar.values()].sort((a, b) => a.bar - b.bar)
}

export function activeScaleDefinitionAtBeat(
  project: Pick<JiProject, 'signature' | 'scaleDefinitions'>, beat: number
): ScaleDefinition | null {
  const { barLength } = meter(project.signature)
  let active: ScaleDefinition | null = null
  for (const definition of project.scaleDefinitions ?? []) {
    if ((definition.bar - 1) * barLength <= beat + 1e-9 && (!active || definition.bar >= active.bar)) active = definition
  }
  return active
}

export function scaleDefinitionSegments(
  project: Pick<JiProject, 'signature' | 'bars' | 'scaleDefinitions'>, leftBeat: number, rightBeat: number
): ScaleDefinitionSegment[] {
  const { barLength } = meter(project.signature)
  const definitions = effectiveScaleDefinitions(project)
  const segments: ScaleDefinitionSegment[] = []
  if (rightBeat < leftBeat) return segments
  for (const [index, definition] of definitions.entries()) {
    const startBeat = (definition.bar - 1) * barLength
    if (startBeat > rightBeat) break
    const next = definitions[index + 1]
    const endBeat = next ? (next.bar - 1) * barLength : Math.max(rightBeat, project.bars * barLength)
    if (endBeat >= leftBeat) segments.push({ startBeat, endBeat, definition })
  }
  return segments
}

function pitchClasses(definition: ScaleDefinition, tonicHz: number) {
  const entries = resolveTree(definition.nodes, tonicHz)
  const classes = new Map<string, typeof entries[number]>()
  for (const entry of entries) {
    const { resolved, octave } = entry
    const key = `${octave.n}/${octave.d}`
    const previous = classes.get(key)?.resolved
    if (!previous || resolved.isTonic || (!previous.isTonic && resolved.primeLimit < previous.primeLimit)) {
      classes.set(key, entry)
    }
  }
  return [...classes.values()].sort((a, b) => a.resolved.octaveRatio - b.resolved.octaveRatio)
}

export function scaleGuideLinesForDefinition(
  definition: ScaleDefinition, projectTonicHz: number, lowHz: number, highHz: number
): ScaleGuideLine[] {
  const tonic = definition.tonicHz ?? projectTonicHz
  if (!(tonic > 0) || !Number.isFinite(tonic) || !(lowHz > 0) || !Number.isFinite(highHz) || highHz < lowHz) return []
  const classes = pitchClasses(definition, tonic)
  const lines: ScaleGuideLine[] = []
  const first = Math.floor(Math.log2(lowHz) - Math.log2(tonic)) - 1
  const last = Math.ceil(Math.log2(highHz) - Math.log2(tonic))
  for (let cycle = first; cycle <= last; cycle++) {
    const base = tonic * 2 ** cycle
    for (const { resolved, octave } of classes) {
      const frequency = base * resolved.octaveRatio
      if (frequency < lowHz || frequency > highHz) continue
      const limit = resolved.primeLimit
      lines.push({
        frequency, tonic: octave.n === octave.d, limit, style: limit <= 3 ? 'solid' : 'dashed',
        numerator: Number(octave.n), denominator: Number(octave.d)
      })
      if (lines.length === 4096) return lines
    }
  }
  return lines
}

export function snapFrequencyAtBeat(frequency: number, beat: number, project: JiProject): number {
  const definition = activeScaleDefinitionAtBeat(project, beat)
  if (!definition) return project.tuningSystem === 'preset' ? frequency : nearestTunedFrequency(frequency, project)
  if (!(frequency > 0) || !Number.isFinite(frequency)) return frequency
  const tonic = definition.tonicHz ?? tuningTonicFrequency(project)
  const target = Math.min(24000, Math.max(8, frequency))
  let best = frequency, distance = Infinity
  for (const { resolved } of pitchClasses(definition, tonic)) {
    const base = tonic * resolved.octaveRatio
    const cycle = Math.floor(Math.log2(target / base))
    for (const candidate of [base * 2 ** cycle, base * 2 ** (cycle + 1)]) {
      if (candidate < 8 || candidate > 24000) continue
      const delta = Math.abs(Math.log2(frequency) - Math.log2(candidate))
      if (delta < distance || (delta === distance && candidate < best)) {
        best = candidate
        distance = delta
      }
    }
  }
  return best
}
