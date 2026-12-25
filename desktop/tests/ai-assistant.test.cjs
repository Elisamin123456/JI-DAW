const { test } = require('node:test')
const childProcess = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, filename)

const { applyAiActions, buildAiContextSnapshot, buildAiSystemPrompt, describeAiActions, extractAiActionPlan } = require('../src/ai-commands.ts')
const { sanitizeProject } = require('../src/project-codec.ts')
const { BUILTIN_INSTRUMENTS, makeTrack, MIN_NOTE_DURATION, uid } = require('../src/project-tracks.ts')
const { SYNTH_INSTRUMENTS } = require('../src/synth.ts')
const { JI_PRESET_NAMES } = require('../src/tuning.ts')
const { REGULAR_TEMPERAMENT_NAMES, WELL_TEMPERAMENT_NAMES } = require('../src/temperament.ts')
const { FX_PRESETS } = require('../src/mixer.ts')
const { CHORD_PRESETS } = require('../src/chords.ts')
const { DRUM_KITS, DRUM_VOICES } = require('../src/drums.ts')
const { createAiBridge, createCodexChat } = require('../electron/ai-bridge.cjs')

function makeProject() {
  return sanitizeProject({
    version: 2, name: '微分音试作', bpm: 105, bars: 4, tuningSystem: 'edo', tuningEdo: 19,
    tracks: [{ id: 'lead', name: '主旋律' }, { id: 'pad', name: '氛围垫' }]
  })
}

