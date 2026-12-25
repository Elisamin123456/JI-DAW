import { deserializeProject, serializeProject } from './project-codec'
import type { JiProject } from './types'

export const AUTOSAVE_KEY = 'ji-daw-autosave-v2'
const AUTOSAVE_DELAY_MS = 250
const HISTORY_LIMIT = 100

interface ProjectStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

interface ProjectStoreOptions {
  storage: () => ProjectStorage
  onStorageError?: (error: unknown) => void
  autosaveDelayMs?: number
}

export class ProjectStore {
  readonly #history: string[] = []
  readonly #future: string[] = []
  #timer: ReturnType<typeof setTimeout> | undefined
  #storageFailed = false
  #project: JiProject
  dirty = false

  constructor(createProject: () => JiProject, private readonly options: ProjectStoreOptions) {
    this.#project = this.readSetting(AUTOSAVE_KEY, deserializeProject) ?? createProject()
  }

  get project(): JiProject { return this.#project }

  replace(project: JiProject, preserveHistory = false): void {
    this.flushAutosave()
    this.#project = project
    this.dirty = false
    if (!preserveHistory) {
      this.#history.length = 0
      this.#future.length = 0
    }
  }

  checkpoint(): void {
    const snapshot = serializeProject(this.#project, false)
    if (this.#history.at(-1) !== snapshot) this.#history.push(snapshot)
    if (this.#history.length > HISTORY_LIMIT) this.#history.shift()
    this.#future.length = 0
  }

  undo(): boolean { return this.restoreSnapshot(this.#history, this.#future) }
  redo(): boolean { return this.restoreSnapshot(this.#future, this.#history) }

  private restoreSnapshot(from: string[], to: string[]): boolean {
    const snapshot = from.pop()
    if (snapshot === undefined) return false
    to.push(serializeProject(this.#project, false))
    // History contains snapshots of the live model. File normalization belongs at load time.
    this.#project = JSON.parse(snapshot) as JiProject
    this.commit()
    return true
  }

  commit(): void {
    this.dirty = true
    this.cancelAutosave()
    this.#timer = setTimeout(() => this.flushAutosave(), this.options.autosaveDelayMs ?? AUTOSAVE_DELAY_MS)
  }

  flushAutosave(): void {
    if (this.#timer === undefined) return
    this.cancelAutosave()
    this.writeSetting(AUTOSAVE_KEY, serializeProject(this.#project, false))
  }

  private cancelAutosave(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
  }

  readSetting<T>(key: string, decode: (text: string) => T): T | null {
    try {
      const text = this.options.storage().getItem(key)
      return text === null ? null : decode(text)
    } catch { return null }
  }

  writeSetting(key: string, value: string): boolean {
    try {
      this.options.storage().setItem(key, value)
      if (key === AUTOSAVE_KEY) this.#storageFailed = false
      return true
    } catch (error) {
      if (key !== AUTOSAVE_KEY || !this.#storageFailed) this.options.onStorageError?.(error)
      if (key === AUTOSAVE_KEY) this.#storageFailed = true
      return false
    }
  }
}
