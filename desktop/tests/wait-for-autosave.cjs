module.exports = async function waitForAutosave(predicate, message) {
  const deadline = performance.now() + 5000
  for (;;) {
    const saved = JSON.parse(localStorage.getItem('ji-daw-autosave-v2'))
    if (saved && predicate(saved)) return saved
    if (performance.now() > deadline) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