const actionFence = (value, tag = 'jidaw-actions') => ['```' + tag, JSON.stringify(value), '```'].join('\n')
const note = (id, trackId, beat, fields = {}) => ({ id, trackId, beat, duration: .5, frequency: 440, velocity: .6, ...fields })
const closeEnough = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} ≉ ${expected}`)

function scoreNotes(snapshot) {
  let section
  return snapshot.text.split('\n').flatMap(line => {
    if (line.startsWith('## ')) section = line.split(' ')[1]
    const row = /^(m[\d.]+)\(b([^)]+)\)(?: \[延:([^\]]+)\])?: (.+)$/.exec(line)
    if (!row) return []
    const [, position, beat, ties, group] = row
    return group.split(' | ').map(attack => {
      const alias = attack.split(' ')[0]
      return { section, position, beat: Number(beat), ties: ties?.split(',') ?? [], alias, id: snapshot.aliases.notes[alias], attack }
    })
  })
}

test('system prompt gives the action protocol, installed IDs and output boundary', () => {
  const prompt = buildAiSystemPrompt()
  const expanded = prompt.replace(/([\w-]+-)\{([\w,-]+)\}/g, (_, prefix, suffixes) =>
    suffixes.split(',').map(suffix => prefix + suffix).join(',')
  )
  for (const id of [
    ...[...SYNTH_INSTRUMENTS, ...DRUM_KITS, ...BUILTIN_INSTRUMENTS, ...DRUM_VOICES, ...FX_PRESETS, ...CHORD_PRESETS].map(item => item.id),
    ...[JI_PRESET_NAMES, WELL_TEMPERAMENT_NAMES, REGULAR_TEMPERAMENT_NAMES].flatMap(Object.keys)
  ]) assert.ok(expanded.includes(id), id)
  assert.match(prompt, /```jidaw-actions\n\{.*"actions".*\}\n```/)
  assert.match(prompt, /仅应用户要求改工程.*讨论或提问直接答.*勿用终端或文件工具/)
  assert.equal(prompt.split('\n').filter(line => /^[a-z_]+\(/.test(line)).length, 10)
  assert.match(prompt, /^modify_notes\(noteIds!,B,V,parentId,ratio,direction,beatDelta,frequency,pitchDelta,muted\)$/m)
  assert.match(prompt, /T#\/N#.*ref.*\$ref/)
  assert.match(prompt, /up乘\/down除/)
  assert.match(prompt, /parentId=null解绑保频/)
  assert.match(prompt, /delete_notes\(noteIds!非空\)/)
  assert.match(prompt, /harmonics\/presetId!/)
  assert.doesNotMatch(prompt, /12-TET|音分偏差|以中文回答|按工程上下文作曲/)
  assert.ok(prompt.length < 1_700, `${prompt.length} characters`)
})

test('context uses short aliases, bounded score excerpts and a compact track overview', () => {
  const project = makeProject()
  const [lead, pad] = project.tracks
  const empty = makeTrack(2, '空轨')
  project.tracks.push(empty)
  lead.notes = Array.from({ length: 170 }, (_, i) => note(`lead-${i}`, lead.id, i)).reverse()
  const root = note(uid('note'), pad.id, 5, { velocity: .8 + 5e-7 })
  const selected = note(uid('note'), pad.id, 5, {
    frequency: 770, velocity: .4, parentId: root.id, ratio: { numerator: 7, denominator: 4, direction: 'up' }
  })
  pad.notes = [selected, root]
  FX_PRESETS.find(preset => preset.id === 'ji-hall').apply(pad)
  const snapshot = (mentions = [], ids = []) => buildAiContextSnapshot(project, lead.id, ids, mentions)

  const summary = snapshot()
  assert.deepEqual(summary.projectSummary, {
    name: '微分音试作', bpm: 105, signature: '4/4', bars: 4, tuningLabel: '19-EDO · 主音 C · 和谐化关闭',
    activeTrackId: 'lead', selectedNoteIds: [], trackCount: 3
  })
  assert.deepEqual(summary.aliases, { tracks: { T1: lead.id, T2: pad.id, T3: empty.id }, notes: {} })
  assert.match(summary.text, /激活 T1 · T1\(主旋律\).*170音 \| T2\(氛围垫\).*2音/)
  assert.doesNotMatch(summary.text, /空轨|lead-0/)

  const focused = snapshot([{ kind: 'selected-notes' }], ['lead-169', selected.id])
  assert.deepEqual(focused.projectSummary.selectedNoteIds, ['lead-169', selected.id])
  assert.deepEqual(scoreNotes(focused).filter(row => row.section === '前序参考').map(row => row.id), [
    'lead-0', 'lead-1', 'lead-2', 'lead-3', 'lead-4'
  ])
  assert.match(focused.text, /## 选区 T2\(氛围垫\) m2\nm2\.2\(b5\): N1 d0\.5 770Hz v\.4 ←N8×7\/4↑/)
  assert.match(focused.text, /## 引用 T2\(氛围垫\) m2\nm2\.2\(b5\): N8 d0\.5 440Hz$/)
  assert.equal(focused.aliases.notes.N8, root.id)
  const copy = structuredClone(project)
  const linked = applyAiActions(copy, lead.id, [], {
    actions: [{ type: 'add_ratio_note', parentId: 'N8', ratio: '5/4' }]
  }, focused.aliases)
  assert.deepEqual(linked.warnings, [])
  assert.equal(copy.tracks[1].notes.at(-1).parentId, root.id)
  assert.doesNotMatch(focused.text, /null|trackId|lead-169|(?:note|track)-[0-9a-f-]{36}/)
  assert.match(snapshot([{ kind: 'selected-notes' }]).text, /当前未选中音符/)

  const detail = snapshot([{ kind: 'active-track' }, { kind: 'track', trackId: lead.id }])
  assert.match(detail.text, /## 轨道其余部分 T1\(主旋律\) m1–m40 \(\+10音\)/)
  assert.deepEqual(scoreNotes(detail).map(row => row.beat), Array.from({ length: 160 }, (_, i) => i))
  assert.equal(lead.notes[0].id, 'lead-169')

  const padDetail = snapshot([{ kind: 'track', trackId: pad.id }])
  assert.match(padDetail.text, /m2\.2\(b5\): N1 d0\.5 770Hz v\.4 ←N2×7\/4↑ \| N2 d0\.5 440Hz/)
  assert.doesNotMatch(padDetail.text, /效果器|eq|compressor|drive|delay|reverb|drumVoice|null|lead-0/)
  const overview = snapshot([{ kind: 'project' }])
  assert.match(overview.text, /工程音符概览.*T3\(空轨\).*0音/)
  assert.deepEqual(overview.aliases.notes, {})
})

test('selection caps preceding and overlapping excerpts and fills nearby detail once', () => {
  const project = sanitizeProject({
    version: 2, signature: '6/8', tracks: [
      { id: 'lead' }, { id: 'pad' }, { id: 'drums', type: 'drum' }, { id: 'audio', type: 'audio' }
    ]
  })
  const [lead, pad, drums, audio] = project.tracks
  lead.notes = Array.from({ length: 330 }, (_, i) => note(`lead-${i}`, lead.id, i / 4)).reverse()
  const selected = lead.notes.find(item => item.id === 'lead-240')
  selected.duration = 1
  const padRoot = note('pad-root', pad.id, 48, { frequency: 319.9 })
  pad.notes = [
    padRoot, note('pad-leaves-at-start', pad.id, 59, { duration: 1 }),
    note('pad-overlaps', pad.id, 59.5, {
      duration: 1, frequency: 559.8250000000001, parentId: padRoot.id, ratio: { numerator: 7, denominator: 4, direction: 'up' }
    }),
    note('pad-at-end', pad.id, 61), note('pad-muted', pad.id, 60, { muted: true }),
    note('pad-ghost', pad.id, 60, { ghost: true }), note('pad-silent', pad.id, 60, { velocity: 0 }),
    ...Array.from({ length: 90 }, (_, i) => note(`pad-${i}`, pad.id, 60.5))
  ]
  drums.notes = [note('snare-hit', drums.id, 60, { drumId: 'snare' })]
  audio.notes = [note('audio-note', audio.id, 60)]
  const selectedMention = { kind: 'selected-notes' }
  const snapshot = mentions => buildAiContextSnapshot(project, lead.id, [selected.id], mentions)
  const focused = snapshot([selectedMention])
  const entries = scoreNotes(focused)
  const [selectedRow] = entries.filter(row => row.section === '选区')
  assert.deepEqual([selectedRow.id, selectedRow.position, selectedRow.beat, selectedRow.ties], ['lead-240', 'm21.1', 60, ['N49']])
  const preceding = entries.filter(row => row.section === '前序参考')
  assert.deepEqual(preceding.map(row => row.id), Array.from({ length: 48 }, (_, i) => `lead-${192 + i}`))
  assert.deepEqual([preceding[1].position, preceding[1].beat], ['m17.1.5', 48.25])

  const overlapping = entries.filter(row => row.section === '跨轨重叠')
  assert.equal(overlapping.length, 80)
  assert.deepEqual(overlapping.map(row => row.id), [
    'pad-overlaps', ...Array.from({ length: 78 }, (_, i) => `pad-${i}`), 'snare-hit'
  ])
  assert.match(overlapping[0].attack, /559\.825Hz v\.6 ←N130×7\/4↑$/)
  assert.equal(focused.aliases.notes.N130, padRoot.id)
  assert.match(focused.text, /m17\.1\(b48\): N130 d0\.5 319\.9Hz/)
  assert.equal(overlapping.at(-1).attack, 'N129 d0.5 SNARE v.6')
  drums.muted = true
  assert.ok(!Object.values(snapshot([selectedMention]).aliases.notes).includes('snare-hit'))
  drums.muted = false

  const detail = snapshot([
    { kind: 'active-track' }, { kind: 'track', trackId: pad.id }, selectedMention,
    { kind: 'track', trackId: lead.id }, selectedMention
  ])
  const rendered = scoreNotes(detail)
  assert.equal(new Set(rendered.map(row => row.id)).size, rendered.length)
  assert.deepEqual(rendered.map(row => row.alias), Object.keys(detail.aliases.notes))
  assert.equal(detail.text.match(/## 轨道其余部分/g).length, 2)
  const leadDetail = rendered.filter(row => row.section === '轨道其余部分' && row.id.startsWith('lead-'))
  assert.equal(1 + preceding.length + leadDetail.length, 160)
  assert.ok(leadDetail.some(row => row.id === 'lead-241'))
  assert.ok(leadDetail.every(row => row.beat > 0))
  assert.equal(lead.notes[0].id, 'lead-329')

  const late = note('late', lead.id, 66)
  lead.notes = [selected, late]
  pad.notes = [note('gap', pad.id, 63), note('over-late', pad.id, 65.5, { duration: 1 })]
  const sparse = buildAiContextSnapshot(project, lead.id, [selected.id, late.id], [selectedMention])
  assert.deepEqual(scoreNotes(sparse).filter(row => row.section === '跨轨重叠').map(row => row.id), ['snare-hit', 'over-late'])
})

test('snapshot groups attacks and sustains, reducing nested graph ratios exactly', () => {
  const project = makeProject()
  const [lead] = project.tracks
  const edge = (id, parentId, numerator, denominator, direction = 'up', beat = 4) => note(id, lead.id, beat, {
    frequency: 440.123456789, parentId, ratio: { numerator, denominator, direction }, velocity: .8
  })
  lead.notes = [
    note('root', lead.id, 4, { duration: 3, velocity: .8 }), edge('fifth', 'root', 3, 2), edge('seventh', 'fifth', 7, 4),
    edge('down', 'seventh', 7, 4, 'down', 5), edge('unison', 'down', 3, 2, 'down', 7),
    edge('cycle-1', 'cycle-2', 3, 2), edge('cycle-2', 'cycle-1', 7, 4),
    edge('into-cycle', 'cycle-1', 7, 4), edge('missing-root', uid('note'), 7, 4),
    edge('bad-ratio', 'root', 7, 0), edge('self', 'self', 7, 4)
  ]
  let last = 'root'
  for (let i = 0; i < 80; i++) {
    const id = `long-${i}`
    lead.notes.push(edge(id, last, 1_000_000_000, 999_999_999, i < 40 ? 'up' : 'down'))
    last = id
  }
  const snapshot = buildAiContextSnapshot(project, lead.id, [], [{ kind: 'active-track' }])
  const { text } = snapshot
  const entries = scoreNotes(snapshot)
  const byId = new Map(entries.map(row => [row.id, row]))
  const alias = id => byId.get(id).alias
  assert.match(text, /^m2\.1\(b4\): N1 d3 440Hz \| N2 d0\.5 440\.123Hz ←N1×3\/2↑ \| N3 d0\.5 440\.123Hz ←N2×7\/4↑ \(=N1×21\/8\)/m)
  assert.deepEqual(byId.get('down').ties, ['N1'])
  assert.ok(byId.get('down').attack.endsWith('←N3×7/4↓ (=N1×3/2)'))
  assert.deepEqual(byId.get('unison').ties, [])
  assert.ok(byId.get('unison').attack.endsWith(`←${alias('down')}×3/2↓ (=N1×1/1)`))
  assert.match(byId.get('long-39').attack, /\(=N1×\d{12}…\/\d{12}…\)$/)
  assert.ok(byId.get('long-79').attack.endsWith('(=N1×1/1)'))
  for (const id of ['cycle-1', 'cycle-2', 'into-cycle', 'missing-root', 'bad-ratio', 'self']) {
    assert.doesNotMatch(byId.get(id).attack, /\(=/, id)
  }
  assert.match(byId.get('missing-root').attack, /←外部父×7\/4↑$/)
  assert.doesNotMatch(text, /[+-]\d+(?:\.\d+)?c\b|note-[0-9a-f-]{36}/)
  assert.deepEqual(new Set(text.match(/\bN\d+\b/g)), new Set(entries.map(row => row.alias)))
})

test('72 selected and 48 preceding graph notes stay below the score text budget', () => {
  const project = sanitizeProject({
    version: 2, name: '和音图', bpm: 105, bars: 24, tracks: [{ id: uid('track'), name: '和声' }]
  })
  const [track] = project.tracks
  for (let beat = 48; beat < 88; beat++) {
    const root = note(uid('note'), track.id, beat, { duration: 2, frequency: 220, velocity: .8 })
    const lower = note(uid('note'), track.id, beat, {
      duration: 1, frequency: 110, velocity: .8, parentId: root.id, ratio: { numerator: 2, denominator: 1, direction: 'down' }
    })
    const upper = note(uid('note'), track.id, beat, {
      duration: 1, frequency: 154, velocity: .31, parentId: lower.id, ratio: { numerator: 7, denominator: 5, direction: 'up' }
    })
    track.notes.push(root, lower, upper)
  }
  const selected = track.notes.slice(48).map(note => note.id)
  const snapshot = buildAiContextSnapshot(project, track.id, selected, [{ kind: 'selected-notes' }, { kind: 'active-track' }])
  const entries = scoreNotes(snapshot)
  assert.equal(entries.filter(row => row.section === '选区').length, 72)
  assert.equal(entries.filter(row => row.section === '前序参考').length, 48)
  assert.ok(snapshot.text.length < 8_000, `${snapshot.text.length} characters`)
  for (const id of [track.id, ...track.notes.map(note => note.id)]) {
    assert.ok(!snapshot.text.includes(id), `snapshot contains ${id}`)
  }
  assert.match(snapshot.text, /m17\.1\(b64\) \[延:N118\]: N1 d2 220Hz \| N2 d1 110Hz ←N1×2\/1↓ \| N3 d1 154Hz v\.31 ←N2×7\/5↑ \(=N1×7\/10\)/)
  assert.match(snapshot.text, /m17\.2\(b65\) \[延:N1\]:/)
})

test('extracts typed plans, supports JSON fallback and preserves unrelated Markdown', () => {
  const plan = { summary: '添加 A4', actions: [{ type: 'add_note', beat: 5, duration: .5, pitch: 'A4' }] }
  assert.deepEqual(extractAiActionPlan(`先添加基音。\r\n\r\n${actionFence(plan).replaceAll('\n', '\r\n')}`), { plan, displayText: '先添加基音。' })
  const json = actionFence({ bpm: 120 }, 'json')
  assert.deepEqual(extractAiActionPlan(`${json}\n\n${actionFence(plan, 'json')}\n\n已准备。`), {
    plan, displayText: `${json}\n\n已准备。`
  })
  assert.deepEqual(extractAiActionPlan('19-EDO 每步约为 63.16 音分。'), {
    plan: null, displayText: '19-EDO 每步约为 63.16 音分。'
  })
  const explicit = { actions: [{ type: 'set_project', bpm: 88 }] }
  assert.deepEqual(extractAiActionPlan(`${actionFence(plan, 'json')}\n\n${actionFence(explicit)}`), { plan: explicit, displayText: '' })
})

test('rejects malformed JSON and strict-schema violations with actionable errors', () => {
  for (const [value, error] of [
    [{ actions: 'delete' }, /actions 数组/],
    [{ actions: [], summary: false }, /summary/],
    [{ actions: [{ type: 'unknown' }] }, /第 1 条指令.*类型/],
    [{ actions: [{ type: 'add_note', duration: .5, pitch: '440' }] }, /缺少字段 beat/],
    [{ actions: [{ type: 'add_note', beat: 0, duration: .5, velocity: 2, pitch: '440' }] }, /velocity/],
    [{ actions: [{ type: 'set_project', bpm: '120' }] }, /bpm/],
    [{ actions: [{ type: 'set_project', bpm: 120, tempo: 100 }] }, /未知字段 tempo/],
    [{ actions: [{ type: 'add_chord', rootId: 'x', harmonics: [4, 5, -6] }] }, /harmonics/],
    [{ actions: [{ type: 'set_tuning', tuningSystem: 'other' }] }, /tuningSystem/],
    ...[
      [{ parentId: ' ' }, /字段 parentId/], [{ parentId: 1 }, /字段 parentId/],
      [{ ratio: '2:1' }, /字段 ratio/], [{ ratio: '1/0' }, /字段 ratio/], [{ ratio: '1000000001/1' }, /字段 ratio/],
      [{ direction: 'left' }, /字段 direction/],
      [{ parentId: null, ratio: '7/4' }, /parentId 为 null/], [{ parentId: null, direction: 'up' }, /parentId 为 null/],
      [{ ratio: '7/4', frequency: 660 }, /冲突/], [{ ratio: '7/4', pitchDelta: '*3/2' }, /冲突/],
      [{ parentId: '$root', frequency: 580 }, /冲突/], [{ parentId: 'root', pitchDelta: '+14c' }, /冲突/]
    ].map(([fields, error]) => [{ actions: [{ type: 'modify_notes', noteIds: ['child'], ...fields }] }, error])
  ]) {
    const result = extractAiActionPlan(`说明\n\n${actionFence(value)}`)
    assert.equal(result.plan, null)
    assert.equal(result.displayText, '说明')
    assert.match(result.error, error)
  }
  assert.match(extractAiActionPlan('说明\n\n```jidaw-actions\n{"actions": []\n```').error, /JSON 语法/)
  assert.match(extractAiActionPlan('```json\n{"actions": [],}\n```').error, /JSON 语法/)
  assert.match(extractAiActionPlan('```jidaw-actions\n{"actions":[]}').error, /\u672a\u95ed\u5408/)
})

