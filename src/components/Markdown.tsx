import { Check, Copy } from 'lucide-react'
import { Children, isValidElement, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'

for (const [name, language] of Object.entries({ javascript, typescript, python, bash, json, xml, css })) {
  hljs.registerLanguage(name, language)
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null)
  const [done, setDone] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(ref.current?.innerText ?? '').then(() => {
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    })
  }
  const [code] = Children.toArray(children)
  const props = isValidElement<{ className?: string; children?: ReactNode }>(code) ? code.props : undefined
  const language = /(?:^| )language-([\w+-]+)/.exec(props?.className ?? '')?.[1]?.toLowerCase()
  const source = props?.children
  const highlighted = language && typeof source === 'string' && source.length < 15000 && hljs.getLanguage(language) ?
    hljs.highlight(source, { language, ignoreIllegals: true }).value : undefined
  return (
    <div className="group relative">
      <pre ref={ref}>{highlighted === undefined ? children :
        <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />}</pre>
      <button onClick={copy} aria-label="Copy code" className="absolute right-2 top-2 rounded-md border border-line bg-card p-1.5 text-muted opacity-0 transition-opacity hover:text-ink group-hover:opacity-100">
        {done ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  )
}

export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className={`md chat-text selectable ${streaming ? 'caret' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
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
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
