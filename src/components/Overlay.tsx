import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { useProvider } from '../lib/providers'
import { glowVars } from '../lib/theme'
import { CursorLayer } from './LiveView'

/** Full-screen, click-through, transparent window: glow around the screen (orange Claude / blue ChatGPT) + the AI's cursor on the REAL desktop. */
export function Overlay() {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight })
  const glow = useStore((s) => s.settings.screen_glow)
  const glowColor = useStore((s) => s.settings.glow_color)
  const look = useStore((s) => s.settings.look)
  const provider = useProvider()
  const cursor = useStore((s) => s.settings.agent_cursor)
  const paused = useStore((s) => s.agentState === 'paused')
  useEffect(() => {
    document.documentElement.classList.add('hud')
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return (
    <>
      {glow && <div className="screen-glow" style={{ opacity: paused ? 0.5 : 1, ...glowVars(glowColor, provider, look) }} aria-hidden />}
      {cursor && <CursorLayer w={size.w} h={size.h} cursorSize={look.cursor_size} />}
    </>
  )
}