test('previews and executes all ten actions, including track aliases, a ratio chain and linked pitch edits', () => {
  const project = makeProject()
  project.tracks[0].notes.push(note('old-root', 'lead', 0), note('orphan', 'lead', 0, {
    parentId: 'old-root', frequency: 550, ratio: { numerator: 5, denominator: 4, direction: 'up' }
  }))
  const plan = { actions: [
    { type: 'add_track', ref: 'solo', name: '独奏', synthId: 'xen-fm-solo' },
    { type: 'add_note', trackId: '$solo', ref: 'n1', pitch: 'A4', beat: 5, duration: .5 },
    { type: 'add_ratio_note', trackId: 'solo', ref: 'n7', parentId: '$n1', ratio: '7/4' },
    { type: 'add_ratio_note', ref: 'n19', parentId: 'n7', ratio: '19/16' },
    { type: 'add_chord', rootId: 'n1', harmonics: [4, 5, 6, 7, 9], duration: .25 },
    { type: 'modify_notes', noteIds: ['$n1'], pitchDelta: '+14c', beatDelta: .5, duration: .625, velocity: .3, color: '#123456', muted: true },
    { type: 'delete_notes', noteIds: ['old-root'] },
    { type: 'set_instrument', trackId: 'pad', builtinId: 'vcsl-vibraphone' },
    { type: 'set_project', bpm: 124, signature: ' 3 / 8 ', bars: 2 },
    { type: 'set_tuning', tuningSystem: 'regular', regularPreset: 'quarter-comma', pitchTonic: 9, referenceHz: 440, harmonize: true },
    { type: 'set_fx_preset', trackId: '$solo', presetId: 'ji-hall' }
  ] }

  const preview = describeAiActions(plan, project, 'lead')
  assert.equal(preview.length, plan.actions.length)
  assert.match(preview[0], /新建乐器轨「独奏」并设为/)
  assert.match(preview[2], /在「独奏」第 5.00 拍添加 7\/4 纯律音符（父音 \$n1）/)
  assert.match(preview[10], /套用效果器预设「纯律音乐厅」/)

  const result = applyAiActions(project, 'lead', ['old-root'], plan)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.applied, plan.actions.length)
  assert.deepEqual(result.descriptions, preview)
  const solo = project.tracks.at(-1)
  assert.deepEqual(result.createdTrackIds, [solo.id])
  assert.equal(solo.instrument.synthId, 'xen-fm-solo')
  assert.equal(solo.reverb.space, 'hall')
  assert.deepEqual(result.createdNoteIds, solo.notes.map(item => item.id))
  const [root, seven, nineteen, ...chord] = solo.notes
  const rootHz = 440 * 2 ** (14 / 1200)
  closeEnough(root.frequency, rootHz)
  assert.deepEqual([root.beat, root.duration, root.velocity, root.color, root.muted], [5.5, .625, .3, '#123456', true])
  assert.deepEqual([seven.parentId, seven.beat, seven.duration], [root.id, 5, .5])
  assert.deepEqual([nineteen.parentId, nineteen.beat, nineteen.duration], [seven.id, 5, .5])
  closeEnough(seven.frequency, rootHz * 7 / 4)
  closeEnough(nineteen.frequency, rootHz * 7 / 4 * 19 / 16)
  assert.deepEqual(chord.map(item => [item.parentId, item.beat, item.duration, item.ratio.numerator, item.ratio.denominator]), [
    [root.id, 5, .25, 5, 4], [root.id, 5, .25, 3, 2], [root.id, 5, .25, 7, 4], [root.id, 5, .25, 9, 4]
  ])
  closeEnough(chord[3].frequency, rootHz * 9 / 4)
  assert.deepEqual(project.tracks[0].notes, [note('orphan', 'lead', 0, { frequency: 550 })])
  assert.equal(project.tracks[1].instrument.builtinId, 'vcsl-vibraphone')
  assert.deepEqual([project.bpm, project.signature, project.bars], [124, '3/8', 5])
  assert.equal(project.tuningSystem, 'regular')
  assert.equal(project.regularTemperament.preset, 'quarter-comma')
  assert.equal(project.referenceHz, 440)
  assert.equal(project.harmonizeRatiosToEdo, true)
  assert.match(buildAiContextSnapshot(project, 'lead', [], []).projectSummary.tuningLabel, /1\/4-comma Meantone/)
})

