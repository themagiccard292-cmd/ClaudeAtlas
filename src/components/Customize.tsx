import { AlertTriangle, ChevronRight, Download, PanelRightOpen, RotateCcw, Trash2, Undo2, Upload, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { applyTheme, canUndo, deleteTheme, resetAppearance, saveTheme, setAppearance, setLook, undoAppearance } from '../lib/appearance'
import { saveText } from '../lib/files'
import { ACCENTS, CODE_FONTS, COLOR_KEYS, COLOR_LABELS, FONTS, GLOWS, LOOK_DEFAULTS, PALETTES, appearanceOf, contrastOf, isHex, parseTheme, resolveColors, type ColorKey } from '../lib/theme'
import { OS_NAME } from '../lib/platform'
import { useStore } from '../store'
import type { Look } from '../types'
import { Button, IconButton, Segmented, Toggle, cx } from './ui'

const useDark = (): boolean => {
  const theme = useStore((s) => s.settings.theme)
  const [system, setSystem] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => setSystem(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return theme === 'dark' || (theme === 'system' && system)
}

function Section({ title, hint, children, open: initial = false }: { title: string; hint: string; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <section className="border-b border-line/70">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="no-drag flex w-full items-center gap-2.5 py-3 text-left">
        <ChevronRight size={16} className={cx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
        <span className="min-w-0 flex-1"><span className="block text-[14px] font-medium">{title}</span>{!open && <span className="block truncate text-[12px] text-muted">{hint}</span>}</span>
      </button>
      {open && <div className="space-y-4 pb-4 pl-[26px]">{children}</div>}
    </section>
  )
}

function Field({ title, hint, children, stack = false }: { title: string; hint?: string; children: ReactNode; stack?: boolean }) {
  return (
    <div className={stack ? 'space-y-1.5' : 'flex items-center justify-between gap-3'}>
      <div className="min-w-0"><div className="text-[13px]">{title}</div>{hint && <div className="text-[12px] leading-snug text-muted">{hint}</div>}</div>
      <div className={stack ? '' : 'shrink-0'}>{children}</div>
    </div>
  )
}

function Slider({ title, k, min, max, step = 1, unit = '%' }: { title: string; k: keyof Look; min: number; max: number; step?: number; unit?: string }) {
  const value = useStore((s) => s.settings.look[k]) as number
  const id = useId()
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-[13px]">
        <label htmlFor={id}>{title}</label>
        <span className="flex items-center gap-1 tabular-nums text-muted">
          {value}{unit}
          {value !== LOOK_DEFAULTS[k] && <button aria-label={`Reset ${title}`} title="Reset" onClick={() => setLook({ [k]: LOOK_DEFAULTS[k] })} className="rounded p-0.5 hover:bg-hover hover:text-ink"><RotateCcw size={12} /></button>}
        </span>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => setLook({ [k]: Number(e.target.value) })} className="mt-1 w-full cursor-pointer" style={{ accentColor: 'var(--c-accent)' }} />
    </div>
  )
}

function Switch({ title, hint, on, set }: { title: string; hint?: string; on: boolean; set: (v: boolean) => void }) {
  return <Field title={title} hint={hint}><Toggle label={title} checked={on} onChange={set} /></Field>
}

function FontField({ title, k, fonts, fallback }: { title: string; k: 'ui_font' | 'head_font' | 'chat_font' | 'code_font'; fonts: Array<[string, string]>; fallback: string }) {
  const value = useStore((s) => s.settings.look[k])
  const known = fonts.some(([v]) => v === value) || !value
  const [typing, setTyping] = useState(!known)
  const [text, setText] = useState(known ? '' : value)
  useEffect(() => { if (known) setTyping(false); else { setTyping(true); setText(value) } }, [known, value])
  const bad = text.trim() !== '' && !/^[A-Za-z0-9 _.-]{1,60}$/.test(text.trim())
  return (
    <div>
      <Field title={title}>
        <select aria-label={title} value={typing ? '#' : value} onChange={(e) => { if (e.target.value === '#') setTyping(true); else { setTyping(false); setText(''); setLook({ [k]: e.target.value }) } }} className="no-drag h-8 w-[160px] rounded-xl border border-line bg-card px-2 text-[13px] outline-none focus:border-accent">
          {fonts[0][0] !== '' && <option value="">{fallback}</option>}
          {fonts.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          <option value="#">Another font…</option>
        </select>
      </Field>
      {typing && (
        <div className="mt-1.5">
          <input aria-label={`${title}: font name`} value={text} placeholder="Name of a font installed on this computer" onChange={(e) => setText(e.target.value)} onBlur={() => !bad && text.trim() && setLook({ [k]: text.trim() })} onKeyDown={(e) => { if (e.key === 'Enter' && !bad && text.trim()) setLook({ [k]: text.trim() }) }} className="selectable h-8 w-full rounded-xl border border-line bg-card px-2.5 text-[13px] outline-none focus:border-accent" />
          {bad ? <p className="mt-1 text-[12px] text-danger">Use letters, numbers and spaces only.</p> : <p className="mt-1 text-[12px] text-muted">Press Enter. If the font isn’t installed, the normal one is used.</p>}
        </div>
      )}
    </div>
  )
}

function Swatches({ label, value, presets, onChange }: { label: string; value: string; presets: Array<{ name: string; hex: string }>; onChange: (hex: string) => void }) {
  const own = value !== '' && !presets.some((p) => p.hex.toLowerCase() === value.toLowerCase())
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {presets.map((p) => {
        const on = p.hex.toLowerCase() === value.toLowerCase()
        return p.hex ? (
          <button key={p.name} role="radio" aria-checked={on} aria-label={`${label}: ${p.name}`} title={p.name} onClick={() => onChange(p.hex)} className={cx('no-drag h-7 w-7 rounded-full border-2 transition-transform hover:scale-110', on ? 'border-ink' : 'border-line')} style={{ background: p.hex }} />
        ) : (
          <button key={p.name} role="radio" aria-checked={on} onClick={() => onChange('')} className={cx('no-drag h-7 rounded-full border-2 px-2.5 text-[12px]', on ? 'border-ink' : 'border-line hover:bg-hover')}>{p.name}</button>
        )
      })}
      <label title="Pick any colour" className={cx('relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border-2', own ? 'border-ink' : 'border-line')} style={{ background: own ? value : 'conic-gradient(#f43f5e,#f59e0b,#22c55e,#06b6d4,#6366f1,#d946ef,#f43f5e)' }}>
        <input type="color" aria-label={`${label}: any colour`} value={isHex(value) ? value : '#3B82C4'} onChange={(e) => onChange(e.target.value.toUpperCase())} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
      </label>
    </div>
  )
}

function Themes() {
  const { theme, look, accent, themes } = useStore((s) => s.settings)
  const toast = useStore((s) => s.toast)
  const dark = useDark()
  const [name, setName] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const save = () => { const n = name.trim().slice(0, 40); if (n) { saveTheme(n); setName(''); toast(`Theme “${n}” saved.`) } }
  const share = () => {
    const title = name.trim() || 'My theme'
    saveText(`${title.replace(/[^\w -]+/g, '').trim() || 'theme'}.dzatheme.json`, JSON.stringify({ kind: 'dza-vector-theme', version: 1, name: title, appearance: appearanceOf(useStore.getState().settings) }, null, 2), 'application/json')
  }
  const load = async (f: File | undefined) => {
    if (!f) return
    try {
      if (f.size > 100_000) throw new Error('This is not a DZA Vector theme file.')
      const t = parseTheme(await f.text())
      setAppearance(t.appearance)
      toast(`Theme “${t.name}” is on. Save it to keep it in your list.`)
    } catch (e) { toast(e instanceof SyntaxError ? 'This is not a DZA Vector theme file.' : (e as Error).message, 'error') }
  }
  return (
    <>
      <Field title="Light or dark" stack><Segmented label="Theme" value={theme} onChange={(v) => setAppearance({ theme: v })} options={[['system', `Like ${OS_NAME}`], ['light', 'Light'], ['dark', 'Dark']]} /></Field>
      <div role="radiogroup" aria-label="Theme colours" className="grid grid-cols-2 gap-2">
        {PALETTES.map((p) => {
          const c = p[dark ? 'dark' : 'light']
          const on = look.palette === p.id
          return (
            <button key={p.id} role="radio" aria-checked={on} aria-label={`Theme: ${p.name}`} title={p.hint} onClick={() => setAppearance({ accent: '', look: { ...look, palette: p.id, light: {}, dark: {} } })} className={cx('no-drag rounded-xl border-2 p-1.5 text-left transition-colors', on ? 'border-accent' : 'border-line hover:border-muted')}>
              <div className="flex h-11 gap-1 overflow-hidden rounded-lg p-1.5" style={{ background: c.soft, border: `1px solid ${c.line}` }}>
                <span className="w-1/4 rounded" style={{ background: c.hover }} />
                <span className="flex flex-1 items-end justify-end rounded p-1" style={{ background: c.bg }}><span className="h-3 w-1/2 rounded" style={{ background: c.accent }} /></span>
              </div>
              <div className="mt-1 px-0.5 text-[12.5px] font-medium">{p.name}</div>
            </button>
          )
        })}
      </div>
      {themes.length > 0 && (
        <div className="space-y-1">
          <div className="text-[13px]">Your themes</div>
          {themes.map((t) => {
            const c = resolveColors({ ...LOOK_DEFAULTS, ...t.look }, t.accent, dark)
            return (
              <div key={t.id} className="flex items-center gap-1 rounded-xl hover:bg-hover">
                <button onClick={() => applyTheme(t)} className="no-drag flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px]" title={`Use “${t.name}”`}>
                  <span className="flex shrink-0 overflow-hidden rounded border border-line">{[c.bg, c.card, c.accent].map((x, i) => <span key={i} className="h-4 w-2.5" style={{ background: x }} />)}</span>
                  <span className="truncate">{t.name}</span>
                </button>
                <IconButton label={`Delete theme ${t.name}`} className="h-7 w-7" onClick={() => deleteTheme(t.id)}><Trash2 size={13} /></IconButton>
              </div>
            )
          })}
        </div>
      )}
      <div className="space-y-2">
        <div className="flex gap-2">
          <input aria-label="Name for this theme" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder="Name this look" className="selectable h-8 min-w-0 flex-1 rounded-xl border border-line bg-card px-2.5 text-[13px] outline-none focus:border-accent" />
          <Button size="sm" variant="primary" disabled={!name.trim()} onClick={save}>Save</Button>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={share}><Download size={13} /> Save as file</Button>
          <Button size="sm" onClick={() => file.current?.click()}><Upload size={13} /> Open file</Button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void load(e.target.files?.[0]); e.target.value = '' }} />
        </div>
      </div>
      {accent !== '' && <p className="text-[12px] text-muted">Choosing a theme above also resets your own accent and colours. Undo brings them back.</p>}
    </>
  )
}

