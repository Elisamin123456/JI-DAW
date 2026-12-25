const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const {
  SCALE_PRESETS, buildPresetScaleNodes, buildScaleNodesFromRatios, createScaleDefinition,
  sanitizeScaleDefinitions, resolveScaleNodes, effectiveScaleDefinitions, activeScaleDefinitionAtBeat,
  scaleDefinitionSegments, scaleGuideLinesForDefinition, snapFrequencyAtBeat
} = require('../src/scale-definitions.ts')
const { sanitizeProject, serializeProject, deserializeProject } = require('../src/project-codec.ts')
const { encodeTrackCode, decodeTrackCode } = require('../src/track-code.ts')
const { LEGACY_PITCH_RATIOS, nearestTunedFrequency, tuningGrid } = require('../src/tuning.ts')

const presetRatios = {
  ionian: ['纯律自然大调', '1/1 9/8 5/4 4/3 3/2 5/3 15/8'],
  aeolian: ['纯律自然小调', '1/1 9/8 6/5 4/3 3/2 8/5 9/5'],
  dorian: ['多利亚调式', '1/1 9/8 6/5 4/3 3/2 5/3 9/5'],
  phrygian: ['弗里吉亚调式', '1/1 16/15 6/5 4/3 3/2 8/5 9/5'],
  lydian: ['利底亚调式', '1/1 9/8 5/4 45/32 3/2 5/3 15/8'],
  mixolydian: ['混合利底亚调式', '1/1 9/8 5/4 4/3 3/2 5/3 9/5'],
  locrian: ['洛克里亚调式', '1/1 16/15 6/5 4/3 64/45 8/5 9/5'],
  'major-pentatonic': ['大调五声音阶', '1/1 9/8 5/4 3/2 5/3'],
  'minor-pentatonic': ['小调五声音阶', '1/1 6/5 4/3 3/2 9/5'],
  chromatic: ['十二音纯律', '1/1 16/15 9/8 6/5 5/4 4/3 45/32 3/2 8/5 5/3 9/5 15/8'],
  'pythagorean-major': ['毕达哥拉斯大调', '1/1 9/8 81/64 4/3 3/2 27/16 243/128'],
  'septimal-ji': ['七限纯律', '1/1 16/15 9/8 7/6 5/4 4/3 7/5 3/2 8/5 5/3 7/4 15/8']
}
const pair = text => text.split('/').map(Number)
const fraction = ({ numerator, denominator }) => numerator + '/' + denominator
const link = (id, parentId, numerator = 3, denominator = 2, direction = 'up') =>
  ({ id, parentId, ratio: { numerator, denominator, direction } })
const def = (id, bar, options) => createScaleDefinition({ id, bar, ...options })
const project = (options = {}) => sanitizeProject({
  version: 2, tracks: [], bars: 8, signature: '4/4', referenceHz: 240, tuningSystem: 'preset',
  pitchMode: 'ionian', scaleDefinitions: [], ...options
})

test('all preset names, octave classes and independent builders', () => {
  assert.deepEqual(SCALE_PRESETS.map(p => p.id).sort(), Object.keys(presetRatios).sort())
  for (const preset of SCALE_PRESETS) {
    const [name, ratios] = presetRatios[preset.id]
    assert.equal(preset.name, name)
    const nodes = buildPresetScaleNodes(preset.id)
    const expected = ratios.split(' ').map(pair).map(([n, d]) => n / d)
    const resolved = resolveScaleNodes(nodes, 240)
    assert.deepEqual(resolved.map(n => n.octaveRatio).sort((a, b) => a - b), expected, preset.id)
    assert.equal(resolved.filter(n => n.isTonic).length, 1)
    assert.equal(nodes.length, expected.length)
    assert.deepEqual(nodes, preset.buildNodes())
    nodes[1].ratio.numerator = 0
    assert.ok(buildPresetScaleNodes(preset.id)[1].ratio.numerator > 0)
  }
  assert.deepEqual(buildPresetScaleNodes('unknown'), buildPresetScaleNodes('ionian'))
  const pyth = buildPresetScaleNodes('pythagorean-major')
  assert.ok(pyth.slice(1).every(n => fraction(n.ratio) === '3/2'))
})

test('Ionian preserves the Ptolemy tree, its actual register and guide styles', () => {
  const scale = def('major', 1, { presetId: 'ionian' })
  assert.deepEqual(scale.nodes, [
    { id: 'root' }, link('f', 'root', 3, 2, 'down'), link('a', 'f', 5, 4), link('e', 'root', 5, 4),
    link('g', 'root'), link('b', 'g', 5, 4), link('d', 'g')
  ])
  const resolved = resolveScaleNodes(scale.nodes, 240)
  assert.deepEqual(resolved.map(fraction), ['1/1', '2/3', '5/6', '5/4', '3/2', '15/8', '9/4'])
  assert.deepEqual(resolved.map(n => n.frequency), [240, 160, 200, 300, 360, 450, 540])
  const lines = scaleGuideLinesForDefinition(scale, 240, 240, 479)
  assert.deepEqual(lines.map(fraction), presetRatios.ionian[1].split(' '))
  assert.deepEqual(lines.map(l => l.style), ['solid', 'solid', 'dashed', 'solid', 'solid', 'dashed', 'dashed'])
})