test('previews and executes short aliases alongside scoped refs and real IDs', () => {
  const project = makeProject()
  const [lead, pad] = project.tracks
  const root = note(uid('note'), lead.id, 4, { frequency: 220 })
  const target = note(uid('note'), lead.id, 5)
  const removed = note(uid('note'), lead.id, 6)
  lead.notes = [root, target, removed]
  const { aliases } = buildAiContextSnapshot(project, lead.id, [], [{ kind: 'active-track' }])
  assert.deepEqual(aliases.notes, { N1: root.id, N2: target.id, N3: removed.id })

  const apply = (...actions) => {
    const plan = { actions }
    const preview = describeAiActions(plan, project, pad.id, aliases)
    const result = applyAiActions(project, pad.id, [], plan, aliases)
    assert.deepEqual(result.warnings, [])
    assert.equal(result.applied, actions.length)
    assert.deepEqual(result.descriptions, preview)
    return result
  }
  const created = apply(
    { type: 'add_ratio_note', trackId: 'T1', parentId: 'N1', ratio: '3/2', ref: 'N1' },
    { type: 'add_chord', trackId: 'T1', rootId: 'N1', presetId: 'just-major' },
    { type: 'modify_notes', noteIds: ['N2', target.id], parentId: '$N1', ratio: '5/4' },
    { type: 'set_instrument', trackId: 'T1', builtinId: 'vcsl-vibraphone' },
    { type: 'set_fx_preset', trackId: 'T1', presetId: 'ji-hall' }
  )
  const [, , , temporary, ...chord] = lead.notes
  assert.deepEqual(created.createdNoteIds, [temporary.id, ...chord.map(note => note.id)])
  assert.deepEqual([temporary.parentId, temporary.beat, temporary.frequency], [root.id, 4, 330])
  assert.deepEqual(chord.map(note => [note.parentId, note.frequency]), [[root.id, 275], [root.id, 330]])
  assert.strictEqual(lead.notes[1], target)
  assert.deepEqual([target.parentId, target.frequency], [temporary.id, 412.5])
  assert.equal(lead.instrument.builtinId, 'vcsl-vibraphone')
  assert.equal(lead.reverb.space, 'hall')
  assert.deepEqual(pad.notes, [])
  assert.match(created.descriptions[0], /主旋律.*第 4\.00 拍.*父音 N1/)
  assert.match(created.descriptions[1], /主旋律.*以 N1 为根音/)
  assert.match(created.descriptions[2], /修改 1 个音符.*父音 \$N1/)
  assert.match(created.descriptions[3], /主旋律/)
  assert.match(created.descriptions[4], /主旋律/)

  apply({ type: 'modify_notes', noteIds: ['N2'], parentId: 'N1' })
  assert.deepEqual([target.parentId, target.frequency], [root.id, 275])
  const finished = apply(
    { type: 'modify_notes', noteIds: ['N2'], parentId: null },
    { type: 'delete_notes', noteIds: ['N3', removed.id] }
  )
  assert.match(finished.descriptions[0], /解除父音连线/)
  assert.equal(finished.descriptions[1], '删除 1 个音符')
  assert.deepEqual([target.parentId, target.ratio, target.frequency], [undefined, undefined, 275])
  assert.deepEqual(lead.notes, [root, target, temporary, ...chord])
})

