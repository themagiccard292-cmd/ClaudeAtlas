import { useStore } from '../store'
import { BRAND, AUTHORS } from '../lib/changelog'
import { Button, RobotMark } from './ui'
import { ProviderCard } from './ProviderCard'

/** First-run "Connect your AI" screen: Claude, ChatGPT, or both. Sign-in always uses each company's own official flow;
 *  the app never handles credentials and never uses an API key. */
export function SignIn({ canContinue, onContinue }: { canContinue: boolean; onContinue: () => void }) {
  const setUi = useStore((s) => s.setUi)
  return (
    <div className="drag flex h-full items-center justify-center overflow-y-auto bg-bg p-8">
      <div className="no-drag rise w-full max-w-[820px] text-center">
        <RobotMark size={60} duo className="mx-auto" />
        <h1 className="mt-5 font-serif text-[34px] font-medium leading-tight tracking-tight">{BRAND}</h1>
        <div className="text-[12px] font-medium uppercase tracking-[0.28em] text-muted">By {AUTHORS}</div>
        <p className="mx-auto mt-4 max-w-[520px] text-[14.5px] leading-relaxed text-muted">
          Connect the AI you want to control your PC — <b className="text-claude">Claude</b>, <b className="text-gpt">ChatGPT</b>, or both. Use your existing subscription; no API key.
        </p>
        <div className="mt-7 grid gap-4 md:grid-cols-2">
          <ProviderCard which="claude" />
          <ProviderCard which="chatgpt" />
        </div>
        {canContinue && (
          <Button variant="primary" size="lg" className="mt-6 min-w-[220px]" onClick={onContinue}>Continue</Button>
        )}
        <p className="mx-auto mt-8 max-w-[520px] text-[12px] leading-relaxed text-muted">
          {BRAND} · By {AUTHORS}. Sign-in uses Anthropic’s and OpenAI’s official flows. This app never sees your passwords, session cookies or tokens, and never uses an API key.
        </p>
        <p className="mx-auto mt-3 max-w-[480px] text-[12px] text-muted">
          By continuing you agree to the{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => setUi({ legal: 'terms' })}>Terms &amp; Conditions</button> and{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => setUi({ legal: 'privacy' })}>Privacy Policy</button>.
        </p>
        <p className="mx-auto mt-3 max-w-[380px] text-[12px] text-muted">
          By continuing you agree to the{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => useAppStore.getState().setUi({ legal: 'terms' })}>Terms &amp; Conditions</button> and{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => useAppStore.getState().setUi({ legal: 'privacy' })}>Privacy Policy</button>.
        </p>
      </div>
    </div>
  )
}