/** Pairs that must stay readable: text key on background key, with the lowest acceptable contrast. */
const READABLE: Array<[ColorKey, ColorKey, number, string]> = [['ink', 'bg', 4.5, 'Text is hard to read on the background.'], ['ink', 'soft', 4.5, 'Text is hard to read on the sidebar.'], ['ink', 'card', 4.5, 'Text is hard to read on cards.'], ['ink', 'bubble', 4.5, 'Text is hard to read in your message bubble.'], ['muted', 'bg', 3, 'Quiet text is hard to read on the background.'], ['accent', 'bg', 2, 'The accent almost disappears on the background.']]

function ColorsPart() {
  const { look, accent } = useStore((s) => s.settings)
  const now = useDark()
  const [dark, setDark] = useState(now)
  useEffect(() => setDark(now), [now])
  const mode = dark ? 'dark' : 'light'
  const c = resolveColors(look, accent, dark)
  const own = look[mode]
  const problems = READABLE.filter(([a, b, min]) => contrastOf(c[a], c[b]) < min)
  const put = (k: ColorKey, hex: string | null) => {
    const next = { ...own }
    if (hex) next[k] = hex
    else delete next[k]
    setLook({ [mode]: next })
  }
  return (
    <>
      <Field title="Accent" hint="Buttons, links and highlights, in light and dark." stack>
        <Swatches label="Accent colour" value={accent} presets={ACCENTS} onChange={(hex) => { const { accent: _l, ...light } = look.light; const { accent: _d, ...darkOwn } = look.dark; setAppearance({ accent: hex, look: { ...look, light, dark: darkOwn } }) }} />
      </Field>
      <Field title="App takes the AI’s colour" hint="Buttons turn to the colour of the AI you’re using." stack>
        <Segmented label="App takes the AI’s colour" value={look.tint} onChange={(v) => setLook({ tint: v })} options={[['chatgpt', 'ChatGPT only'], ['both', 'Both'], ['off', 'Never']]} />
      </Field>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[13px]">Every colour</span>
          <Segmented label="Colours for" value={mode} onChange={(v) => { setDark(v === 'dark'); setAppearance({ theme: v }) }} options={[['light', 'Light'], ['dark', 'Dark']]} />
        </div>
        <div className="divide-y divide-line/60 rounded-xl border border-line bg-card">
          {COLOR_KEYS.map((k) => (
            <div key={k} className="flex items-center gap-2.5 px-2.5 py-1.5">
              <label className="relative h-6 w-6 shrink-0 cursor-pointer rounded-lg border border-line" style={{ background: c[k] }}>
                <input type="color" aria-label={`${COLOR_LABELS[k][0]} colour, ${mode}`} value={c[k]} onChange={(e) => put(k, e.target.value.toUpperCase())} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
              </label>
              <span className="min-w-0 flex-1" title={COLOR_LABELS[k][1]}><span className="block text-[13px] leading-tight">{COLOR_LABELS[k][0]}</span><span className="block truncate text-[11.5px] text-muted">{COLOR_LABELS[k][1]}</span></span>
              <HexInput key={c[k]} label={`${COLOR_LABELS[k][0]} code`} value={c[k]} onChange={(hex) => put(k, hex)} />
              <button aria-label={`Reset ${COLOR_LABELS[k][0]}`} title="Back to the theme’s colour" disabled={!own[k]} onClick={() => put(k, null)} className="rounded p-1 text-muted enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-0"><RotateCcw size={12} /></button>
            </div>
          ))}
        </div>
        {problems.map(([a, b, , text]) => <p key={a + b} role="status" className="mt-2 flex items-start gap-1.5 text-[12px] text-warn"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> {text}</p>)}
      </div>
    </>
  )
}