test('rejects empty delete targets without changing selected notes', () => {
  const project = makeProject()
  const [track] = project.tracks
  const selected = note(uid('note'), track.id, 0)
  track.notes = [selected, note(uid('note'), track.id, 1)]
  const { aliases } = buildAiContextSnapshot(project, track.id, [selected.id], [{ kind: 'selected-notes' }])
  const plan = { actions: [{ type: 'delete_notes', noteIds: [] }] }
  const parsed = extractAiActionPlan(actionFence(plan))
  assert.equal(parsed.plan, null)
  assert.match(parsed.error, /noteIds 不能为空/)
  assert.match(describeAiActions(plan, project, track.id, aliases)[0], /noteIds/)

  const before = structuredClone(project)
  const result = applyAiActions(project, track.id, [selected.id], plan, aliases)
  assert.equal(result.applied, 0)
  assert.deepEqual(result.descriptions, [])
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /noteIds 不能为空/)
  assert.deepEqual(project, before)

  const modified = applyAiActions(project, track.id, [selected.id], {
    actions: [{ type: 'modify_notes', noteIds: [], velocity: .4 }]
  }, aliases)
  assert.deepEqual(modified.warnings, [])
  assert.equal(modified.applied, 1)
  assert.deepEqual(track.notes.map(note => note.velocity), [.4, .6])
})

test('handles pitch spellings, drum voices, named chords, relative pitch and timeline growth', () => {
  const project = makeProject()
  const pitches = ['440', 'C#5', 'Eb3', 'Bb4'].map((pitch, beat) => ({
    type: 'add_note', pitch, beat, duration: MIN_NOTE_DURATION, ref: `p${beat}`
  }))
  const result = applyAiActions(project, 'lead', [], { actions: [
    ...pitches,
    { type: 'add_ratio_note', parentId: 'p0', ratio: '3/2', direction: 'down', ref: 'down' },
    { type: 'add_chord', rootId: '$p0', presetId: 'just-major' },
    { type: 'add_chord', rootId: '$p0', harmonics: [5, 4, 6] },
    { type: 'modify_notes', noteIds: ['p0', '$down'], beat: 100, pitchDelta: '*3/2' },
    { type: 'modify_notes', noteIds: ['p0'], pitchDelta: '+2\\19' },
    { type: 'add_track', name: '节奏', trackType: 'drum', ref: 'drums', synthId: 'chip-drum-16' },
    { type: 'add_note', drumId: 'snare', trackId: '$drums', beat: 1, duration: .25, velocity: 0 },
    { type: 'set_instrument', trackId: 'pad', synthId: 'xen-silk-pad' }
  ] })
  assert.deepEqual(result.warnings, [])
  const [root, sharp, flat, bFlat, down, ...chord] = project.tracks[0].notes
  closeEnough(root.frequency, 660 * 2 ** (2 / 19))
  closeEnough(sharp.frequency, 440 * 2 ** (4 / 12))
  closeEnough(flat.frequency, 440 * 2 ** (-18 / 12))
  closeEnough(bFlat.frequency, 440 * 2 ** (1 / 12))
  closeEnough(down.frequency, root.frequency * 2 / 3)
  closeEnough(chord[2].frequency, root.frequency * 4 / 5)
  assert.equal(project.bars, 26)
  assert.equal(project.tracks[1].instrument.synthId, 'xen-silk-pad')
  assert.equal(project.tracks[2].type, 'drum')
  assert.equal(project.tracks[2].notes[0].drumId, 'snare')
  assert.equal(project.tracks[2].notes[0].velocity, 0)
})

