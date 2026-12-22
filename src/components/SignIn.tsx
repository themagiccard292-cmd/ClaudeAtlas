import { useStore } from '../store'
import { BRAND, AUTHORS } from '../lib/changelog'
import { Button, VectorMark, cx } from './ui'
import { ProviderCard } from './ProviderCard'

/** First-run "Connect your AI" screen: Claude, ChatGPT, or both. Sign-in always uses each company's own official flow;
 *  the app never handles those credentials. `inApp`: shown inside OS Agent when it has no AI to work with yet. */
export function SignIn({ canContinue, onContinue, onSkip, inApp = false }: { canContinue: boolean; onContinue: () => void; onSkip?: () => void; inApp?: boolean }) {
  const setUi = useStore((s) => s.setUi)
  return (
    <div className={cx(!inApp && 'drag', 'flex h-full items-center justify-center overflow-y-auto bg-bg p-8')}>
      <div className="no-drag rise w-full max-w-[820px] text-center">
        <VectorMark size={60} className="mx-auto" />
        <h1 className="mt-5 font-serif text-[34px] font-medium leading-tight tracking-tight">{inApp ? 'OS Agent' : BRAND}</h1>
        {!inApp && <div className="text-[12px] font-medium uppercase tracking-[0.28em] text-muted">By {AUTHORS}</div>}
        <p className="mx-auto mt-4 max-w-[520px] text-[14.5px] leading-relaxed text-muted">
          Connect the AI you want to control your PC — <b className="text-claude">Claude</b>, <b className="text-gpt">ChatGPT</b>, or both. Use your existing subscription; no API key needed.
        </p>
        <div className="mt-7 grid gap-4 md:grid-cols-2">
          <ProviderCard which="claude" />
          <ProviderCard which="chatgpt" />
        </div>
        {canContinue && (
          <Button variant="primary" size="lg" className="mt-6 min-w-[220px]" onClick={onContinue}>Continue</Button>
        )}
        {(onSkip || inApp) && !canContinue && (
          <div className="mt-6 text-[13.5px] text-muted">
            {inApp ? 'It can also work with a model from API Providers or Local Models. ' : 'No subscription? You can use API keys or models that run on this computer. '}
            <button className="no-drag text-accent underline underline-offset-2" onClick={() => (inApp ? setUi({ view: 'api' }) : onSkip?.())}>{inApp ? 'Add a model' : 'Continue without signing in'}</button>
          </div>
        )}
        <p className="mx-auto mt-8 max-w-[520px] text-[12px] leading-relaxed text-muted">
          {BRAND} · By {AUTHORS}. Sign-in uses Anthropic’s and OpenAI’s official flows. This app never sees your passwords, session cookies or tokens.
        </p>
        <p className="mx-auto mt-3 max-w-[480px] text-[12px] text-muted">
          By continuing you agree to the{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => setUi({ legal: 'terms' })}>Terms &amp; Conditions</button> and{' '}
          <button className="no-drag text-accent underline underline-offset-2" onClick={() => setUi({ legal: 'privacy' })}>Privacy Policy</button>.
        </p>
      </div>
    </div>
  )
}
