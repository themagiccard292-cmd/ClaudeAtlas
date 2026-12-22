import type { Look, Provider, Settings } from '../types'

/** ChatGPT's blue (kept here so the theme engine has no store dependency). */
const CHATGPT_BLUE = '#2F6FEB'
const CHATGPT_GLOW = '#3B8BFF'

/** Appearance engine: turns the appearance settings into CSS variables on <html>. Runs in every window. */

export const COLOR_KEYS = ['bg', 'soft', 'card', 'hover', 'line', 'ink', 'muted', 'accent', 'bubble', 'ok', 'warn', 'danger', 'claude', 'gpt'] as const
export type ColorKey = (typeof COLOR_KEYS)[number]
export type Colors = Record<ColorKey, string>

export const COLOR_LABELS: Record<ColorKey, [name: string, hint: string]> = {
  bg: ['Background', 'The main area behind chats and pages'],
  soft: ['Sidebar', 'Sidebar, menus and quiet areas'],
  card: ['Cards and inputs', 'Message box, cards and dialogs'],
  hover: ['Hover and selected', 'Rows under the pointer or selected'],
  line: ['Borders', 'Lines and outlines'],
  ink: ['Text', 'Main text'],
  muted: ['Quiet text', 'Hints, labels and times'],
  accent: ['Accent', 'Buttons, links and highlights'],
  bubble: ['Your messages', 'The bubble around what you write'],
  ok: ['Success', 'Finished and connected'],
  warn: ['Warning', 'Needs attention'],
  danger: ['Danger', 'Errors and Stop'],
  claude: ['Claude', 'Marks Claude’s messages and buttons'],
  gpt: ['ChatGPT', 'Marks ChatGPT’s messages and buttons'],
}

const LIGHT_STATUS = { ok: '#3C8A58', warn: '#B07312', danger: '#C23B2B', claude: '#C96442', gpt: '#2F6FEB' }
const DARK_STATUS = { ok: '#6FBF8A', warn: '#E0AF55', danger: '#EF7B6D', claude: '#D97757', gpt: '#5B9BFF' }
/** bg, sidebar, card, hover, border, text, quiet text, accent */
type Eight = [string, string, string, string, string, string, string, string]
const colors = (c: Eight, dark: boolean): Colors => ({
  bg: c[0], soft: c[1], card: c[2], hover: c[3], line: c[4], ink: c[5], muted: c[6], accent: c[7], bubble: c[3], ...(dark ? DARK_STATUS : LIGHT_STATUS),
})
const palette = (id: Look['palette'], name: string, hint: string, light: Eight, dark: Eight) => ({ id, name, hint, light: colors(light, false), dark: colors(dark, true) })

export const PALETTES = [
  palette('graphite', 'Graphite', 'DZA Vector’s own black and white',
    ['#F5F5F4', '#ECECEA', '#FFFFFF', '#E1E1DE', '#D3D3CF', '#191A1B', '#606265', '#26282B'],
    ['#1D1E20', '#161718', '#27292B', '#333538', '#424548', '#F1F2F3', '#A2A5A9', '#ECEDEE']),
  palette('warm', 'Warm', 'The look before DZA Vector: cream and terracotta',
    ['#F5F4EF', '#EEECE4', '#FFFFFF', '#E8E5DA', '#DEDACD', '#1F1E1D', '#6F6E68', '#C96442'],
    ['#262624', '#1F1E1D', '#30302E', '#3A3A37', '#43433F', '#F5F4EE', '#A3A19A', '#D97757']),
  palette('plum', 'Plum', 'Soft grey with a deep plum',
    ['#F6F5F7', '#EEECF0', '#FFFFFF', '#E5E1E8', '#D8D3DC', '#1E1A21', '#67616D', '#7A2E8E'],
    ['#211E24', '#19171C', '#2B272F', '#37323C', '#45404B', '#F3F0F5', '#A9A2B0', '#D9A0E8']),
  palette('tide', 'Tide', 'Calm deep teal',
    ['#F3F6F5', '#E9EEEC', '#FFFFFF', '#DDE6E3', '#CDD8D5', '#14211F', '#566763', '#0B7468'],
    ['#1A2423', '#141C1B', '#22302E', '#2C3D3A', '#3A4D4A', '#EAF4F1', '#9DB2AD', '#5FD0BC']),
  palette('cool', 'Cool', 'Soft blue-grey',
    ['#F2F5F8', '#E9EEF3', '#FFFFFF', '#DEE5EC', '#CFD8E1', '#1B1F24', '#66707B', '#C96442'],
    ['#1E2329', '#181C21', '#262C34', '#313842', '#3A424C', '#E8EDF2', '#98A2AE', '#D97757']),
  palette('neutral', 'Neutral', 'Plain greys',
    ['#F6F6F6', '#EEEEEE', '#FFFFFF', '#E4E4E4', '#D8D8D8', '#1E1E1E', '#6B6B6B', '#C96442'],
    ['#232323', '#1B1B1B', '#2E2E2E', '#393939', '#444444', '#F2F2F2', '#A0A0A0', '#D97757']),
  palette('contrast', 'High contrast', 'Black and white with strong lines',
    ['#FFFFFF', '#F2F2F2', '#FFFFFF', '#E6E6E6', '#8A8A8A', '#000000', '#3F3F3F', '#C96442'],
    ['#000000', '#0B0B0B', '#141414', '#262626', '#8E8E8E', '#FFFFFF', '#C8C8C8', '#D97757']),
]

