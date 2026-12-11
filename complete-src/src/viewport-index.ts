import { indexNoteRelationships } from './note-relationships'
import type { JiNote } from './types'

/** Sorted starts plus a max-end tree for overlap queries, including long notes. */
export class TimeIndex<T> {
  private readonly intervals: Array<{ value: T; start: number; end: number }>
  private readonly maxEnds: Float64Array
  private readonly leafCount: number

  constructor(values: readonly T[], startOf: (value: T) => number, endOf: (value: T) => number) {
    this.intervals = values.map(value => ({ value, start: startOf(value), end: endOf(value) }))
      .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end >= start)
      .sort((a, b) => a.start - b.start)
    this.leafCount = 2 ** Math.ceil(Math.log2(Math.max(1, this.intervals.length)))
    this.maxEnds = new Float64Array(this.leafCount * 2).fill(-Infinity)
    this.intervals.forEach(({ end }, index) => { this.maxEnds[this.leafCount + index] = end })
    for (let node = this.leafCount - 1; node > 0; node--) this.maxEnds[node] = Math.max(this.maxEnds[2 * node], this.maxEnds[2 * node + 1])
  }

  private bound(time: number, inclusive = false): number {
    let low = 0, high = this.intervals.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2), start = this.intervals[mid].start
      if (start < time || (inclusive && start === time)) low = mid + 1
      else high = mid
    }
    return low
  }

  /** Events starting in [from, to), ordered by start time. */
  *starting(from: number, to: number): IterableIterator<T> {
    const end = this.bound(to)
    for (let index = this.bound(from); index < end; index++) yield this.intervals[index].value
  }

  /** Intervals touching [from, to], with an optional exclusive upper start bound. */
  overlapping(from: number, to: number, includeEnd = true): T[] {
    const result: T[] = [], end = this.bound(to, includeEnd)
    const visit = (node: number, left: number, right: number) => {
      if (left >= end || this.maxEnds[node] < from) return
      if (right - left === 1) { result.push(this.intervals[left].value); return }
      const middle = (left + right) / 2
      visit(node * 2, left, middle)
      visit(node * 2 + 1, middle, right)
    }
    if (to >= from) visit(1, 0, this.leafCount)
    return result
  }
}

export class NoteViewportIndex {
  readonly relationships
  private readonly timeline: TimeIndex<JiNote>
  private readonly order = new Map<JiNote, number>()

  constructor(notes: readonly JiNote[]) {
    this.relationships = indexNoteRelationships(notes)
    this.timeline = new TimeIndex(notes, note => note.beat, note => note.beat + note.duration)
    notes.forEach((note, index) => this.order.set(note, index))
  }

  notesInView(left: number, right: number, moving?: ReadonlySet<JiNote>): JiNote[] {
    const notes = this.timeline.overlapping(left, right)
    // Keep the base index fixed during a gesture and merge edits in paint order.
    const visible = moving ? notes.filter(note => !moving.has(note)) : notes
    for (const note of moving ?? []) if (note.beat <= right && note.beat + note.duration >= left) visible.push(note)
    return this.inPaintOrder(visible)
  }

  connectedChildren(visible: readonly JiNote[]): JiNote[] {
    const children = new Set<JiNote>()
    for (const note of visible) {
      if (note.parentId && note.ratio) children.add(note)
      for (const child of this.relationships.childrenByParent.get(note.id) ?? []) if (child.ratio) children.add(child)
    }
    return this.inPaintOrder([...children])
  }

  private inPaintOrder(notes: JiNote[]): JiNote[] {
    return notes.sort((a, b) => this.order.get(a)! - this.order.get(b)!)
  }
}
