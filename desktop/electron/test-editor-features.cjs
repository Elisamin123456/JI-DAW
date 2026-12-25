const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs/promises')
const waitForAutosave = require('../tests/wait-for-autosave.cjs')
const { readBuiltinSound } = require('./asset-files.cjs')
ipcMain.handle('file:read-builtin-sound', (_event, relativePath) => readBuiltinSound(relativePath))
app.setPath('userData', path.join(os.tmpdir(), 'ji-daw-editor-feature-tests'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let server, win
  try {
    win = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } })
    const run = fn => win.webContents.executeJavaScript(`(${fn.toString()})(${waitForAutosave.toString()})`)
    const capture = async file => {
      await run(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await new Promise(resolve => setTimeout(resolve, 150))
      await fs.writeFile(file, (await win.webContents.capturePage()).toPNG())
    }
    // Smoke-test the exact file entry used by the desktop launcher, without HTTP.
    await win.webContents.session.clearStorageData({ storages: ['localstorage'] })
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
    await run(() => { if (!document.querySelector('.track-row') || document.querySelectorAll('[data-chord-menu]').length !== 2) throw new Error('Local file entry failed') })
    const defaults = await require('../tests/default-project-ui.cjs')(win)
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
    await run(async () => {
      const deadline = performance.now() + 60000
      while (![...document.querySelectorAll('.track-instrument')].every(select => select.options.length > 100)) { if (performance.now() > deadline) throw new Error('PC-98 native restore timed out'); await new Promise(resolve => setTimeout(resolve, 40)) }
      if (document.querySelector('#project-name').value !== 'PC-98 自动恢复测试') throw new Error('Existing autosave was replaced by the template')
    })
    const folder = path.join(__dirname, '..', 'tests', 'artifacts')
    await fs.mkdir(folder, { recursive: true })
    await capture(path.join(folder, 'pc98-default-project.png'))
    win.destroy()
    win = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } })
    const { createServer } = await import('vite')
    server = await createServer({ root: path.join(__dirname, '..'), server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
    await server.listen()
    await win.loadURL(server.resolvedUrls.local[0])
    await run(() => { localStorage.removeItem('ji-daw-default-tuning-v1'); localStorage.removeItem('ji-daw-autosave-v2') })
    // Keep the feature fixtures independent of the user-supplied startup template.
    const fixture = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'DEMO.jidaw'), 'utf8'))
    fixture.tracks = fixture.tracks.slice(0, 3)
    fixture.pitchTonic = 0; fixture.pitchMode = 'chromatic'; fixture.tuningSystem = 'preset'; fixture.pitchNames = []
    fixture.tracks.forEach(track => { track.type = 'instrument'; track.notes = []; track.annotations = []; track.audioClips = []; track.instrument = { kind: 'synth', name: 'Test', synthId: 'classic-triangle', programIndex: 0 } })
    const rootTrack = fixture.tracks[0]
    rootTrack.notes = [
      { id: 'feature-root', trackId: rootTrack.id, beat: 0, duration: 4, frequency: 261.626, velocity: .82 },
      { id: 'feature-third', trackId: rootTrack.id, beat: 0, duration: 4, frequency: 327.0325, velocity: .72, parentId: 'feature-root', ratio: { numerator: 5, denominator: 4, direction: 'up' } },
      { id: 'feature-fifth', trackId: rootTrack.id, beat: 0, duration: 4, frequency: 392.439, velocity: .72, parentId: 'feature-root', ratio: { numerator: 3, denominator: 2, direction: 'up' } }
    ]
    await win.webContents.executeJavaScript(`localStorage.setItem('ji-daw-autosave-v2', ${JSON.stringify(JSON.stringify(fixture))})`)
    await win.loadURL(server.resolvedUrls.local[0])
    const chordResult = await run(async waitForAutosave => {
      const check = (value, message) => { if (!value) throw new Error(message) }
      const saved = () => JSON.parse(localStorage.getItem('ji-daw-autosave-v2'))
      const gesture = id => {
        const node = document.querySelector('#piano-svg [data-note-id="' + id + '"] .note-hit'), rect = document.querySelector('#piano-canvas').getBoundingClientRect()
        const x = rect.left + (Number(node.getAttribute('x1')) + Number(node.getAttribute('x2'))) / 2, y = rect.top + Number(node.getAttribute('y1'))
        node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }))
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }))
      }
      document.querySelector('.overview-lane .overview-note').click()
      const marker = document.querySelector('.root-marker')
      const [tip, top, bottom] = Array.from(marker.points, point => point.x)
      check(tip > top && tip > bottom, 'Root marker does not point toward the note head')
      const label = document.querySelector('.piano-label')
      const noteNames = document.querySelector('#piano-note-names')
      const noteNamesSetting = document.querySelector('#settings-note-names')
      const checkNoteNamesToggle = enabled => {
        check(noteNames.classList.contains('active') === enabled && noteNames.getAttribute('aria-pressed') === String(enabled) && noteNamesSetting.checked === enabled, 'Piano note name controls are out of sync')
      }
      const labelHidden = () => getComputedStyle(label).display === 'none'
      const key = (type, key, ctrlKey = false) => document.dispatchEvent(new KeyboardEvent(type, { key, ctrlKey }))
      check(label && labelHidden(), 'Piano note names are visible by default')
      checkNoteNamesToggle(false)
      key('keydown', 'Control', true)
      check(!labelHidden() && label.isConnected, 'Ctrl did not reveal the existing piano note names')
      key('keydown', 'Shift', true); key('keyup', 'Shift', true)
      check(!labelHidden(), 'Ctrl+Shift hid the note names while Ctrl was still held')
      key('keyup', 'Control')
      check(labelHidden() && label.isConnected, 'Releasing Ctrl did not hide the existing labels')
      key('keydown', 'Control', true)
      window.dispatchEvent(new Event('blur'))
      check(labelHidden(), 'Piano note names remained visible after window blur')
      key('keydown', 'Control', true)
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      try {
        document.dispatchEvent(new Event('visibilitychange'))
        check(labelHidden(), 'Piano note names remained visible after the document was hidden')
      } finally { delete document.hidden }
      key('keydown', 'Shift'); key('keyup', 'Shift')
      check(labelHidden(), 'Shift made the piano note names visible without Ctrl')
      noteNames.click()
      checkNoteNamesToggle(true)
      check(!labelHidden() && label.isConnected, 'The toolbar toggle did not reveal the existing note names')
      key('keydown', 'Control', true); key('keyup', 'Control')
      window.dispatchEvent(new Event('blur'))
      check(!labelHidden(), 'Always-visible note names disappeared after releasing Ctrl or losing focus')
      document.querySelector('#piano-settings').click()
      check(document.querySelector('#settings-menu').classList.contains('open'), 'Piano settings did not open')
      noteNamesSetting.click()
      checkNoteNamesToggle(false)
      check(labelHidden(), 'Turning off note names in settings did not hide them')
      noteNamesSetting.click()
      checkNoteNamesToggle(true)
      check(!labelHidden(), 'Turning on note names in settings did not reveal them')
      document.querySelector('#settings-menu .close-popup').click()
      key('keydown', 'Control', true)
      noteNames.click()
      checkNoteNamesToggle(false)
      check(!labelHidden(), 'Turning off note names overrode the held Ctrl key')
      key('keyup', 'Control')
      check(labelHidden() && label.isConnected, 'Releasing Ctrl after turning off the toolbar toggle did not hide the existing labels')
      const root = document.querySelector('#piano-svg [data-note-id]').dataset.noteId
      gesture(root)
      document.querySelector('#root-numerator').value = '10'
      document.querySelector('#root-denominator').value = '9'
      document.querySelector('#root-add-ratio').click()
      check([...document.querySelectorAll('.piano-label')].some(label => label.textContent.includes('D4⁵')), 'Off-grid 10/9 did not display D with a superscript 5')
      check(![...document.querySelectorAll('.piano-label')].some(label => label.textContent.includes('≈')), 'Note names still contain approximation signs')
      document.querySelector('#piano-undo').click(); gesture(root)
      document.querySelector('#root-menu [data-chord-limit="11"]').click()
      check(document.querySelector('#root-menu [data-chord="otonal-neutral"]'), '11-limit chord menu missing')
      const chords = document.querySelector('#root-menu [data-chord-menu]')
      check(!chords.querySelector('a,p') && !chords.textContent.includes('Wiki'), 'Chord menu contains unwanted links or introductions')
      check(chords.querySelector('.ratio-quick') && chords.querySelector('.ratio-preset-panel'), 'Chord menu does not share the ratio controls style')
      document.querySelector('#root-menu [data-chord="otonal-neutral"]').click()
      const chord = await waitForAutosave(project => project.tracks[0].notes.length === 4, 'Chord did not autosave')
      const track = chord.tracks[0], count = track.notes.length
      check(count === 4 && track.notes.some(note => note.parentId === root && note.ratio.numerator === 11 && note.ratio.denominator === 9), 'Exact 11-limit chord not created (existing fifth should be reused)')
      document.querySelector('#piano-undo').click()
      await waitForAutosave(project => project.tracks[0].notes.length === 3, 'Chord did not undo atomically')
      document.querySelector('#redo-button').click()
      await waitForAutosave(project => project.tracks[0].notes.length === count, 'Chord redo failed')
      const child = saved().tracks[0].notes.find(note => note.parentId === root && note.ratio.numerator === 11).id
      gesture(child)
      check(document.querySelector('#note-menu').classList.contains('open'), 'Child note menu missing')
      document.querySelector('#note-menu [data-chord-limit="7"]').click()
      document.querySelector('#note-menu [data-chord="harmonic-seventh"]').click()
      await waitForAutosave(project => project.tracks[0].notes.length === count + 3, 'Child-note chord failed')
      gesture(root)
      document.querySelector('#root-menu [data-chord-limit="11"]').click()
      return { localFileEntry: true, ctrlLabels: true, rootChord: true, childChord: true, undoRedo: true, gestureRoot: root }
    })
    await capture(path.join(folder, 'one-click-chords.png'))
    const gestures = await run(async waitForAutosave => {
      const check = (condition, message) => { if (!condition) throw new Error(message) }
      const point = (type, target, x, y, pointerId = 21) =>
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId }))
      const canvas = document.querySelector('#piano-canvas')
      document.querySelector('#piano-overlay').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      document.querySelector('#tool-select').click()
      point('pointerdown', canvas, 150, 150)
      point('pointermove', document, 350, 260)
      await new Promise(resolve => requestAnimationFrame(resolve))
      check(canvas.querySelector('.selection-marquee'), 'Marquee did not start')
      point('pointercancel', document, 350, 260, 22)
      check(canvas.querySelector('.selection-marquee'), 'An unrelated pointer cancelled the marquee')
      point('pointercancel', document, 350, 260)
      point('pointermove', document, 450, 320)
      point('pointerup', document, 450, 320)
      check(!canvas.querySelector('.selection-marquee'), 'Cancelled marquee left a box or a move listener')

      document.querySelector('#tool-pen').click()
      point('pointerdown', canvas, 400, 180)
      point('pointermove', document, 450, 200)
      check(canvas.classList.contains('panning'), 'Panning did not start')
      window.dispatchEvent(new Event('blur'))
      point('pointermove', document, 600, 300)
      point('pointerup', document, 600, 300)
      check(!canvas.classList.contains('panning'), 'Blur left a panning class or listener')

      const hit = () => canvas.querySelector('[data-note-id="feature-root"] .note-hit')
      const rect = canvas.getBoundingClientRect()
      const x = rect.left + (Number(hit().getAttribute('x1')) + Number(hit().getAttribute('x2'))) / 2
      const y = rect.top + Number(hit().getAttribute('y1'))
      point('pointerdown', hit(), x, y)
      point('pointermove', document, x + 24, y)
      window.dispatchEvent(new Event('blur'))
      const lastX = hit().getAttribute('x1')
      point('pointermove', document, x + 90, y)
      point('pointerup', document, x + 90, y)
      check(hit().getAttribute('x1') === lastX && !document.querySelector('#root-menu').classList.contains('open'), 'Blur left the note drag active')
      await waitForAutosave(project => project.tracks[0].notes[0].beat === .5, 'Interrupted note drag did not save its last position')
      document.querySelector('#piano-undo').click()
      await waitForAutosave(project => project.tracks[0].notes[0].beat === 0, 'Interrupted note drag could not be undone')

      document.querySelector('#back-to-tracks').click()
      const row = () => document.querySelector('.track-row')
      const initialHeight = parseFloat(row().style.getPropertyValue('--track-height'))
      point('pointerdown', row().querySelector('[data-action="resize"]'), 160, 140)
      point('pointermove', document, 160, 165)
      point('pointercancel', document, 160, 165)
      point('pointermove', document, 160, 205)
      point('pointerup', document, 160, 205)
      check(parseFloat(row().style.getPropertyValue('--track-height')) === initialHeight + 25, 'Cancelled track resize left a move listener')
      await waitForAutosave(project => project.tracks[0].height === initialHeight + 25, 'Interrupted track resize did not save')
      document.querySelector('#undo-button').click()
      await waitForAutosave(project => project.tracks[0].height === initialHeight, 'Interrupted track resize could not be undone')
      return { marqueeCancel: true, panBlur: true, noteDragBlur: true, resizeCancel: true }
    })
    const transport = await run(async waitForAutosave => {
      const check = (value, message) => { if (!value) throw new Error(message) }
      const set = (input, value) => { input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })) }
      const signature = document.querySelector('#signature-select'), globalSignature = document.querySelector('#global-signature')
      const initialSignature = signature.value
      check(signature instanceof HTMLInputElement && globalSignature instanceof HTMLInputElement, 'A time signature control is still a fixed select')
      set(signature, ' 4 / 3 ')
      check(globalSignature.value === '4/3' && signature.value === '4/3', 'Transport signature did not sync to global settings')
      await waitForAutosave(project => project.signature === '4/3', 'Irrational meter did not autosave')
      set(globalSignature, '7/12')
      check(signature.value === '7/12', 'Global signature did not sync to transport')
      set(globalSignature, '0/12')
      check(globalSignature.value === '7/12', 'Invalid signature replaced the last valid value')
      set(globalSignature, initialSignature)

      const snap = document.querySelector('#piano-view #snap-select'), metronome = document.querySelector('#piano-view #piano-metronome')
      check(snap && metronome && !document.querySelector('#global-snap, #global-metronome, #track-view #snap-select'), 'Piano controls are not consolidated')
      const oldSnap = snap.value, oldMetro = metronome.getAttribute('aria-pressed') === 'true'
      set(snap, '0.5'); metronome.click()
      check(document.querySelector('#settings-snap').textContent === snap.selectedOptions[0].textContent, 'Piano settings display is out of sync')
      check(metronome.getAttribute('aria-pressed') === String(!oldMetro), 'Piano metronome does not expose its pressed state')
      await waitForAutosave(project => project.snap === .5 && project.metronome === !oldMetro, 'Piano controls did not autosave')
      set(snap, oldSnap); metronome.click()
      await waitForAutosave(project => project.snap === Number(oldSnap) && project.metronome === oldMetro, 'Piano controls did not restore')
      return { freeMeter: true, pianoSnap: true, pianoMetronome: true }
    })
    const tuningResult = await run(async waitForAutosave => {
      const check = (value, message) => { if (!value) throw new Error(message) }
      const set = (selector, value) => { const input = document.querySelector(selector); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) }
      document.querySelector('#piano-overlay').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      document.querySelector('#global-scale').click()
      check(!document.querySelector('#scale-mode'), 'Legacy fixed mode selector still exists in tuning settings')
      check(document.querySelector('#scale-tonic-hz'), 'Tonic Hz input missing from tuning settings')
      set('#scale-tonic', '9'); set('#scale-tonic-hz', '432')
      document.querySelector('#scale-apply').click()
      await waitForAutosave(project => project.pitchTonic === 9 && project.referenceHz === 432, 'Project did not save tonic and Hz')
      document.querySelector('#global-scale').click()
      check(document.querySelector('#scale-tonic-hz').value === '432', 'Reopening tuning editor lost tonic Hz')
      document.querySelector('#scale-tonic-hz-reset').click()
      set('#scale-tonic', '0')
      set('#scale-system', 'ratio'); document.querySelector('#scale-add-interval').click()
      set('[data-part="n"]', '11'); set('[data-part="d"]', '9')
      check(document.querySelector('[data-tuning-name]').textContent === 'E♭', 'Unnamed 11/9 lost its default pitch name')
      check(document.querySelector('[data-tuning-cents]').textContent === (1200 * Math.log2(11 / 9)).toFixed(1) + '¢', '11/9 cents were rounded to a semitone')
      set('[data-part="name"]', '中性音 <N>')
      let exported
      window.desktop = { saveTuning: async payload => { exported = payload.text; return { path: 'test.jituning' } } }
      document.querySelector('#scale-export').click(); await new Promise(resolve => setTimeout(resolve, 20))
      check(JSON.parse(exported).intervals[0].name === '中性音 <N>', 'Tuning export lost custom name')
      document.querySelector('#scale-apply').click()
      await waitForAutosave(project => project.tuningIntervals[0]?.name === '中性音 <N>', 'Project lost custom name')
      check([...document.querySelectorAll('.piano-label')].some(label => label.textContent.includes('中性音 <N>')), 'Note labels disagree with custom tuning')
      check(!document.querySelector('.piano-label n'), 'Custom name interpreted as markup')
      document.querySelector('#global-scale').click()
      window.desktop.openTuning = async () => ({ text: exported, path: 'test.jituning' })
      document.querySelector('#scale-import').click(); await new Promise(resolve => setTimeout(resolve, 20))
      check(document.querySelector('[data-part="name"]').value === '中性音 <N>', 'Tuning import lost custom name')
      set('#scale-system', 'regular')
      set('#scale-regular-preset', 'marvel')
      check(!document.querySelector('#scale-third-row').classList.contains('hidden'), 'Marvel lost its independent third generator')
      set('#scale-generator-fifth', '700.61'); set('#scale-generator-third', '383.52')
      check(document.querySelector('#scale-regular-mapping').textContent.includes('Rank-3 · 225/224 = 1'), 'Marvel is mislabeled')
      document.querySelector('#scale-export').click(); await new Promise(resolve => setTimeout(resolve, 20))
      check(JSON.parse(exported).regularTemperament.thirdCents === 383.52, 'Marvel dropped its independent third on export')
      set('#scale-regular-preset', 'septimal-meantone')
      check(document.querySelector('#scale-third-row').classList.contains('hidden'), 'Septimal meantone exposes a second generator')
      check(document.querySelector('#scale-regular-mapping').textContent.includes('Rank-2 · 81/80 = 1 · 225/224 = 1'), 'Septimal meantone is mislabeled')
      set('#scale-system', 'cents')
      document.querySelector('#scale-add-interval').click()
      set('[data-part="cents"]', '386.31'); set('#scale-reference-hz', '442')
      document.querySelector('#scale-export').click(); await new Promise(resolve => setTimeout(resolve, 20))
      const free = JSON.parse(exported)
      check(free.system === 'cents' && free.referenceHz === 442 && free.keyboardMapping.referenceKey === 69 && free.intervals.some(interval => interval.cents === 386.31), 'Free Cents dropped its scale or A4 reference on export')
      // Regression: importing a KBM keyboard map and clicking Apply without touching tonic Hz must preserve keyboardMapping.
      const kbmExported = JSON.stringify({
        version: 1, name: 'KBM Keep', tonic: 0, system: 'edo', mode: 'chromatic', edo: 12,
        harmonizeRatiosToEdo: false, intervals: [], referenceHz: 440,
        keyboardMapping: { firstKey: 0, lastKey: 127, middleKey: 60, referenceKey: 69, periodDegree: 12, degrees: Array.from({ length: 12 }, (_, i) => i) }
      })
      window.desktop.openTuning = async () => ({ text: kbmExported, path: 'kbm-keep.jituning' })
      document.querySelector('#scale-import').click(); await new Promise(resolve => setTimeout(resolve, 20))
      document.querySelector('#scale-apply').click()
      await waitForAutosave(project => project.tuningSystem === 'edo' && project.keyboardMapping?.referenceKey === 69 && project.referenceHz === 440, 'Applying imported KBM tuning dropped keyboardMapping')
      delete window.desktop
      return { regularTemperament: true, freeCents: true, customLabels: true, tonicHz: true, kbmPreserved: true, exportImport: true, labelEscaping: true }
    })
    await capture(path.join(folder, 'custom-tuning.png'))
    const sf2Result = await run(async waitForAutosave => {
      const check = (value, message) => { if (!value) throw new Error(message) }
      const saved = () => JSON.parse(localStorage.getItem('ji-daw-autosave-v2')).tracks[0]
      const wait = async predicate => { const deadline = performance.now() + 90000; while (!predicate()) { if (performance.now() > deadline) throw new Error('Timed out: ' + document.querySelector('#toast').textContent); await new Promise(resolve => setTimeout(resolve, 40)) } }
      document.querySelector('#piano-overlay').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      document.querySelector('#back-to-tracks').click()
      let input = document.querySelector('.track-instrument')
      input.value = 'bundled:touhou'; input.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => saved().instrument.bundledId === 'touhou')
      const pitches = track => JSON.stringify(track.notes.map(({ id, frequency, parentId, ratio, ghost }) => [id, frequency, parentId, ratio, ghost]))
      const melody = pitches(saved())
      input = document.querySelector('.track-instrument')
      const percussion = [...input.options].find(option => option.textContent.includes('[128:'))
      check(percussion, 'No percussion preset')
      input.value = percussion.value; input.dispatchEvent(new Event('change', { bubbles: true }))
      await waitForAutosave(project => project.tracks[0].type === 'drum' && project.tracks[0].instrument.bank === 128, 'SF2 drum preset did not change editor type')
      check(pitches(saved()) === melody, 'SF2 percussion changed the melodic metadata')
      document.querySelector('#undo-button').click()
      await waitForAutosave(project => project.tracks[0].type === 'instrument', 'SF2 percussion switch could not be undone')
      check(pitches(saved()) === melody, 'Undo changed the melodic metadata')
      document.querySelector('#redo-button').click()
      await waitForAutosave(project => project.tracks[0].type === 'drum', 'SF2 percussion switch could not be redone')
      check(pitches(saved()) === melody, 'Redo changed the melodic metadata')
      document.querySelector('.overview-lane .overview-note').click()
      check(document.querySelector('#piano-view').classList.contains('drum-mode'), 'SF2 still opens harmony editor')
      const id = saved().notes[0].id, node = document.querySelector('#piano-svg [data-note-id="' + id + '"] .note-hit'), rect = document.querySelector('#piano-canvas').getBoundingClientRect()
      // Converted melodic notes can lie below the first screen: scroll to their row.
      const y = Number(node?.getAttribute('y1') || 0)
      if (!node) document.querySelector('#piano-canvas').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 1000 }))
      const pad = document.querySelector('[data-drum-pad="midi-51"]')
      if (!pad) document.querySelector('#piano-canvas').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 700 }))
      await new Promise(resolve => requestAnimationFrame(resolve))
      const hit = document.querySelector('#piano-svg .note-hit')
      if (hit) {
        const x = rect.left + Number(hit.getAttribute('x1')) + 8, cy = rect.top + Number(hit.getAttribute('y1'))
        hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
      } else {
        const canvas = document.querySelector('#piano-canvas'), row = document.querySelector('[data-drum-pad] rect')
        const x = rect.left + 400, cy = rect.top + Number(row.getAttribute('y')) + 20
        canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
        const note = document.querySelector('#piano-svg .note-hit')
        note.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: x, clientY: cy, pointerId: 1 }))
      }
      const select = document.querySelector('#drum-note-voice')
      check(select.options.length > 10 && [...select.options].some(option => option.value === 'midi-81'), 'SF2 kit limited to ten voices')
      select.value = 'midi-81'; select.dispatchEvent(new Event('change', { bubbles: true }))
      await waitForAutosave(project => project.tracks[0].notes.some(note => note.drumId === 'midi-81'), 'High percussion key not saved')
      const melodicIds = new Set(JSON.parse(melody).map(note => note[0]))
      check(pitches({ notes: saved().notes.filter(note => melodicIds.has(note.id)) }) === melody, 'Editing a drum key changed its melodic metadata')
      check(document.querySelector('#root-menu').classList.contains('drum-menu'), 'Drum note shows ratio/chord controls')
      const labels = [...select.options].slice(0, 5).map(option => option.textContent)
      document.querySelector('#piano-overlay').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      return { automaticDrumEditor: true, voices: select.options.length, key81: true, labels }
    })
    await capture(path.join(folder, 'sf2-percussion.png'))
    // Reload exercises persisted MIDI keys, labels and preset classification.
    await win.loadURL(server.resolvedUrls.local[0])
    await run(async waitForAutosave => {
      const deadline = performance.now() + 90000
      while (!document.querySelector('.track-instrument')?.selectedOptions[0]?.textContent.includes('[128:')) { if (performance.now() > deadline) throw new Error('SF2 restore timed out'); await new Promise(resolve => setTimeout(resolve, 40)) }
      document.querySelector('.overview-lane .overview-note').click()
      if (!document.querySelector('#piano-view').classList.contains('drum-mode')) throw new Error('Reload lost drum editor')
      const saved = JSON.parse(localStorage.getItem('ji-daw-autosave-v2')).tracks[0]
      if (!saved.notes.some(note => note.drumId === 'midi-81')) throw new Error('Reload lost key 81')
      const pitches = track => JSON.stringify(track.notes.map(({ id, frequency, parentId, ratio, ghost }) => [id, frequency, parentId, ratio, ghost]))
      const originalPitches = pitches(saved)
      document.querySelector('#back-to-tracks').click()
      let text
      window.desktop = { saveProject: async payload => { text = payload.text; return { path: 'restored.jidaw' } } }
      document.querySelector('#save-project').click()
      if (pitches(JSON.parse(text).tracks[0]) !== originalPitches) throw new Error('SF2 reload changed pitch metadata in memory')
      delete window.desktop
      const input = document.querySelector('.track-instrument')
      input.value = [...input.options].find(option => option.value.startsWith('sf2-program:') && option.textContent.includes('[0:')).value
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const restored = await waitForAutosave(project => project.tracks[0].type === 'instrument', 'Melody preset did not autosave')
      if (pitches(restored.tracks[0]) !== originalPitches) throw new Error('Switching back to melody changed pitch metadata')
    })
    console.log(JSON.stringify({ ok: true, defaults, chords: chordResult, gestures, transport, tuning: tuningResult, sf2: sf2Result, reload: true }, null, 2))
  } catch (error) { console.error(error); process.exitCode = 1 }
  finally { win?.destroy(); await server?.close(); app.exit(process.exitCode || 0) }
})