test('absolute pitch edits preserve exact Hz in EDO and move existing short notes', () => {
  const project = makeProject()
  project.harmonizeRatiosToEdo = true
  const root = note('root', 'lead', 1, { frequency: 447, duration: 1 / 64 })
  const child = note('child', 'lead', 1, {
    frequency: 447 * 7 / 4, parentId: root.id, ratio: { numerator: 7, denominator: 4, direction: 'up' }
  })
  project.tracks[0].notes.push(root, child)
  const result = applyAiActions(project, 'lead', [], { actions: [
    { type: 'modify_notes', noteIds: ['root'], frequency: 453, beat: 2 },
    { type: 'add_chord', rootId: 'root', harmonics: [4_000_000_000, 5_000_000_000], duration: .5 },
    { type: 'add_chord', rootId: 'root', harmonics: [1_000_000_001, 1_000_000_003], duration: .5 }
  ] })
  assert.equal(result.applied, 2)
  assert.equal(result.warnings.length, 1)
  assert.equal(root.beat, 2)
  assert.equal(root.duration, 1 / 64)
  assert.equal(root.frequency, 453)
  assert.equal(root.edoPitchOverride, true)
  assert.equal(child.frequency, 453 * 7 / 4)
  assert.equal(project.tracks[0].notes[2].frequency, 453 * 5 / 4)
})

test('invalid actions are skipped and a rejected pitch edit preserves the entire ratio chain', () => {
  const project = makeProject()
  const result = applyAiActions(project, 'lead', [], { actions: [
    { type: 'add_note', ref: 'root', frequency: 8000, beat: 0, duration: 1 },
    { type: 'add_ratio_note', ref: 'child', parentId: '$root', ratio: '2/1' },
    { type: 'add_note', ref: 'root', frequency: 440, beat: 0, duration: 1 },
    { type: 'add_ratio_note', parentId: 'child', ratio: '2/1' },
    { type: 'add_ratio_note', parentId: 'root', ratio: '7/0' },
    { type: 'add_chord', rootId: 'root', harmonics: [4, 5, 6, 13] },
    { type: 'add_ratio_note', parentId: 'root', ratio: '7/4', trackId: 'pad' },
    { type: 'modify_notes', noteIds: ['root'], frequency: 15000, beat: 8 },
    { type: 'add_note', pitch: 'X3', beat: 0, duration: 1 },
    { type: 'add_note', frequency: 440, beat: 0, duration: MIN_NOTE_DURATION / 2 },
    { type: 'set_instrument', synthId: 'missing' },
    { type: 'set_fx_preset', presetId: 'missing' },
    { type: 'set_project', bpm: 401 },
    { type: 'set_tuning', tuningEdo: 1 },
    { type: 'set_project', bpm: 90 }
  ] })
  assert.equal(result.applied, 3)
  assert.equal(result.warnings.length, 12)
  assert.match(result.warnings.join('\n'), /重复的临时引用/)
  assert.match(result.warnings.join('\n'), /关联音 .* 超出|关联音 .*的频率超出/)
  assert.deepEqual(project.tracks[0].notes.map(item => [item.beat, item.frequency]), [[0, 8000], [0, 16000]])
  assert.equal(project.bpm, 90)
})

test('modifies graph links in place using an ID or prior ref and recalculates descendants', () => {
  const project = makeProject()
  project.harmonizeRatiosToEdo = true
  const lead = project.tracks[0]
  const root = note('root', 'lead', 0, { frequency: 400 })
  const child = note('child', 'lead', 1, { frequency: 455, edoPitchOverride: true })
  const grandchild = note('grandchild', 'lead', 2, {
    frequency: 682.5, parentId: child.id, ratio: { numerator: 3, denominator: 2, direction: 'up' }
  })
  lead.notes = [root, child, grandchild]
  const modify = fields => ({ type: 'modify_notes', noteIds: ['child'], ...fields })
  const apply = (...actions) => {
    const plan = { actions }
    const preview = describeAiActions(plan, project, lead.id)
    const parsed = extractAiActionPlan(actionFence(plan))
    assert.deepEqual(parsed.plan, plan)
    const result = applyAiActions(project, lead.id, [], parsed.plan)
    assert.deepEqual(result.warnings, [])
    assert.equal(result.applied, actions.length)
    assert.deepEqual(result.descriptions, preview)
    return result
  }
  let result = apply(modify({ parentId: 'root', ratio: '14/8', beat: 3 }))
  assert.match(result.descriptions[0], /连接到父音 root.*比值 14\/8/)
  assert.deepEqual(result.createdNoteIds, [])
  assert.strictEqual(lead.notes[1], child)
  assert.strictEqual(lead.notes[2], grandchild)
  assert.deepEqual([child.id, child.parentId, child.beat, child.frequency, grandchild.frequency], ['child', root.id, 3, 700, 1050])
  assert.deepEqual(child.ratio, { numerator: 7, denominator: 4, direction: 'up' })
  assert.equal(Object.hasOwn(child, 'edoPitchOverride'), false)

  result = apply(modify({ direction: 'down' }), modify({ ratio: '5/4' }))
  assert.match(result.descriptions[0], /方向下行/)
  assert.match(result.descriptions[1], /比值 5\/4/)
  assert.deepEqual(child.ratio, { numerator: 5, denominator: 4, direction: 'down' })
  assert.deepEqual([child.frequency, grandchild.frequency], [320, 480])

  result = apply(
    { type: 'add_note', ref: 'anchor', frequency: 500, beat: 0, duration: 1 },
    modify({ parentId: '$anchor' })
  )
  assert.match(result.descriptions[1], /连接到父音 \$anchor/)
  assert.deepEqual([child.parentId, child.frequency, grandchild.frequency], [result.createdNoteIds[0], 400, 600])

  result = apply(modify({ parentId: null }))
  assert.match(result.descriptions[0], /解除父音连线/)
  assert.ok(!Object.hasOwn(child, 'parentId') && !Object.hasOwn(child, 'ratio'))
  assert.deepEqual([child.frequency, grandchild.frequency, grandchild.parentId], [400, 600, child.id])

  apply(modify({ parentId: 'root', ratio: '3/2' }), modify({ parentId: null, frequency: 480 }))
  assert.equal(child.parentId, undefined)
  assert.deepEqual([root.frequency, child.frequency, grandchild.frequency], [400, 480, 720])
})

