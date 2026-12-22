import { Check, Copy } from 'lucide-react'
import { createContext, memo, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import hljs from 'highlight.js/lib/common'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/** Colour the code? Off while an answer is still being written (it would be redone for every word). */
const Highlight = createContext(false)

export function CopyButton({ text, label, className }: { text: () => string; label: string; className: string }) {
  const [done, setDone] = useState(false)
  const copy = () => void navigator.clipboard.writeText(text()).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) })
  return <button onClick={copy} aria-label={label} title={label} className={className}>{done ? <Check size={14} /> : <Copy size={14} />}</button>
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null)
  return (
    <div className="group/code relative">
      <pre ref={ref}>{children}</pre>
      <CopyButton label="Copy code" text={() => ref.current?.innerText ?? ''} className="absolute right-2 top-2 rounded-md border border-line bg-card p-1.5 text-muted opacity-0 transition-opacity hover:text-ink focus-visible:opacity-100 group-hover/code:opacity-100" />
    </div>
  )
}

function Code({ className, children }: { className?: string; children?: ReactNode }) {
  const on = useContext(Highlight)
  const lang = /language-([\w+#-]+)/.exec(className ?? '')?.[1]
  const text = typeof children === 'string' ? children : ''
  // highlight.js escapes the code itself and only adds <span class="hljs-…">
  const html = useMemo(() => (on && lang && text.length < 60_000 && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : ''), [on, lang, text])
  return html ? <code className={className} dangerouslySetInnerHTML={{ __html: html }} /> : <code className={className}>{children}</code>
}

const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        if (href && /^https:\/\//i.test(href)) void window.api?.openExternal(href)
      }}
    >
      {children}
    </a>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children }) => <Code className={className}>{children}</Code>,
}

export const Markdown = memo(function Markdown({ text, streaming, highlight = false }: { text: string; streaming?: boolean; highlight?: boolean }) {
  return (
    <div className={`md chat-text selectable ${streaming ? 'caret' : ''}`}>
      <Highlight.Provider value={highlight && !streaming}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>{text}</ReactMarkdown>
      </Highlight.Provider>
    </div>
  )
})
