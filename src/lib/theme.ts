import type { Provider, Settings } from '../types'

/** ChatGPT's blue (kept here so the theme engine has no store dependency). */
const CHATGPT_BLUE = '#2F6FEB'
const CHATGPT_GLOW = '#3B8BFF'

/** Appearance engine: turns the appearance settings into CSS variables on <html>. Runs in every window. */

export const ACCENTS: Array<{ name: string; hex: string }> = [
  { name: 'Terracotta', hex: '' }, // the built-in Claude orange
  { name: 'Ocean', hex: '#3B82C4' },
  { name: 'Forest', hex: '#3C8A58' },
  { name: 'Violet', hex: '#7C5CBF' },
  { name: 'Rose', hex: '#D6537A' },
  { name: 'Amber', hex: '#C98A1B' },
  { name: 'Teal', hex: '#1F9E94' },
  { name: 'Slate', hex: '#5B6B80' },
]

export const GLOWS: Array<{ name: string; hex: string }> = [
  { name: 'Orange', hex: '' },
  { name: 'Blue', hex: '#3B9BFF' },
  { name: 'Green', hex: '#2FD27A' },
  { name: 'Purple', hex: '#A66BFF' },
  { name: 'Pink', hex: '#FF5C9A' },
  { name: 'White', hex: '#FFFFFF' },
]

export const SURFACES: Array<{ id: Settings['surface']; name: string; hint: string; light: [string, string, string]; dark: [string, string, string] }> = [
  { id: 'warm', name: 'Warm', hint: 'Claude’s cream and charcoal', light: ['#F5F4EF', '#FFFFFF', '#DEDACD'], dark: ['#262624', '#30302E', '#43433F'] },
  { id: 'cool', name: 'Cool', hint: 'Soft blue-grey', light: ['#F2F5F8', '#FFFFFF', '#CFD8E1'], dark: ['#1E2329', '#262C34', '#3A424C'] },
  { id: 'neutral', name: 'Neutral', hint: 'Plain greys', light: ['#F6F6F6', '#FFFFFF', '#D8D8D8'], dark: ['#232323', '#2E2E2E', '#444444'] },
  { id: 'contrast', name: 'High contrast', hint: 'Black / white, strong lines', light: ['#FFFFFF', '#FFFFFF', '#8A8A8A'], dark: ['#000000', '#141414', '#8E8E8E'] },
]

export const ZOOM: Record<Settings['font_scale'], number> = { small: 0.92, medium: 1, large: 1.12, xlarge: 1.25 }

export const APPEARANCE_DEFAULTS: Pick<Settings, 'accent' | 'surface' | 'font_scale' | 'chat_font' | 'density' | 'glow_color' | 'hud_position'> = {
  accent: '', surface: 'warm', font_scale: 'medium', chat_font: 'sans', density: 'comfortable', glow_color: '', hud_position: 'bottom',
}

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

/** Accent triple for the current light/dark mode. Text on the accent is whichever of white / near-black reads better. */
export function accentVars(hex: string, dark: boolean): { accent: string; hover: string; fg: string } {
  const base = toRgb(hex)
  const accent = dark ? mix(base, [255, 255, 255], 0.14) : base
  const hover = dark ? mix(accent, [255, 255, 255], 0.14) : mix(accent, [0, 0, 0], 0.14)
  const ink: RGB = [31, 30, 29]
  // white text unless it would be hard to read on this colour (light accents such as amber get dark text)
  const fg = contrast(accent, [255, 255, 255]) >= 3.2 ? '#FFFFFF' : contrast(accent, ink) > contrast(accent, [255, 255, 255]) ? '#1F1E1D' : '#FFFFFF'
  return { accent: toHex(accent), hover: toHex(hover), fg }
}

/** CSS variables for the orange "Claude is in control" glow; empty colour = the original orange. */
export function glowVars(hex: string, provider: Provider = 'claude'): Record<string, string> {
  if (!isHex(hex)) {
    if (provider !== 'chatgpt') return {}
    hex = CHATGPT_GLOW // ChatGPT runs glow blue unless you picked a colour yourself
  }
  const c = toRgb(hex)
  const edge = mix(c, [255, 255, 255], 0.18)
  const rgba = (v: RGB, a: number) => `rgba(${Math.round(v[0])}, ${Math.round(v[1])}, ${Math.round(v[2])}, ${a})`
  return { '--glow-edge': rgba(edge, 0.95), '--glow-in1': rgba(c, 0.85), '--glow-in2': rgba(c, 0.4) }
}

type Appearance = Pick<Settings, 'accent' | 'surface' | 'font_scale' | 'chat_font' | 'density'>

/** `main` = the app window; only it is zoomed (the HUD pill and the full-screen overlay must keep their exact size). */
export function applyAppearance(s: Appearance, dark: boolean, main: boolean, provider: Provider = 'claude', vectorPalette = false): void {
  const root = document.documentElement
  root.dataset.surface = vectorPalette ? 'vector' : s.surface
  root.dataset.provider = provider
  root.dataset.density = s.density
  root.dataset.chatFont = s.chat_font
  for (const p of ['--c-accent', '--c-accent-hover', '--c-accent-fg']) root.style.removeProperty(p)
  // everything ChatGPT is blue (overrides your accent while ChatGPT is the active AI); Claude keeps your accent
  const accent = provider === 'chatgpt' && !vectorPalette ? CHATGPT_BLUE : s.accent
  if (isHex(accent)) {
    const v = accentVars(accent, dark)
    root.style.setProperty('--c-accent', v.accent)
    root.style.setProperty('--c-accent-hover', v.hover)
    root.style.setProperty('--c-accent-fg', v.fg)
  }
  const z = ZOOM[s.font_scale] ?? 1
  if (main && z !== 1) root.style.setProperty('zoom', String(z))
  else root.style.removeProperty('zoom')
}

/** The window chrome (title-bar buttons) must match the surface colour; read what the CSS actually resolved to. */
export function chromeColors(): { bg: string; fg: string } | null {
  const cs = getComputedStyle(document.documentElement)
  // the CSS minifier may shorten #000000 to #000: expand it back to #RRGGBB
  const norm = (v: string): string => {
    const t = v.trim()
    return /^#[0-9a-f]{3}$/i.test(t) ? '#' + [...t.slice(1)].map((c) => c + c).join('') : t
  }
  const bg = norm(cs.getPropertyValue('--c-bg'))
  const fg = norm(cs.getPropertyValue('--c-ink'))
  return isHex(bg) && isHex(fg) ? { bg: bg.toUpperCase(), fg: fg.toUpperCase() } : null
}
