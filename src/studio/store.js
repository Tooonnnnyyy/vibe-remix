// Holds the project and the view state, tells listeners when either changed,
// and keeps the undo history. History is snapshot-based: before an edit the
// whole project is serialized; undo swaps that snapshot back in. Projects are
// a few kilobytes of JSON, so this stays simple and always correct.

const HISTORY_LIMIT = 100

export function createStore(project) {
  const listeners = new Set()
  let pending = null

  const store = {
    project,
    view: {
      ppb: 28, // timeline zoom: pixels per beat
      rollPpb: 56, // piano-roll zoom
      snap: 0.25, // grid in beats (0.25 = sixteenth note), 0 = off
      selectedTrackId: project.tracks[0]?.id ?? null,
      selectedClipId: null,
      selectedNotes: new Set(),
      focus: 'timeline', // which area Delete / arrow keys act on
      panel: 'clip',
      octave: 4,
      velocity: 0.8,
      sustain: false,
      scaleLock: true, // keys and drawn notes snap to the project's scale
      quantizeRec: false,
      countIn: true
    },
    undoStack: [],
    rev: 0, // goes up with every committed edit, undo, redo and load
    redoStack: [],

    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    // kind: 'project' (arrangement changed) | 'mix' (levels only, no re-render)
    //     | 'view' (selection, zoom) | 'pattern' (a pattern clip finished compiling)
    emit(kind = 'project') {
      for (const fn of listeners) fn(kind)
    },

    // Bracket an edit made of many small mutations (a drag) into one undo step.
    begin() {
      if (pending === null) pending = JSON.stringify(store.project)
    },
    end(kind = 'project') {
      if (pending !== null && pending !== JSON.stringify(store.project)) {
        store.undoStack.push(pending)
        store.rev++
        if (store.undoStack.length > HISTORY_LIMIT) store.undoStack.shift()
        store.redoStack.length = 0
      }
      pending = null
      store.emit(kind)
    },
    get editing() {
      return pending !== null
    },

    change(mutate, kind = 'project') {
      store.begin()
      const result = mutate(store.project)
      store.end(kind)
      return result
    },

    undo() {
      if (!store.undoStack.length) return false
      store.redoStack.push(JSON.stringify(store.project))
      store.rev++
      restore(JSON.parse(store.undoStack.pop()))
      return true
    },
    redo() {
      if (!store.redoStack.length) return false
      store.undoStack.push(JSON.stringify(store.project))
      store.rev++
      restore(JSON.parse(store.redoStack.pop()))
      return true
    },

    // Swap in a different project (new / open / demo). Clears history.
    load(next) {
      store.undoStack.length = 0
      store.rev++
      store.redoStack.length = 0
      restore(next)
    }
  }

  function restore(next) {
    pending = null
    store.project = next
    const { view } = store
    if (!next.tracks.some((t) => t.id === view.selectedTrackId)) view.selectedTrackId = next.tracks[0]?.id ?? null
    if (!next.clips.some((c) => c.id === view.selectedClipId)) view.selectedClipId = null
    view.selectedNotes = new Set()
    store.emit('project')
  }

  return store
}