function HexInput({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const [text, setText] = useState(value)
  const done = () => {
    const hex = `#${text.trim().replace(/^#/, '')}`.toUpperCase()
    if (isHex(hex)) { if (hex !== value.toUpperCase()) onChange(hex) } else setText(value)
  }
  return <input aria-label={label} value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} className="selectable w-[68px] rounded-md border border-transparent bg-transparent px-1 py-0.5 text-right font-mono text-[11.5px] text-muted outline-none hover:border-line focus:border-accent focus:text-ink" />
}

export function CustomizePanel() {
  const { look, density, glow_color, hud_position, screen_glow, agent_cursor, hud_enabled } = useStore((s) => s.settings)
  return (
    <>
      <Section title="Themes" hint="Ready-made looks and your own" open><Themes /></Section>
      <Section title="Colours" hint="Accent and every colour, light and dark"><ColorsPart /></Section>
      <Section title="Text" hint="Fonts and sizes">
        <Slider title="Size of everything" k="zoom" min={80} max={150} />
        <Slider title="Chat text size" k="chat_size" min={11} max={24} step={0.5} unit=" px" />
        <Slider title="Chat line spacing" k="chat_leading" min={1.2} max={2.2} step={0.05} unit="×" />
        <FontField title="App font" k="ui_font" fonts={FONTS} fallback="Inter (default)" />
        <FontField title="Headings" k="head_font" fonts={FONTS} fallback="Newsreader (default)" />
        <FontField title="Chat font" k="chat_font" fonts={FONTS} fallback="Same as the app" />
        <FontField title="Code font" k="code_font" fonts={CODE_FONTS} fallback="Default" />
      </Section>
      <Section title="Layout and shape" hint="Corners, widths, spacing and shadows">
        <Slider title="Corner roundness" k="roundness" min={0} max={200} />
        <Slider title="Sidebar width" k="sidebar_width" min={230} max={420} unit=" px" />
        <Slider title="Chat width" k="chat_width" min={560} max={1400} step={20} unit=" px" />
        <Field title="Spacing" stack><Segmented label="Spacing" value={density} onChange={(v) => setAppearance({ density: v })} options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} /></Field>
        <Switch title="Shadows" on={look.shadows} set={(v) => setLook({ shadows: v })} />
        <Switch title="Voice switches in the sidebar" hint="They stay available in Settings → Voice." on={look.voice_controls} set={(v) => setLook({ voice_controls: v })} />
      </Section>
      <Section title="Messages" hint="How chats are drawn">
        <Switch title="Bubble around your messages" on={look.bubbles} set={(v) => setLook({ bubbles: v })} />
        <Switch title="Logo next to replies" on={look.marks} set={(v) => setLook({ marks: v })} />
      </Section>
      <Section title="Motion" hint="Animations">
        <Field title="Animations" hint="Calm removes pulsing and sliding. Off removes all but progress spinners." stack><Segmented label="Animations" value={look.motion} onChange={(v) => setLook({ motion: v })} options={[['full', 'Full'], ['calm', 'Calm'], ['off', 'Off']]} /></Field>
      </Section>
      <Section title="While the AI uses your computer" hint="Screen glow, cursor and the floating bar">
        <Switch title="Glow around the screen" on={screen_glow} set={(v) => setAppearance({ screen_glow: v })} />
        {screen_glow && <>
          <Field title="Glow colour" stack><Swatches label="Glow colour" value={glow_color} presets={GLOWS} onChange={(hex) => setAppearance({ glow_color: hex })} /></Field>
          <Slider title="Glow width" k="glow_width" min={25} max={300} />
          <Slider title="Glow strength" k="glow_strength" min={20} max={150} />
        </>}
        <Switch title="Show the AI’s cursor" on={agent_cursor} set={(v) => setAppearance({ agent_cursor: v })} />
        {agent_cursor && <>
          <Slider title="Cursor size" k="cursor_size" min={16} max={64} unit=" px" />
          <Field title="Cursor colour" stack><Swatches label="Cursor colour" value={look.cursor_color} presets={GLOWS} onChange={(hex) => setLook({ cursor_color: hex })} /></Field>
        </>}
        <Switch title="Floating bar with Stop" on={hud_enabled} set={(v) => setAppearance({ hud_enabled: v })} />
        {hud_enabled && <>
          <Slider title="Floating bar size" k="hud_scale" min={80} max={150} />
          <Field title="Floating bar position"><Segmented label="Floating bar position" value={hud_position} onChange={(v) => setAppearance({ hud_position: v })} options={[['bottom', 'Bottom'], ['top', 'Top']]} /></Field>
        </>}
      </Section>
    </>
  )
}