test('validates graph edits for every target and rolls back failed links, pitch or placement changes', () => {
  const project = sanitizeProject({
    version: 2, tracks: [
      { id: 'lead' }, { id: 'pad' }, { id: 'drums', type: 'drum' }, { id: 'audio', type: 'audio' }
    ]
  })
  const [lead, pad, drums, audio] = project.tracks
  const linked = (id, parentId, frequency, numerator = 2, denominator = 1, direction = 'up') => note(id, lead.id, 1, {
    parentId, frequency, ratio: { numerator, denominator, direction }
  })
  lead.notes = [
    note('root', lead.id, 1, { frequency: 500 }), linked('child', 'root', 1000), linked('grandchild', 'child', 2000),
    linked('low-grandchild', 'child', 100, 10, 1, 'down'), note('high', lead.id, 1, { frequency: 8000 }),
    note('low', lead.id, 1, { frequency: 30 }), note('ghost', lead.id, 1, { ghost: true }),
    note('free', lead.id, 1), linked('cycle-1', 'cycle-2', 1000), linked('cycle-2', 'cycle-1', 1000)
  ]
  pad.notes = [note('pad-note', pad.id, 1)]
  drums.notes = [note('drum-note', drums.id, 1)]
  audio.notes = [note('audio-note', audio.id, 1)]
  const before = structuredClone(project)
  for (const [fields, message] of [
    [{ parentId: 'child' }, /环/], [{ parentId: 'grandchild' }, /环/],
    [{ parentId: 'cycle-1' }, /环/], [{ parentId: 'pad-note' }, /同一轨道/],
    ...['$missing', 'ghost', 'drum-note', 'audio-note'].map(parentId => [{ parentId }, /找不到可用于纯律连线/]),
    [{ parentId: 'root', noteIds: ['free'] }, /缺少 ratio/],
    [{ noteIds: ['child', 'free'], ratio: '7/4' }, /无父音/],
    [{ direction: 'down', noteIds: ['free'] }, /无父音/],
    [{ ratio: '7/4', noteIds: ['child', 'missing'] }, /找不到音符/],
    [{ parentId: 'high' }, /关联音 grandchild.*超出/],
    [{ parentId: 'high', ratio: '4/1' }, /音符 child.*超出/],
    [{ parentId: 'low' }, /关联音 low-grandchild.*超出/],
    [{ parentId: null, pitchDelta: '1/100' }, /关联音 low-grandchild.*超出/],
    [{ ratio: '7/4', beatDelta: -20 }, /起拍或时长/]
  ]) {
    const result = applyAiActions(project, lead.id, [], {
      actions: [{ type: 'modify_notes', noteIds: ['child'], beat: 9, velocity: .2, muted: true, ...fields }]
    })
    assert.equal(result.applied, 0, JSON.stringify(fields))
    assert.match(result.warnings.join('\n'), message)
    assert.deepEqual(project, before, JSON.stringify(fields))
  }
})

test('recalculates nested link edits together and retunes each detached root from its own frequency', () => {
  const project = makeProject()
  project.harmonizeRatiosToEdo = true
  const root = note('root', 'lead', 1, { frequency: 401 })
  const child = note('child', 'lead', 1, { frequency: 600, parentId: 'root', ratio: { numerator: 3, denominator: 2, direction: 'up' } })
  const grandchild = note('grandchild', 'lead', 1, { frequency: 900, parentId: 'child', ratio: { ...child.ratio } })
  const leaf = note('leaf', 'lead', 1, { frequency: 1350, parentId: 'grandchild', ratio: { ...child.ratio } })
  project.tracks[0].notes.push(root, child, grandchild, leaf)
  const selected = ['grandchild', 'child']
  const result = applyAiActions(project, 'lead', selected, { actions: [
    { type: 'modify_notes', noteIds: [], ratio: '2/1' },
    { type: 'modify_notes', noteIds: [], parentId: null, pitchDelta: '1/2' }
  ] })
  assert.deepEqual(result.warnings, [])
  assert.equal(result.applied, 2)
  assert.deepEqual([root.frequency, child.frequency, grandchild.frequency, leaf.frequency], [401, 401, 802, 1203])
  assert.deepEqual([child.parentId, grandchild.parentId, leaf.parentId], [undefined, undefined, 'grandchild'])
})

test('direct pitch edits on a linked child shift the root and update siblings with harmonization enabled', () => {
  const project = makeProject()
  project.tuningSystem = 'ratio'
  project.harmonizeRatiosToEdo = true
  const root = note('root', 'lead', 0, { frequency: 400 })
  const child = note('child', 'lead', 0, {
    frequency: 610, parentId: 'root', ratio: { numerator: 3, denominator: 2, direction: 'up' }, edoPitchOverride: true
  })
  const sibling = note('sibling', 'lead', 0, {
    frequency: 500, parentId: 'root', ratio: { numerator: 5, denominator: 4, direction: 'up' }
  })
  project.tracks[0].notes.push(root, child, sibling)
  const result = applyAiActions(project, 'lead', [], { actions: [
    { type: 'modify_notes', noteIds: ['child'], frequency: 660 },
    { type: 'modify_notes', noteIds: ['child'], pitchDelta: '*2/1' },
    { type: 'modify_notes', noteIds: ['child'], direction: 'down', frequency: 640 }
  ] })
  assert.deepEqual(result.warnings, [])
  assert.equal(result.applied, 3)
  assert.equal(child.parentId, root.id)
  assert.equal(child.edoPitchOverride, undefined)
  assert.equal(child.ratio.direction, 'down')
  closeEnough(root.frequency, 960)
  closeEnough(child.frequency, 640)
  closeEnough(sibling.frequency, 1200)
})

async function tempFiles(t, prefix) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix))
  const files = []
  t.after(async () => {
    for (const file of files) await fs.promises.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error })
    await fs.promises.rmdir(dir)
  })
  return name => {
    const file = path.join(dir, name)
    files.push(file)
    return file
  }
}