export const ACCENTS: Array<{ name: string; hex: string }> = [
  { name: 'Theme colour', hex: '' }, // whatever the chosen theme uses
  { name: 'Terracotta', hex: '#C96442' },
  { name: 'Ocean', hex: '#3B82C4' },
  { name: 'Forest', hex: '#3C8A58' },
  { name: 'Violet', hex: '#7C5CBF' },
  { name: 'Rose', hex: '#D6537A' },
  { name: 'Amber', hex: '#C98A1B' },
  { name: 'Teal', hex: '#1F9E94' },
  { name: 'Slate', hex: '#5B6B80' },
]

export const GLOWS: Array<{ name: string; hex: string }> = [
  { name: 'Match the AI', hex: '' },
  { name: 'Blue', hex: '#3B9BFF' },
  { name: 'Green', hex: '#2FD27A' },
  { name: 'Purple', hex: '#A66BFF' },
  { name: 'Pink', hex: '#FF5C9A' },
  { name: 'White', hex: '#FFFFFF' },
]

/** '' = the theme's own font. The first two ship with the app; the others come from the computer. */
export const FONTS: Array<[value: string, name: string]> = [
  ['Inter Variable', 'Inter'],
  ['Newsreader Variable', 'Newsreader'],
  ['system-ui', 'System font'],
  ['Georgia', 'Georgia'],
  ['Verdana', 'Verdana'],
  ['Atkinson Hyperlegible', 'Atkinson Hyperlegible'],
  ['OpenDyslexic', 'OpenDyslexic'],
]
export const CODE_FONTS: Array<[value: string, name: string]> = [
  ['', 'Default'],
  ['Cascadia Code', 'Cascadia Code'],
  ['Consolas', 'Consolas'],
  ['JetBrains Mono', 'JetBrains Mono'],
  ['Fira Code', 'Fira Code'],
  ['Ubuntu Mono', 'Ubuntu Mono'],
]

export const LOOK_DEFAULTS: Look = {
  palette: 'graphite', light: {}, dark: {}, tint: 'chatgpt', zoom: 100,
  ui_font: '', head_font: '', chat_font: '', code_font: '', chat_size: 14.5, chat_leading: 1.65,
  roundness: 100, shadows: true, sidebar_width: 284, chat_width: 760, motion: 'full',
  bubbles: true, marks: true, voice_controls: true,
  glow_width: 100, glow_strength: 100, cursor_size: 26, cursor_color: '', hud_scale: 100,
}

export const APPEARANCE_DEFAULTS: Appearance = {
  theme: 'system', accent: '', density: 'comfortable', glow_color: '', hud_position: 'bottom', screen_glow: true, agent_cursor: true, hud_enabled: true, look: LOOK_DEFAULTS,
}
export const APPEARANCE_KEYS = Object.keys(APPEARANCE_DEFAULTS) as Array<keyof Appearance>

