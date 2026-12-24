export interface Release {
  version: string
  title: string
  items: string[]
}

/** Newest first. The first entry is shown in the "What's new" popup after an update. */
export const RELEASES: Release[] = [
  {
    version: '5.2.0',
    title: 'Claude and ChatGPT without an API key',
    items: [
      'AI Chat now has Claude and ChatGPT buttons. They open the official chats in your browser with your normal account: no API key, Claude Code or Codex needed.',
      'With Chrome, Edge, Brave or Vivaldi you get a window with just the chat. Other browsers open a tab. DZA Vector can’t see these chats.',
      'Fixed: the AI Chat start page was cut off in small windows.',
    ],
  },
  {
    version: '5.1.2',
    title: 'New address, and ready for the Microsoft Store',
    items: [
      'Updates and links now use the project’s new address on GitHub, DZA-Vector.',
      'The app can now also be packaged for the Microsoft Store. It isn’t in the Store yet; this version updates itself as before.',
    ],
  },
  {
    version: '5.1.1',
    title: 'Bug fixes',
    items: [
      'Bug fixes and reliability improvements.',
    ],
  },
  {
    version: '5.1.0',
    title: 'Work while I speak',
    items: [
      'New voice option: the AI starts while you are still talking and follows along as you go on. Turn on “Work while I speak” in Settings → Voice.',
      'Say “stop” to end the task, or “no, …” to change it. Anything that can’t be undone waits until you finish the sentence.',
      'What the app hears is shown while you speak. Speech is still turned into text on your own computer.',
      'Fixed: a spoken message could go to a different AI than the one selected.',
    ],
  },
  {
    version: '5.0.0',
    title: 'DZA OS Agent is now DZA Vector',
    items: [
      'One app for all your AI, with a new name, logo and look. Your chats, agents, settings, sign-ins and linked computers are all still here.',
      'AI Chat: talk to OpenAI, Claude, Gemini, Grok, OpenRouter, Muse, your own server or a model on this computer. Attach files, edit and regenerate answers, search old chats, and see tokens and cost.',
      'Local Models: find a model, see whether it fits your computer, download it and chat, with no commands to type. It can also serve other programs on this computer.',
      'API Providers: add your own keys. They are locked by your computer’s password store and never written to logs.',
      'Agents and OS Agent can now work with any of these models that can use tools, besides Claude and ChatGPT. Approvals, Privacy Guard and the stop shortcuts work the same.',
      'Customize (the palette icon in the sidebar): change the colours, text, shapes, layout, motion and more, and save your own themes. Pick “Warm” to get the old colours back.',
      'Fixed “Couldn’t check for updates: No published versions on GitHub”. If GitHub’s release list fails, the app now asks the newest release directly.',
      'Before an update changes anything, the app now keeps a safety copy of your data.',
      'Bug fixes and reliability improvements.',
    ],
  },
  {
    version: '4.0.0',
    title: 'Accounts — your computers, working together',
    items: [
      'New optional DZA account (cloud icon in the sidebar): sign in with Google to link your computers. You never have to — everything still works without an account.',
      'Create an agent on any linked computer and let ONE computer run it. Every computer of your account can see it, message it, change it and read its activity.',
      'Agents can now use your other computers: run commands there and — if you switch it on on that computer — see the screen and use its mouse and keyboard. Each computer decides for itself; both are OFF until you turn them on, and Esc twice cuts it off.',
      'Messages between your computers are end-to-end encrypted, and a new computer must be approved (by matching codes) before it can talk to yours.',
      'Bug fixes and reliability improvements.',
    ],
  },
  {
    version: '3.1.0',
    title: 'Now on Linux',
    items: [
      'DZA OS Agent now runs on Linux (64-bit) as an AppImage that updates itself, or a .deb for Debian / Ubuntu — the same app as on Windows.',
      'Chats with Claude or ChatGPT, Agents with their own browsers, saved computers, schedules, voice, Privacy Guard and the kill switch all work on Linux. Screen and mouse control needs an X11 session.',
      'Windows is unchanged, plus small fixes and polish.',
    ],
  },
  {
    version: '3.0.0',
    title: 'Agents — helpers that keep working for you',
    items: [
      'New Agents menu (switch at the top of the sidebar): create several always-on helpers, each with its own job, memory, activity log and private web browser window.',
      'Each agent can use the computers you allow: This PC and any computer you save under Computers (reached over SSH with your key file — no passwords are stored).',
      'Agents wake on a schedule, when you message them, or when you press Run. They only use your Claude or ChatGPT plan while they are actually working.',
      'You stay in charge: risky commands always ask you first, agents can’t sign in or type passwords, Privacy Guard filters what they see, and Pause all / Stop works instantly.',
      'Bug fixes and reliability improvements, including a rare out-of-order message in the transcript and a cleanup error after a run.',
    ],
  },
  {
    version: '2.2.0',
    title: 'Context percentage',
    items: [
      'New “Context %” meter in the prompt bar: how full the AI’s memory for the open chat is. It turns amber at 70% and red at 90%, with a heads-up to start a new chat.',
      'Claude shows its real token usage; ChatGPT shows an estimate (marked with ~) because it only reports totals per task.',
      'Each chat keeps a separate meter for Claude and ChatGPT, and reopening a chat brings it back.',
    ],
  },
  {
    version: '2.1.1',
    title: 'Bug fixes',
    items: ['Fixed a false “Unexpected error: NoSuchProcess” message that could appear after a run finished.'],
  },
  {
    version: '2.1.0',
    title: 'The full ChatGPT lineup',
    items: [
      'The ChatGPT model menu in the prompt bar now lists the whole lineup: GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Sol, GPT-6.1 Terra, GPT-6 Astra and GPT-6 Luna (or Default).',
      'Which models you can use depends on your ChatGPT plan — if one isn’t available you get a clear message telling you to pick another.',
      'You can still type any other model name in Settings → Accounts.',
    ],
  },
  {
    version: '2.0.1',
    title: 'Bug fixes',
    items: ['Bug fixes and reliability improvements, including the app icon on the Windows taskbar.'],
  },
  {
    version: '2.0.0',
    title: 'DZA OS Agent — now with ChatGPT',
    items: [
      'New name and a new robot logo: Claude OS Agent is now DZA OS Agent.',
      'ChatGPT joins Claude in the same app. Sign in with your ChatGPT plan (no API key), then pick Claude or ChatGPT for each chat — or switch inside a chat from the prompt bar.',
      'Everything ChatGPT is blue (buttons, messages, the glow and cursor while it works); Claude keeps its terracotta.',
      'New first-run “Connect your AI” screen and Settings → Accounts for both AIs, plus a connection test for each.',
      'Your chats, settings and sign-ins are kept — nothing to set up again.',
    ],
  },
  {
    version: '1.5.3',
    title: 'Privacy Policy and Terms & Conditions',
    items: [
      'New Privacy Policy and Terms & Conditions pages: Settings → About, the sign-in screen, or Ctrl+Shift+P.',
      'Plain-language explanation of what stays on your PC and what is sent to which service.',
    ],
  },
  {
    version: '1.5.2',
    title: 'Bug fixes',
    items: ['Bug fixes and reliability improvements.'],
  },
  {
    version: '1.5.1',
    title: 'Reliability: schedules, chats and diagnostics',
    items: [
      'Missed scheduled tasks now show up in the sidebar with “Run now” and “Dismiss”, so a skipped run is never silent.',
      'Typing in a new chat while Claude is busy no longer sends your message into the running chat — you get a clear message instead.',
      'Settings → About: “Run Windows self-test” checks the title bar, notifications, HUD and glow on your PC in one click.',
      '“Copy diagnostics” gives you a bug report with no e-mail, tokens, chat text or user name in it.',
    ],
  },
  {
    version: '1.5.0',
    title: 'Make it yours — themes, schedules, command palette',
    items: [
      'New Appearance settings: accent colour palette (or pick any colour), four styles (Warm, Cool, Neutral, High contrast), text size, chat font, compact density, screen-glow colour and Mini-HUD position.',
      'Scheduled workflows: run a saved workflow at a set time on the days you choose (click the clock next to a workflow).',
      'Command palette: press Ctrl+Shift+P to find and run anything — switch theme, open a chat, run a workflow, change settings.',
      'Desktop notifications when Claude finishes, needs your approval, or a scheduled task starts (only while the window is in the background).',
    ],
  },
  {
    version: '1.4.1',
    title: 'Speech recognition fix',
    items: [
      'Fixed “Speech recognition failed: open() got an unexpected keyword argument ‘metadata_errors’” — talking to Claude works again.',
      'Download page: every version is now on the GitHub Releases page (installer or portable).',
    ],
  },
  {
    version: '1.4.0',
    title: 'Voice fixes, search, shortcuts and a bigger update button',
    items: [
      'Talk to Claude now works: click the mic once and just speak — it sends when you stop talking (or hold it / hold Alt+Space).',
      'This “What’s new” popup, and a big one-click update button when a new version is ready.',
      'Search your chats, rename them (double-click), and export any chat to Markdown.',
      'Keyboard shortcuts: Ctrl+N new chat, Ctrl+K search, Ctrl+B sidebar, Ctrl+, settings.',
      'Optional: start Claude OS Agent when you sign in to Windows.',
      'Claude runs are now isolated from your personal Claude Code hooks and plugins.',
      'Many reliability fixes found in a full code audit.',
    ],
  },
  {
    version: '1.3.1',
    title: 'Check for updates now shows what’s happening',
    items: ['The “Check for updates” button always shows a result: up to date, downloading, ready, or the reason it can’t.'],
  },
  {
    version: '1.3.0',
    title: 'Privacy Guard',
    items: [
      'Sensitive content (banking, password managers, e-mail, password fields, card numbers…) is hidden from Claude.',
      'Signing in to anything always asks for your approval first.',
      'Commands that read saved passwords are refused.',
    ],
  },
  {
    version: '1.2.0',
    title: 'Glow, auto-update and approvals',
    items: ['Orange glow around the screen while Claude is in control.', 'Automatic updates in the background.', 'Approve / deny with Ctrl+Alt+Y / Ctrl+Alt+N, and a model picker in the prompt bar.'],
  },
  {
    version: '1.1.0',
    title: 'Live view',
    items: ['Watch Claude work: a live view with Claude’s own cursor and click ripples.'],
  },
  {
    version: '1.0.0',
    title: 'First release',
    items: ['Claude OS Agent: control your PC with your Claude Pro account — no API key.'],
  },
]

export const BRAND = 'DZA Vector'
export const AUTHORS = 'DZA devs'