test('direct children preserve descending ratios, skip unisons and invalid input, and reduce fractions', () => {
  const nodes = buildScaleNodesFromRatios([[1, 1], [4, 4], [6, 4], [4, 6], [0, 1], [-1, 2], [3.1, 2]])
  assert.deepEqual(resolveScaleNodes(nodes, 120).map(fraction), ['1/1', '3/2', '2/3'])
  assert.ok(nodes.slice(1).every(n => n.parentId === nodes[0].id))
  assert.equal(nodes[2].ratio.direction, 'down')
  assert.deepEqual(def('blank', 0), { id: 'blank', bar: 1, kind: 'scale', nodes: [{ id: 'tonic' }] })
})

test('empty and absent definitions leave preset frequencies untouched', () => {
  for (const scaleDefinitions of [[], undefined]) {
    const p = { ...project(), scaleDefinitions }
    assert.deepEqual(effectiveScaleDefinitions(p), [])
    assert.equal(activeScaleDefinitionAtBeat(p, 0), null)
    assert.deepEqual(scaleDefinitionSegments(p, 0, 100), [])
    assert.equal(snapFrequencyAtBeat(251.125, 0, p), 251.125)
  }
})

test('unsorted definitions, same-bar precedence, inclusive beat changes and segment extent', () => {
  const first = def('first', 1), old = def('old', 5), last = def('last', 5, { tonicHz: 300 })
  const p = { ...project(), scaleDefinitions: [old, first, last] }
  assert.deepEqual(effectiveScaleDefinitions(p), [first, last])
  assert.deepEqual(p.scaleDefinitions, [old, first, last])
  for (const beat of [0, 4, 12, 16 - 2e-9]) assert.equal(activeScaleDefinitionAtBeat(p, beat), first)
  for (const beat of [16 - 5e-10, 16, 20, 100]) assert.equal(activeScaleDefinitionAtBeat(p, beat), last)
  assert.equal(snapFrequencyAtBeat(255, 15, p), 240)
  assert.equal(snapFrequencyAtBeat(255, 16, p), 300)
  const a = { definition: first, startBeat: 0, endBeat: 16 }
  const b = { definition: last, startBeat: 16, endBeat: 32 }
  assert.deepEqual(scaleDefinitionSegments(p, 3, 12), [a])
  assert.deepEqual(scaleDefinitionSegments(p, 15, 20), [a, b])
  assert.deepEqual(scaleDefinitionSegments(p, 20, 50), [{ ...b, endBeat: 50 }])
  assert.deepEqual(scaleDefinitionSegments(p, 20, 10), [])
})

test('bar 2 starts after the correct number of quarter notes, with no scale before it', () => {
  for (const [signature, length] of [['4/4', 4], ['3/4', 3], ['6/8', 3], ['5/8', 2.5]]) {
    const p = project({ signature, scaleDefinitions: [def('second', 2), def('third', 3)] })
    assert.equal(activeScaleDefinitionAtBeat(p, length - 0.01), null)
    assert.equal(snapFrequencyAtBeat(251, 0, p), 251)
    assert.equal(activeScaleDefinitionAtBeat(p, length).id, 'second')
    assert.equal(activeScaleDefinitionAtBeat(p, length * 2).id, 'third')
    assert.deepEqual(scaleDefinitionSegments(p, 0, length - 0.01), [])
    assert.deepEqual(scaleDefinitionSegments(p, 0, length).map(s => [s.startBeat, s.endBeat]), [[length, length * 2]])
  }
})