test('loopback HTTP bridge authenticates, exchanges live state and actions, and closes cleanly', async t => {
  const file = await tempFiles(t, 'jidaw-bridge-test-')
  const bridgePath = file('bridge.json')
  const project = makeProject()
  const snapshots = []
  const methods = []
  const occupied = http.createServer()
  await new Promise((resolve, reject) => {
    occupied.once('error', reject)
    occupied.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => occupied.close(resolve)))
  const occupiedPort = occupied.address().port
  const getState = () => ({ project, context: buildAiContextSnapshot(project, 'lead', [], [{ kind: 'project' }]) })
  const renderer = {
    isDestroyed: () => false,
    send(channel, request) {
      assert.equal(channel, 'ai-bridge:request')
      methods.push(request.method)
      setImmediate(() => {
        bridge.respond({}, { id: request.id, ok: true, data: 'other window' })
        if (request.method === 'get-state') bridge.respond(renderer, { id: request.id, ok: true, data: getState() })
        else {
          snapshots.push(structuredClone(project))
          const data = applyAiActions(project, 'lead', [], request.payload)
          bridge.respond(renderer, { id: request.id, ok: true, data })
        }
      })
    }
  }
  const bridge = createAiBridge({ getWebContents: () => renderer, bridgePath, port: occupiedPort })
  t.after(() => bridge.close())
  assert.deepEqual(bridge.bridgeInfo(), { url: '', token: '', enabled: false })
  const { url, token, enabled } = await bridge.start()
  const discovery = JSON.parse(await fs.promises.readFile(bridgePath, 'utf8'))
  assert.ok(enabled)
  assert.equal(new URL(url).hostname, '127.0.0.1')
  assert.notEqual(new URL(url).port, String(occupiedPort))
  assert.match(token, /^[a-f0-9]{64}$/)
  assert.deepEqual(discovery, { url, token, pid: process.pid, updatedAt: new Date(discovery.updatedAt).toISOString() })
  const headers = { Authorization: `Bearer ${token}` }
  assert.deepEqual(await (await fetch(url + '/health')).json(), { ok: true, app: 'ji-daw' })
  assert.equal((await fetch(url + '/state')).status, 401)
  assert.equal((await fetch(url + '/state', { headers: { Authorization: `Bearer ${'a'.repeat(64)}` } })).status, 401)
  const post = (body, auth = headers) => fetch(url + '/actions', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body
  })
  assert.equal((await post('{"actions":[]}', {})).status, 401)
  assert.equal((await post('{"actions":')).status, 400)
  assert.equal((await post('{"actions":"invalid"}')).status, 400)
  assert.equal((await post(Buffer.alloc(512 * 1024 + 1, 0x20))).status, 413)
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request(url + '/actions', { method: 'POST', headers }, res => {
      res.resume()
      res.once('end', () => resolve(res.statusCode))
    })
    req.once('error', reject)
    for (let i = 0; i < 9; i++) req.write(Buffer.alloc(64 * 1024, 0x20))
    req.end()
  })
  assert.equal(chunked, 413)
  assert.deepEqual(methods, [])

  const get = () => fetch(url + '/state', { headers })
  const before = await get()
  assert.equal(before.status, 200)
  assert.deepEqual((await before.json()).context, getState().context)
  const response = await post(JSON.stringify({
    summary: '添加旋律音', actions: [{ type: 'add_note', pitch: 'Bb4', beat: 4, duration: .5 }]
  }))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.applied, 1)
  assert.equal(result.createdNoteIds.length, 1)
  assert.deepEqual(result.warnings, [])
  assert.equal(snapshots[0].tracks[0].notes.length, 0)
  const state = await (await get()).json()
  assert.equal(state.project.tracks[0].notes[0].id, result.createdNoteIds[0])
  assert.match(state.context.text, /工程音符概览/)
  assert.deepEqual(methods, ['get-state', 'apply-actions', 'get-state'])

  await bridge.close()
  assert.equal(bridge.bridgeInfo().enabled, false)
  assert.equal(fs.existsSync(bridgePath), false)
  await assert.rejects(() => fetch(url + '/health'))

  const restarted = await bridge.start()
  assert.notEqual(restarted.token, token)
  await fs.promises.writeFile(bridgePath, JSON.stringify({ ...discovery, token: 'new-owner' }), 'utf8')
  await bridge.close()
  assert.equal(JSON.parse(await fs.promises.readFile(bridgePath, 'utf8')).token, 'new-owner')
})

test('Codex CLI passes UTF-8 by stdin, resumes by thread ID and cleans cancellation output', { timeout: 15_000 }, async t => {
  const file = await tempFiles(t, 'jidaw CLI test-')
  const script = file('fake-codex.cjs')
  const marker = file('marker.txt')
  const windows = process.platform === 'win32'
  const cli = file(windows ? 'fake-codex.cmd' : 'fake-codex')
  const thread = '01234567-abcd-4321-affa-000000000001'
  await fs.promises.writeFile(script, `
const fs = require('node:fs')
const args = process.argv.slice(2)
const outputFile = args[args.indexOf('--output-last-message') + 1]
process.stdin.setEncoding('utf8')
let prompt = ''
process.stdin.on('data', chunk => { prompt += chunk })
process.stdin.on('end', () => {
  if (prompt.endsWith('取消')) {
    fs.writeFileSync(outputFile, 'partial')
    fs.writeFileSync(process.env.JIDAW_TEST_MARKER, outputFile)
    setInterval(() => {}, 1000)
    return
  }
  fs.writeFileSync(outputFile, JSON.stringify({ args, prompt, outputFile }))
  console.log(JSON.stringify({ type: 'thread.started', thread_id: '${thread}' }))
})
`)
  await fs.promises.writeFile(cli, windows
    ? '@echo off\r\n"%JIDAW_TEST_NODE%" "%~dp0fake-codex.cjs" %*\r\n'
    : '#!/bin/sh\nexec "$JIDAW_TEST_NODE" "$(dirname "$0")/fake-codex.cjs" "$@"\n', { mode: 0o700 })
  const codex = createCodexChat({ env: { ...process.env, CODEX_CLI_PATH: cli, JIDAW_TEST_NODE: process.execPath, JIDAW_TEST_MARKER: marker } })
  t.after(() => codex.cancelAll())
  const request = { requestId: 'initial', systemPrompt: '系统指令', prompt: '添加 19/16 纯律音 & 保留引号 "测试"' }
  const first = await codex.chat(request)
  const message = JSON.parse(first.text)
  assert.equal(first.sessionId, thread)
  assert.equal(message.prompt, `${request.systemPrompt}\n\n${request.prompt}`)
  assert.equal(message.args.at(-1), '-')
  assert.equal(fs.existsSync(path.dirname(message.outputFile)), false)
  const resumed = await codex.chat({ ...request, requestId: 'resume', sessionId: first.sessionId })
  assert.deepEqual(JSON.parse(resumed.text).args.slice(-3), ['resume', thread, '-'])

  // Use a single native child for the cancellation check so it also runs under Windows job restrictions.
  const spawn = childProcess.spawn
  if (windows) t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (file === process.execPath) return spawn(file, [script, ...args], options)
    return spawn(file, args, options)
  })
  const cancellable = windows
    ? createCodexChat({ env: { ...process.env, CODEX_CLI_PATH: process.execPath, JIDAW_TEST_MARKER: marker } })
    : codex
  t.after(() => cancellable.cancelAll())
  const cancelled = assert.rejects(cancellable.chat({ ...request, requestId: 'cancel', prompt: '取消' }), /已取消/)
  for (let i = 0; i < 250 && !fs.existsSync(marker); i++) await delay(20)
  assert.ok(fs.existsSync(marker), 'fake CLI did not receive the cancellation request prompt')
  const partialFile = await fs.promises.readFile(marker, 'utf8')
  await cancellable.cancel('cancel')
  await cancelled
  assert.equal(fs.existsSync(path.dirname(partialFile)), false)
})