/** Everything the Customize menu can change; a saved theme is exactly this. */
export type Appearance = Pick<Settings, 'theme' | 'accent' | 'density' | 'glow_color' | 'hud_position' | 'screen_glow' | 'agent_cursor' | 'hud_enabled' | 'look'>
export const appearanceOf = (s: Settings): Appearance => ({
  theme: s.theme, accent: s.accent, density: s.density, glow_color: s.glow_color, hud_position: s.hud_position,
  screen_glow: s.screen_glow, agent_cursor: s.agent_cursor, hud_enabled: s.hud_enabled, look: s.look,
})

const HEX = /^#[0-9a-f]{6}$/i
export const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v)

type RGB = [number, number, number]
const toRgb = (hex: string): RGB => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
const toHex = (c: RGB): string => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase()
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const lum = (c: RGB): number => {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
}
const contrast = (a: RGB, b: RGB): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
export const contrastOf = (a: string, b: string): number => (isHex(a) && isHex(b) ? contrast(toRgb(a), toRgb(b)) : 21)

const INK: RGB = [31, 30, 29]
const WHITE: RGB = [255, 255, 255]
/** White text unless it would be hard to read on this colour (light accents such as amber get dark text). */
const textOn = (c: RGB): string => (contrast(c, WHITE) >= 3.2 || contrast(c, INK) <= contrast(c, WHITE) ? '#FFFFFF' : '#1F1E1D')
/** Hover shade: away from the text on it stays readable; near-black lifts, everything else in light mode deepens. */
const hoverOf = (c: RGB, dark: boolean): string => toHex(mix(c, dark || lum(c) < 0.03 ? WHITE : [0, 0, 0], 0.14))

/** Accent triple for one accent picked for both modes. Dark mode lifts it a little so it stands out. */
export function accentVars(hex: string, dark: boolean): { accent: string; hover: string; fg: string } {
  const accent = dark ? mix(toRgb(hex), WHITE, 0.14) : toRgb(hex)
  return { accent: toHex(accent), hover: hoverOf(accent, dark), fg: textOn(accent) }
}

export const paletteOf = (look: Look) => PALETTES.find((p) => p.id === look.palette) ?? PALETTES[0]

/** The colours in use for one mode: theme, then your own accent, then anything you changed by hand. */
export function resolveColors(look: Look, accent: string, dark: boolean): Colors {
  const base = paletteOf(look)[dark ? 'dark' : 'light']
  const own = look[dark ? 'dark' : 'light']
  const c: Colors = { ...base, ...(isHex(accent) ? { accent: accentVars(accent, dark).accent } : {}), ...own }
  if (!own.bubble && own.hover) c.bubble = own.hover
  return c
}

/** CSS variables for the "AI is in control" glow; empty colour = the running AI's own colour. */
export function glowVars(hex: string, provider: Provider = 'claude', look: Look = LOOK_DEFAULTS): Record<string, string> {
  const base = isHex(hex) ? hex : provider === 'chatgpt' ? CHATGPT_GLOW : '#FF7A33'
  const c = toRgb(base)
  const edge = mix(c, WHITE, 0.18)
  const power = look.glow_strength / 100
  const rgba = (v: RGB, a: number) => `rgba(${v.map(Math.round).join(', ')}, ${Math.min(1, a * power).toFixed(3)})`
  return { '--glow-edge': rgba(edge, 0.95), '--glow-in1': rgba(c, 0.85), '--glow-in2': rgba(c, 0.4), '--glow-w': String(look.glow_width / 100) }
}

const family = (name: string, fallback: string) => (name ? (/^system-ui$/.test(name) ? `system-ui, ${fallback}` : `"${name}", ${fallback}`) : fallback)
const SANS = '"Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif'
const SERIF = '"Newsreader Variable", "Iowan Old Style", Georgia, serif'
const MONO = 'ui-monospace, "Cascadia Code", Consolas, monospace'