export function CustomizeActions() {
  useStore((s) => s.settings) // re-render so Undo switches on after a change
  return (
    <div className="flex gap-2">
      <Button size="sm" disabled={!canUndo()} onClick={undoAppearance}><Undo2 size={13} /> Undo</Button>
      <Button size="sm" onClick={resetAppearance}><RotateCcw size={13} /> Reset everything</Button>
    </div>
  )
}

/** The Customize menu: docked beside the app, so every change is visible on the real screen while you make it. */
export function CustomizeDrawer() {
  const setUi = useStore((s) => s.setUi)
  return (
    <aside aria-label="Customize" className="flex w-[340px] shrink-0 flex-col border-l border-line bg-soft">
      <div className={cx('drag flex shrink-0 items-end justify-between px-4 pb-2', window.api?.platform === 'win32' ? 'h-[76px]' : 'h-12')}>
        <h2 className="font-serif text-lg font-semibold">Customize</h2>
        <IconButton label="Close Customize" onClick={() => setUi({ customize: false })}><X size={18} /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        <CustomizePanel />
      </div>
      <div className="border-t border-line p-3"><CustomizeActions /></div>
    </aside>
  )
}

export function AppearanceTab() {
  const setUi = useStore((s) => s.setUi)
  return (
    <div className="py-2">
      <div className="flex flex-wrap items-center gap-2 border-b border-line/70 pb-3">
        <Button size="sm" variant="primary" onClick={() => setUi({ settingsOpen: false, customize: true })}><PanelRightOpen size={14} /> Customize beside the app</Button>
        <CustomizeActions />
      </div>
      <CustomizePanel />
    </div>
  )
}
