import { client } from './backend'
import { APPEARANCE_DEFAULTS, appearanceOf, type Appearance } from './theme'
import type { Look, SavedTheme } from '../types'
import { useStore } from '../store'

/** Appearance changes show at once and are saved a moment later, so dragging a slider stays smooth. */
let pending: Partial<Appearance> = {}
let timer: ReturnType<typeof setTimeout> | undefined
let lastEdit = 0
const undo: Appearance[] = []

export const pendingAppearance = (): Partial<Appearance> => pending
export const canUndo = (): boolean => undo.length > 0

function flush(): void {
  clearTimeout(timer)
  timer = undefined
  const patch = pending
  if (!Object.keys(patch).length) return
  if (client.send({ type: 'settings.set', patch })) pending = {}
  else timer = setTimeout(flush, 1500) // not connected right now: keep it and try again
}

function apply(patch: Partial<Appearance>): void {
  pending = { ...pending, ...patch }
  useStore.setState((s) => ({ settings: { ...s.settings, ...patch } }))
  clearTimeout(timer)
  timer = setTimeout(flush, 220)
}

function remember(): void {
  if (Date.now() - lastEdit > 700) { // one drag is one undo step
    undo.push(appearanceOf(useStore.getState().settings))
    if (undo.length > 50) undo.shift()
  }
  lastEdit = Date.now()
}

export function setAppearance(patch: Partial<Appearance>): void {
  remember()
  apply(patch)
}
export const setLook = (patch: Partial<Look>): void => setAppearance({ look: { ...useStore.getState().settings.look, ...patch } })
export const resetAppearance = (): void => { lastEdit = 0; setAppearance(APPEARANCE_DEFAULTS) }
export function undoAppearance(): void {
  const last = undo.pop()
  lastEdit = 0
  if (last) apply(last)
}

const saveThemes = (themes: SavedTheme[]): void => {
  useStore.setState((s) => ({ settings: { ...s.settings, themes } }))
  client.send({ type: 'settings.set', patch: { themes } })
}
export function saveTheme(name: string): void {
  const s = useStore.getState().settings
  const same = s.themes.find((t) => t.name.toLowerCase() === name.toLowerCase())
  const entry: SavedTheme = { ...appearanceOf(s), id: same?.id ?? crypto.randomUUID(), name }
  saveThemes(same ? s.themes.map((t) => (t.id === same.id ? entry : t)) : [...s.themes, entry].slice(-40))
}
export const deleteTheme = (id: string): void => saveThemes(useStore.getState().settings.themes.filter((t) => t.id !== id))
export function applyTheme({ id: _i, name: _n, ...a }: SavedTheme): void {
  lastEdit = 0
  setAppearance(a)
}