/** `main` = the app window; only it is zoomed (the HUD pill and the full-screen overlay size themselves). */
export function applyAppearance(s: Pick<Settings, 'accent' | 'density' | 'look'>, dark: boolean, main: boolean, provider: Provider = 'claude'): void {
  const root = document.documentElement
  const { look } = s
  // "The app takes the AI's colour" is a choice; by default ChatGPT turns the app blue, as it always has
  const tint = provider === 'chatgpt' && look.tint !== 'off' ? CHATGPT_BLUE : provider === 'claude' && look.tint === 'both' ? '#C96442' : ''
  const c = resolveColors(look, s.accent, dark)
  if (tint) c.accent = accentVars(tint, dark).accent
  const vars: Record<string, string> = Object.fromEntries(COLOR_KEYS.map((k) => [`--c-${k}`, c[k]]))
  const accent = toRgb(c.accent)
  Object.assign(vars, {
    '--c-accent-hover': hoverOf(accent, dark), '--c-accent-fg': textOn(accent),
    '--c-claude-fg': textOn(toRgb(c.claude)), '--c-gpt-fg': textOn(toRgb(c.gpt)),
    '--f-ui': family(look.ui_font, SANS), '--f-head': family(look.head_font, SERIF), '--f-code': family(look.code_font, MONO),
    '--f-chat': look.chat_font ? family(look.chat_font, SANS) : 'var(--f-ui)',
    '--chat-size': `${look.chat_size}px`, '--chat-leading': String(look.chat_leading),
    '--round': String(look.roundness / 100), '--sidebar-w': `${look.sidebar_width}px`, '--chat-w': `${look.chat_width}px`,
  })
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
  root.classList.toggle('dark', dark)
  Object.assign(root.dataset, { provider, density: s.density, motion: look.motion, shadows: look.shadows ? 'on' : 'off' })
  if (main && look.zoom !== 100) root.style.setProperty('zoom', String(look.zoom / 100))
  else root.style.removeProperty('zoom')
  if (main) try { localStorage.setItem('look-cache', JSON.stringify({ vars, dark, theme: root.style.getPropertyValue('zoom') })) } catch { /* only avoids a flash at start */ }
}

/** Paint the last look before the settings arrive, so the splash screen does not flash in another colour. */
export function restoreCachedLook(): void {
  try {
    const c = JSON.parse(localStorage.getItem('look-cache') ?? 'null') as { vars: Record<string, string>; dark: boolean } | null
    if (!c) return
    for (const [k, v] of Object.entries(c.vars)) if (/^--[a-z0-9-]+$/.test(k)) document.documentElement.style.setProperty(k, v)
    document.documentElement.classList.toggle('dark', c.dark)
  } catch { /* first start */ }
}

/** The window chrome (title-bar buttons) must match the surface colour; read what the CSS actually resolved to. */
export function chromeColors(): { bg: string; fg: string } | null {
  const cs = getComputedStyle(document.documentElement)
  const bg = cs.getPropertyValue('--c-bg').trim()
  const fg = cs.getPropertyValue('--c-ink').trim()
  return isHex(bg) && isHex(fg) ? { bg: bg.toUpperCase(), fg: fg.toUpperCase() } : null
}

/** Read a theme file safely: only known keys with sane types pass; the backend checks the ranges again. */
export function parseTheme(text: string): { name: string; appearance: Partial<Appearance> } {
  const raw = JSON.parse(text) as { kind?: string; name?: unknown; appearance?: Record<string, unknown> }
  if (raw.kind !== 'dza-vector-theme' || !raw.appearance || typeof raw.appearance !== 'object') throw new Error('This is not a DZA Vector theme file.')
  const out: Record<string, unknown> = {}
  for (const k of APPEARANCE_KEYS) if (k !== 'look' && typeof raw.appearance[k] === typeof APPEARANCE_DEFAULTS[k]) out[k] = raw.appearance[k]
  const look: Record<string, unknown> = { ...LOOK_DEFAULTS }
  const given = (raw.appearance.look ?? {}) as Record<string, unknown>
  for (const [k, v] of Object.entries(LOOK_DEFAULTS)) if (given && typeof given[k] === typeof v) look[k] = given[k]
  for (const mode of ['light', 'dark']) look[mode] = Object.fromEntries(Object.entries((look[mode] ?? {}) as Record<string, unknown>).filter(([k, v]) => (COLOR_KEYS as readonly string[]).includes(k) && isHex(v)))
  return { name: String(raw.name ?? 'Imported theme').slice(0, 40) || 'Imported theme', appearance: { ...out, look } as unknown as Partial<Appearance> }
}