test('prime limits set guide styles, duplicate octaves tile once and endpoints are inclusive', () => {
  const solid = ['1/1', '3/2', '4/3', '9/8', '16/9', '81/64', '32/27']
  const dashed = ['5/4', '6/5', '5/3', '8/5', '15/8', '7/4', '11/8']
  const nodes = buildScaleNodesFromRatios([...solid, ...dashed, '2/1', '1/2', '3/1', '2/3'].map(pair))
  nodes.reverse()
  const scale = def('mixed', 1, { nodes })
  const lines = scaleGuideLinesForDefinition(scale, 240, 120, 480)
  assert.equal(lines.length, 29)
  assert.deepEqual(lines.filter(l => l.tonic).map(l => l.frequency), [120, 240, 480])
  assert.deepEqual(lines.map(l => l.frequency), [...new Set(lines.map(l => l.frequency))].sort((a, b) => a - b))
  for (const line of lines) {
    const key = fraction(line)
    assert.equal(line.tonic, key === '1/1')
    assert.equal(line.style, solid.includes(key) ? 'solid' : 'dashed', key)
    assert.equal(line.limit, ({ '1/1': 1, '7/4': 7, '11/8': 11 })[key] ?? (solid.includes(key) ? 3 : 5))
  }
  assert.deepEqual(scaleGuideLinesForDefinition(scale, 240, 360, 360).map(fraction), ['3/2'])
  for (const [low, high] of [[0, 10], [1, Infinity], [100, 10], [NaN, 440]]) {
    assert.deepEqual(scaleGuideLinesForDefinition(scale, 240, low, high), [])
  }
  assert.equal(scaleGuideLinesForDefinition(scale, 240, 1e-150, 1e150).length, 4096)
})

test('tonic inheritance, overrides, log-distance snapping and frequency bounds', () => {
  const p = project({ scaleDefinitions: [def('inherit', 1), def('override', 2, { tonicHz: 300 })] })
  assert.equal(snapFrequencyAtBeat(241, 0, p), 240)
  assert.equal(snapFrequencyAtBeat(241, 4, p), 300)
  assert.equal(snapFrequencyAtBeat(350, 0, p), 480) // above geometric midpoint, below arithmetic midpoint
  assert.equal(snapFrequencyAtBeat(1, 0, p), 15)
  assert.equal(snapFrequencyAtBeat(25000, 0, p), 15360)
  assert.equal(snapFrequencyAtBeat(0, 0, p), 0)
  assert.deepEqual(p.scaleDefinitions.map(d => scaleGuideLinesForDefinition(d, 240, 200, 400)[0].frequency), [240, 300])
  const legacy = project({ referenceHz: undefined, pitchTonic: 9, scaleDefinitions: [def('a', 1)] })
  assert.ok(Math.abs(snapFrequencyAtBeat(430, 0, legacy) - 440) < 1e-9)
})

test('every non-preset system uses the existing tuning function until a definition starts', () => {
  for (const tuningSystem of ['edo', 'well', 'regular', 'ratio', 'cents']) {
    const tuningIntervals = tuningSystem === 'ratio' ? [{ numerator: 5, denominator: 4 }] :
      tuningSystem === 'cents' ? [{ cents: 400 }] : []
    const p = project({ tuningSystem, tuningIntervals, scaleDefinitions: [def('active', 2, { tonicHz: 333 })] })
    assert.equal(snapFrequencyAtBeat(298, 0, p), nearestTunedFrequency(298, p))
    assert.equal(snapFrequencyAtBeat(298, 4, p), 333)
    assert.deepEqual(project({ tuningSystem, scaleDefinitions: undefined }).scaleDefinitions, [])
  }
})

test('long chains cancel exactly beyond safe integers and even beyond finite Number products', () => {
  const nodes = [{ id: 'root' }]
  const add = (n, d, direction) => nodes.push(link(String(nodes.length), nodes.at(-1).id, n, d, direction))
  for (let i = 0; i < 400; i++) add(11, 10, 'up')
  add(3, 2, 'up')
  for (let i = 0; i < 400; i++) add(11, 10, 'down')
  add(3, 1, 'down')
  add(2, 1, 'up')
  const resolved = resolveScaleNodes(nodes, 240)
  assert.ok(resolved.every(n => n.octaveRatio >= 1 && n.octaveRatio < 2 && Number.isFinite(n.frequency)))
  assert.equal(resolved[400].primeLimit, 11)
  assert.deepEqual(resolved.slice(-3).map(fraction), ['3/2', '1/2', '1/1'])
  assert.deepEqual(resolved.slice(-3).map(n => n.frequency), [360, 120, 240])
  assert.deepEqual(resolved.slice(-3).map(n => n.primeLimit), [3, 2, 1])
  assert.equal(resolved.at(-1).isTonic, false)
})

test('sanitization keeps one root and valid forward references, discarding bad links and cycles', () => {
  const cycle = [link('x', 'y'), link('y', 'x'), link('z', 'y')]
  const nodes = [
    null, { id: '' }, { ...link('ok', 'root', 9, 6), label: ' G ' }, { id: 'root', ratio: {} },
    { id: 'other' }, link('ok', 'root', 5, 4), link('self', 'self'), ...cycle, link('missing', 'no'),
    link('zero', 'root', 0), link('huge', 'root', 1000000001), link('bad', 'root', 3, 2, 'left'),
    { id: 'no-ratio', parentId: 'root' }, link('orphan', 'zero')
  ]
  const valid = [{ ...link('ok', 'root'), label: 'G' }, { id: 'root' }]
  const raw = { id: 'a', kind: 'scale', bar: 4, name: ' Test ', tonicHz: 24001, nodes }
  assert.deepEqual(sanitizeScaleDefinitions([raw]), [{ id: 'a', kind: 'scale', bar: 4, name: 'Test', nodes: valid }])
  assert.deepEqual(resolveScaleNodes(nodes, 200).map(n => n.frequency), [300, 200])
  assert.deepEqual(resolveScaleNodes(cycle, 200), [])
  assert.deepEqual(def('cycle', 1, { nodes: cycle }).nodes, [{ id: 'tonic' }])
  assert.deepEqual(sanitizeScaleDefinitions(null), [])
  assert.deepEqual(sanitizeScaleDefinitions([null, {}, { ...raw, kind: 'other' }, { ...raw, id: '' },
    ...[0, -1, 1.1, Infinity, '2'].map(bar => ({ ...raw, bar }))]), [])
  for (const tonicHz of [7, NaN, Infinity, -10]) assert.equal(def('a', 1, { tonicHz }).tonicHz, undefined)
  for (const tonicHz of [8, 24000]) assert.equal(def('a', 1, { tonicHz }).tonicHz, tonicHz)
})

test('legacy .jidaw migration preserves actual preset, sparse mode and custom grids across save/load', () => {
  const custom = LEGACY_PITCH_RATIOS.map(r => [...r])
  custom[2] = [10, 9]
  custom[4] = [11, 9]
  for (const options of [
    { jiPreset: 'ptolemy' }, { jiPreset: 'duodene', pitchRatios: custom }, {},
    { jiPreset: 'ptolemy', pitchMode: 'phrygian' },
    { jiPreset: 'duodene', pitchMode: 'locrian' }, { jiPreset: 'pythagorean' },
    { jiPreset: 'septimal-ji', pitchMode: 'chromatic' }, { pitchRatios: custom },
    { pitchRatios: [[13, 11], ...custom.slice(1)] },
    { pitchMode: 'mixolydian' }, { pitchMode: 'chromatic' }
  ]) {
    const raw = { version: 2, tracks: [], tuningSystem: 'preset', pitchMode: 'ionian', referenceHz: 240, ...options }
    const p = deserializeProject(JSON.stringify(raw))
    assert.equal(p.scaleDefinitions.length, 1)
    const [scale] = p.scaleDefinitions
    assert.equal(scale.bar, 1)
    if (p.pitchMode === 'ionian' && p.jiPreset !== 'pythagorean' && (p.jiPreset || !options.pitchRatios)) {
      assert.deepEqual(scale.nodes, buildPresetScaleNodes('ionian'))
    }
    const grid = [...tuningGrid(p, 120, 960)].map(l => l.frequency)
    assert.deepEqual(scaleGuideLinesForDefinition(scale, 240, 120, 960).map(l => l.frequency), grid)
    for (const hz of [125, 258, 268, 291, 339, 395, 421, 580, 905]) {
      assert.equal(snapFrequencyAtBeat(hz, 0, p), nearestTunedFrequency(hz, p))
    }
    assert.deepEqual(deserializeProject(serializeProject(p)).scaleDefinitions, [scale])
  }
})

test('codec preserves explicit empty scales and sanitizes on save and load without mutating the project', () => {
  const empty = project({ jiPreset: 'ptolemy' })
  assert.deepEqual(deserializeProject(serializeProject(empty)).scaleDefinitions, [])
  assert.deepEqual(project({ scaleDefinitions: null }).scaleDefinitions, [])
  const a = def('a', 1), b = def('b', 5), c = def('c', 5)
  const raw = [{ ...b, tonicHz: 0 }, { ...a, extra: 42 }, { ...a, bar: -1 }, c]
  const p = { ...empty, scaleDefinitions: raw }
  const saved = JSON.parse(serializeProject(p, false))
  assert.deepEqual(saved.scaleDefinitions, [a, b, c])
  assert.deepEqual(sanitizeProject(p).scaleDefinitions, [a, b, c])
  assert.equal(activeScaleDefinitionAtBeat(saved, 16).id, 'c')
  assert.equal(raw[0].tonicHz, 0)
  assert.equal(raw.length, 4)
})

test('track codes preserve populated, explicitly empty and omitted scale contexts', async () => {
  const p = project()
  for (const scaleDefinitions of [[def('scale', 3, { name: '测试', presetId: 'ionian', tonicHz: 432 })], [], undefined]) {
    const code = await encodeTrackCode({ ...p, scaleDefinitions }, p.tracks[0])
    const { context } = await decodeTrackCode(code)
    assert.deepEqual(context.scaleDefinitions, scaleDefinitions)
    assert.equal(Object.hasOwn(context, 'scaleDefinitions'), scaleDefinitions !== undefined)
  }
})
