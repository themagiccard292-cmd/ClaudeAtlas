<p align="center"><img src="build/icon.png" alt="DZA Vector logo" width="110"/></p>

# DZA Vector

<p align="center">
  <b>All your AI in one app: chat with any model, run models on your own computer, and let AI use your Windows or Linux PC.           BEGINNER'S GUIDE https://abiding-hide-a53.notion.site/DZA-Vector-5-1-2-Beginner-s-Guide-43f458e0f461816f9ff3d1226295ee1e </b><br/>
  <i>By DZA devs</i>
</p>

## ⬇️ Download

<p align="center">
  <a href="https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/themagiccard292-cmd/DZA-Vector?label=latest%20version&style=for-the-badge&color=191A1B&cacheSeconds=300"/></a>
</p>
 
### 🪟 [**Download the Installer — DZA-OS-Agent-Setup.exe**](https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest/download/DZA-OS-Agent-Setup.exe)
Recommended. Installs normally, adds a shortcut, and **updates itself automatically** — you never download again.

### 💼 [**Download Portable — DZA-OS-Agent-Portable.exe**](https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest/download/DZA-OS-Agent-Portable.exe)
No install: double-click and run (USB stick, locked-down PC). Does **not** auto-update.  

### 🐧 [**Download for Linux — DZA-OS-Agent-Linux.AppImage**](https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest/download/DZA-OS-Agent-Linux.AppImage)
Runs on most 64-bit distributions and **updates itself**: `chmod +x DZA-OS-Agent-Linux.AppImage && ./DZA-OS-Agent-Linux.AppImage`.
Debian / Ubuntu: [**DZA-OS-Agent-Linux.deb**](https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest/download/DZA-OS-Agent-Linux.deb) (`sudo apt install ./DZA-OS-Agent-Linux.deb`, no self-update).

➡️ **[All versions and what changed → Releases page](https://github.com/themagiccard292-cmd/DZA-Vector/releases)**

**Already have DZA OS Agent?** It is the same app: the installed version updates itself to DZA Vector and keeps your chats, agents and settings.
**First launch:** the app helps you install Claude Code and/or Codex (ChatGPT) if needed, then you sign in with your own account in your browser. Connect one AI or both, or choose *Continue without signing in* and use API keys or local models instead.
**Windows warning?** The app is not code-signed yet. On the blue SmartScreen screen choose **More info → Run anyway**.
If *Smart App Control* blocks it (Windows 11, no "Run anyway" button) you must turn Smart App Control off, or use a PC without it.
Requires Windows 10/11 (64-bit) **or** 64-bit Linux with an X11 desktop session (Wayland: use an X11 session for screen control), and at least one of: a Claude Pro (or higher) or ChatGPT (Plus or higher) subscription, an API key, or a local model.
[Privacy Policy](docs/PRIVACY.md) · [Terms & Conditions](docs/TERMS.md)

---

| Section | What it does |
|---|---|
| **AI Chat** | Chat with OpenAI, Claude, Gemini, Grok, OpenRouter, Muse, Ollama, any OpenAI-compatible server, or a local model. It cannot touch your computer. |
| **Agents** | Background helpers with their own instructions, model, browser, memory, schedule and activity log. |
| **OS Agent** | An AI that uses your screen, mouse, keyboard and apps, with approvals, Privacy Guard and an instant stop. |
| **Local Models** | Find, check, download, run and measure models on this computer (GGUF through llama.cpp, or Ollama). |
| **API Providers** | Your own API keys, models, defaults and spending. Keys are encrypted with the system's password store. |

Dev speaking: IGNORE THIS AND DOWNLOAD THE EXE FILE
```
┌──────────────────────── Electron (React UI, Mini-HUD) ────────────────────────┐
│  chat · action accordions · voice visualizer · approvals · settings · sign-in │
└───────────────▲──────────────── WebSocket (127.0.0.1, per-launch token) ──────┘
                │
┌───────────────┴────────────── backend.exe  (Python, PyInstaller) ─────────────┐
│  FastAPI ── run orchestrator ──spawns──►  claude -p  (your Claude Code login)  │
│     │                                          │  stream-json (text, steps)    │
│     └── /mcp  (local MCP server) ◄─────────────┘  tool calls: click, type, …   │
│            │                                                                    │
│   OS tools: mss capture · pyautogui/pynput · pywinauto UIA · PowerShell         │
│   Safety : kill switch · approvals · risk rules · action budget                │
│   Voice  : faster-whisper (local STT) · edge-tts · push-to-talk · wake word    │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## v5.1.0 — Work while I speak

Turn on **Settings → Voice → Work while I speak** and the AI starts as soon as the first words are clear, then follows along while you keep talking. It works with Claude, ChatGPT and any other model that can use tools, with the microphone button, **Alt+Space** and hands-free.

- Say **“stop”** to end the task, or **“no, …”** / **“actually, …”** to change it.
- Deleting, sending, buying, pressing Enter, and clicks on something the app can't identify **wait until you finish the sentence**. Approvals work as before. Esc Esc is still the surest way to stop.
- Speech is turned into text on your own computer, about once a second while you talk, so it needs more processing power than normal voice input. It's off by default.

## v5.0.0 — DZA Vector

- **New sections:** AI Chat, Local Models and API Providers, next to Agents and the original OS Agent.
- **Any model can do the work.** Agents and OS Agent run on Claude or ChatGPT as before, or on any model that can use tools. The tools, approvals, Privacy Guard, limits and stop shortcuts are the same code for all of them.
- **Local models without commands.** The app downloads the official llama.cpp build for your computer, checks it, picks the graphics card (Vulkan: NVIDIA, AMD, Intel) or the processor, and works out how much fits. Files that contain program code are never run. Safetensors folders are recognised and explained, but must be downloaded as GGUF (or run in Ollama).
- **API keys** are encrypted by Windows (DPAPI) or your Linux keyring, sent only to the address they were entered for, and removed from error messages. Without a keyring the app says so and can keep a key until you close it.
- **Customize:** palettes, accent, light and dark, fonts and sizes, shapes, sidebar, layout, motion, glow, cursor, HUD and saved themes.
- **Safe updates:** before a new version writes anything it copies settings, chats and agents to `backups` in the data folder (the last two are kept).

## v4.0.0 — optional account, agents across your computers

Click the **cloud icon** in the sidebar to **sign in with Google** — entirely optional; nothing in the app needs it and nothing is sent anywhere unless you sign in.

- **Your computers, linked.** Sign in on each computer, then **approve each one on the other** by checking that both show the same short security code. Approval is per computer and pins the other computer's key.
- **Agents that run on one computer and work on all.** Create an *account agent*, choose which of your computers **hosts** it, and tick the linked computers it may use. Start, stop, message it and read its log from any of your computers; it keeps running on its host.
- **Remote control (off by default).** On each computer you can separately allow *commands* and/or *screen, mouse and keyboard* from your other computers. Risky commands still ask the person at the target; a banner shows when it's being used; **Esc twice**, Ctrl+Shift+Esc or the banner's **Stop** cut it off and switch it off.
- **Private by design.** Commands, output, screenshots and input travel **end-to-end encrypted** between your computers; the server only sees who talked to whom and when. A changed agent definition is only adopted by its host if it was signed by that computer or a computer you approved on it. Agent names and job text are stored **unencrypted** on the account server — keep secrets out of them.
- **Honest limits.** Hosting is on a free Supabase project (it can pause when idle). Approvals for an account agent that asks for approval appear on its **host**. Google sign-in needs the project owner's one-time setup (see `docs/ACCOUNT-SETUP.md`). Real cross-computer behaviour and Windows desktops have only been exercised against a simulated account server.
- Plus bug fixes and reliability improvements.

## v3.1.0 — Linux

DZA OS Agent now ships for **Linux** (64-bit) as an **AppImage** (self-updating) and a **.deb**, alongside the Windows installer — same app, same Agents, same Claude / ChatGPT sign-in.

- **Same features:** chats with Claude or ChatGPT, workflows, schedules, voice, Agents with private browsers, saved computers over SSH, Privacy Guard, approvals and the kill switch (Esc twice / Ctrl+Shift+Esc).
- **Linux specifics:** screen, mouse and keyboard control works in an **X11** session (Wayland sessions can't be captured — pick "Ubuntu on Xorg" / "X11" at the login screen). The `powershell` tool runs your commands in **bash**. Windows' UI-Automation tree (`ui_snapshot`) doesn't exist on Linux, so the AI works from screenshots there, and password-field masking by control isn't available (window/URL-based Privacy Guard rules still apply).
- **Start at login** uses a standard autostart entry. Claude Code is installed for you with Anthropic's official script; Codex (ChatGPT) needs Node.js/npm and is installed into `~/.local/bin`.

## v3.0.0 — Agents

A new **Agents** menu (the switch at the top of the sidebar). Create several always-on helpers — a price watcher, a daily briefing, a server checker — each with its **own private browser window**, memory, schedule and activity log, running on Claude or ChatGPT (your own plan, no API key).

- **Computers.** Agents can use **This PC** (PowerShell) and any computer you add under *Computers* (reached over **SSH with your key file**; the app stores no passwords). An agent can only use the computers you tick for it. Agents cannot see or control this PC's screen — that stays with the normal chat.
- **When they work.** On a schedule, when you message them, or when you press **Run**. They use your AI plan only while working, and they run while DZA OS Agent is open (turn on *Start with Windows* to keep them going).
- **Safety.** Risky commands always need your OK (even if you turned approvals off for chats); agents can't sign in or type passwords; Privacy Guard filters browser pages and command output; each agent has a time limit, a step budget and is paused automatically after repeated failures. *Pause all* and the kill switch stop every agent immediately.
- **Local by default.** Without an account your agents and saved computers live in this PC's data folder (v4.0 adds an optional account — see above).

## v2.2.0 — context percentage

A **Context %** meter in the prompt bar shows how full the AI's context window is for the open chat (amber at 70%, red at 90%). Claude's numbers are real; ChatGPT's are an estimate (marked `~`) because Codex only reports per-task totals. Each chat keeps one meter per AI.

## v2.1.1 — bug fixes

Fixes a false "Unexpected error: NoSuchProcess" message that could appear right after a run ended.

## v2.1.0 — the full ChatGPT lineup

The ChatGPT model menu in the prompt bar lists the whole Codex lineup (GPT-6.2 Astra / Sol, GPT-6.1 Sol / Terra, GPT-6 Astra / Luna, or Default). Availability depends on your ChatGPT plan; the app explains it if a model isn't available.

## v2.0.1 — bug fixes

Fixes the generic icon on the Windows taskbar and a crash on the first-run “Connect your AI” screen.

## v2.0.0 — DZA OS Agent: Claude + ChatGPT

- **New name and logo.** Claude OS Agent is now **DZA OS Agent**, with a new robot mark (one orange eye for Claude, one blue eye for ChatGPT).
- **ChatGPT, no API key.** Sign in with your ChatGPT plan; the app drives OpenAI's own **Codex** app (installed for you, no Node.js needed), exactly like it drives Claude Code for Claude.
- **Both in one app.** Each chat remembers its AI; switch AI from the prompt bar (even mid-chat), the sidebar dots show which is which, and Ctrl+Shift+P can switch too.
- **Everything ChatGPT is blue**; Claude stays terracotta.
- **Safety is identical for both:** the AI can act on your PC only through the app's guarded tools (approvals, Privacy Guard, kill switch). Codex's own command tool is switched off.
- Existing installs update in place and keep their chats and settings.

## v1.5.3 — Privacy Policy & Terms

In-app **Privacy Policy** and **Terms & Conditions** (Settings → About, sign-in screen, command palette). The same text is in the repo: [`docs/PRIVACY.md`](docs/PRIVACY.md) and [`docs/TERMS.md`](docs/TERMS.md).

## v1.5.2 — bug fixes

Bug fixes and reliability improvements (includes everything from v1.5.1: missed-run handling for scheduled tasks, a guard against sending messages into the wrong chat, the Windows self-test and privacy-safe diagnostics in Settings → About).

## v1.5.0 — make it yours

- **Appearance** (Settings → Appearance): accent colour palette or any custom colour, four styles (Warm / Cool / Neutral / High contrast), text size, chat font (sans / serif), compact density, screen-glow colour, Mini-HUD position (bottom / top), one-click reset.
- **Scheduled workflows**: click the clock next to a saved workflow, pick a time and days. Runs while the app is open; skipped (never run late) if Claude is busy or the PC was off. Approvals and the Privacy Guard still apply, and an unanswered approval is denied after 4 minutes.
- **Command palette**: `Ctrl+Shift+P` — run any action, switch theme/style/accent/text size, open a chat, run or schedule a workflow.
- **Desktop notifications**: Claude finished / needs approval / scheduled task started — shown only while the window is in the background (toggle in Settings → General).

## What's new in v1.1 — live view

Watch Claude work in real time instead of reading screenshots:

* **Live video of the screen** streamed from the backend (default 10 fps, 960 px, adjustable; unchanged frames are
  skipped and slow viewers drop stale frames instead of lagging).
* **Claude's cursor**: a labelled terracotta cursor that glides exactly where the real pointer goes, with click
  ripples (left / right / double) and badges (“Typing 12 chars…”, “Scrolling ↓”, “ctrl+s”, “Dragging”).
* **In-app live panel** (Settings → General → Live view, off by default; ideal with two monitors — only the
  primary monitor is controlled). *(The floating live-view window was removed in 1.2.2.)* Plus an optional **on-screen cursor overlay** drawn on your real desktop.
* The HUD is click-through at the exact moment Claude clicks beneath it.

Honest note: Claude itself still *perceives* through snapshots (Claude Code accepts images, not video); the live view
is video for **you**. Action thumbnails in the chat are still there but collapsed.

## v1.2 — orange glow + automatic updates

* **Orange glow** around the whole screen while Claude is in control (pulses; dims while paused; invisible to Claude;
  Settings → General → *Orange glow around the screen*).
* **Automatic updates** (installed build, via GitHub Releases): the app checks on start and every 4 h, downloads in
  the background and shows **Restart to update** (it also installs when the app is next closed). Publishing an update =
  run **Build installers (Windows + Linux)** with a higher tag (e.g. `v1.2.1`); users get it automatically.
  The **portable exe cannot self-update**, and builds before v1.2 have no updater — install v1.2 once, manually.

## v1.2.1 — HUD clicks, keyboard approvals, hands-free updates

* HUD/live-window buttons are no longer inside a window-drag region (frameless transparent windows on Windows can
  swallow clicks there); z-order is HUD > live view > overlay, and the overlay is click-through with forwarding.
* **Click-free approvals:** **Ctrl+Alt+Y** approves, **Ctrl+Alt+N** denies the oldest pending request (works even if a
  click can't reach the HUD). Voice (“approve”/“deny”) and **Esc Esc** (stop) also work.
* Updates are checked every 30 min and a downloaded update **installs automatically** after 2 idle minutes.

## v1.2.3

* **Model picker in the prompt bar** (Default / Opus / Sonnet / Haiku + thinking effort), like Claude. Applies to your next message.
* **Approvals are optional**: one-click **Approvals on/off** switch in the prompt bar (turning off asks for confirmation).
* **HUD pill is now clickable**: it was a non-focusable window, which got no mouse input on Windows. Clicking it can move
  keyboard focus, so after an approval answer the backend hands focus back to the app Claude was using.

## v1.3 — Privacy Guard

Enforced in the backend tool layer (Claude can't argue around it); on by default, a user setting Claude cannot change.

* **Hidden from Claude:** windows of banking/payment sites, password managers, e-mail and adult/graphic pages (matched by
  window title / process name, honouring stacking order), plus password fields and e-mail/card/ID text found through
  UI Automation, are painted black **before** a screenshot leaves the app. Your own live view is not masked.
* **Redacted text:** e-mail addresses, card numbers (Luhn-checked), SSNs, IBANs, API keys/tokens and `password=…` values
  are removed from PowerShell output and UI text. Password field contents are never read.
* **Refused:** commands that read saved passwords/cookies, key files, password databases, the clipboard, environment
  variables or mail stores; sensitive URLs are not opened. Add your own words in Settings → Safety.
* **Sign-ins always ask:** typing into a password field or sign-in page, or clicking *Sign in / Log in*, needs your approval
  **even with approvals switched off**.
* **Limits:** no OCR and no image classifier — text drawn inside images, games or remote-desktop windows can't be recognised,
  and graphic content is caught by window/URL keywords only. Windows-only parts (window list, UIA fields) are untested here.

## v1.4.0 — voice fixes, What's New, search & more, hardening

* **Talk to Claude works**: click the mic once and speak (auto-sends when you stop), hold it, or hold Alt+Space.
* **What's New** popup after each update (also in Settings → About) and a **big Update button** (sidebar + banner).
* **More**: chat search (Ctrl+K), rename (double-click), export to Markdown, shortcuts (Ctrl+N / B / ,), start with Windows.
* **Startup screen** now reads *DZA OS Agent — By DZA devs*.
* **Security audit fixes**: the control-socket token is no longer inherited by Claude's PowerShell (Claude could have used it to
  switch off the Privacy Guard); the PowerShell filter is case-insensitive and protects the app's own data folder; UI Automation
  tools obey the window guard; password fields filled by id need approval; spoken approvals only via push-to-talk and never for
  risky/sign-in requests; Stop can no longer be overridden by a later message; plus the front-end fixes (stale approval screen
  after reconnect, stuck HUD, display changes, log-stream crash, drafts lost on send failure, TTS ordering, mic lifecycle).
* **Every change is re-checked automatically**: `npm run verify` locally, and the **CI** workflow on every pull request
  (type-check, builds, 246 backend tests).

## Why it signs in through Claude Code and Codex (and not an embedded claude.ai / chatgpt.com session)

The brief asked for an embedded `claude.ai` login with cookie capture and a DOM/network interceptor. **That is not
built, deliberately.** Anthropic's Claude Code terms say third-party developers may not *"offer Claude.ai login into
their own applications, or … route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users"*,
and may not *"collect, store, or intermediate Claude.ai credentials or session tokens"*
([legal & compliance](https://code.claude.com/docs/en/legal-and-compliance)). Scripting the consumer web app also
risks getting your account suspended and would be brittle.

The same page carves out the supported route, which is what this app uses: **the end user signs in to the unmodified
Claude Code binary with their own subscription.** So:

* The user runs **Sign in with Claude Pro** → the app runs `claude auth login --claudeai` (Anthropic's own flow, in
  your browser). The window switches to the agent UI automatically once `claude auth status` reports a subscription login.
* Each task is one `claude -p --output-format stream-json` process. Claude Code is the agent loop; this app only
  supplies the hands and eyes as a local **MCP server** (`mcp__osagent__*` tools) and renders the result.
* The app never reads, stores or forwards a password, cookie or token, and never touches `~/.claude` credentials.
* `ANTHROPIC_API_KEY` & friends are **stripped from the child's environment** (in `-p` mode a set key would otherwise
  silently bill the API instead of your plan), and runs are refused unless `auth status` shows a subscription login.
* Intended for **personal use on your own PC with your own login**. Plan limits assume ordinary individual use.

**AI Chat → Claude / ChatGPT** follows the same rule: it opens the official website in a window of your own default browser. The app
cannot see that window, its chats or its sign-in, and stores nothing from it.

**ChatGPT works the same way.** OpenAI's own **Codex** app supports "Sign in with ChatGPT" (your subscription, no API key),
so the app never scripts chatgpt.com either:

* **Sign in with ChatGPT** → the app runs `codex login` (OpenAI's own flow, in your browser); `codex login status`
  must report a ChatGPT sign-in, otherwise runs are refused (an API-key login is rejected).
* Each task is one `codex exec --json` process with the prompt on stdin. The app is attached as a local MCP server
  (`osagent`); the bearer token travels in a child-only environment variable, never on the command line.
* **Same guard rails as Claude:** Codex's own command tool is disabled (`features.shell_tool=false`), its sandbox is
  read-only, user config/rules are ignored, and if a built-in command or file-change event ever appears the run is
  stopped. The AI can act on your PC only through the app's guarded tools.
* `OPENAI_API_KEY`, `CODEX_API_KEY` & friends are stripped from the child's environment.
* The app never reads `~/.codex/auth.json`.

## Folder structure

```
DZA-Vector/
├─ build.bat                    one-click build → release\DZA-OS-Agent-Setup.exe + …-Portable.exe
├─ package.json                 scripts + electron-builder config (NSIS + portable, extraResources)
├─ electron/                    main process (TypeScript)
│  ├─ vector/                   providers, encrypted keys, AI Chat, model library, llama.cpp, local API server
│  ├─ profileBackup.ts          the copy made before an update
│  ├─ main.ts                   windows, Mini-HUD, theme, IPC, Alt+Space swallow
│  ├─ backend.ts                free port → silent spawn of backend.exe → health wait → restart → tree-kill
│  └─ preload.ts                minimal contextBridge API
├─ src/                         renderer (React + TS + Tailwind v4)
│  ├─ App.tsx  store.ts  types.ts
│  ├─ components/               ChatView (action accordions) · PromptBar · Sidebar · SettingsModal · SignIn
│  │                            ApprovalModal · Hud · Visualizer · Markdown · ui
│  └─ lib/                      backend.ts (WebSocket client) · voice.ts (PTT, VAD, barge-in, TTS playback)
├─ backend/
│  ├─ app/
│  │  ├─ main.py                entry: DPI awareness FIRST, free port, parent-PID watchdog
│  │  ├─ dpi.py  screen.py      SetProcessDpiAwareness(2), primary monitor, scaling/coordinate mapping
│  │  ├─ input_control.py       pyautogui/pynput driver, kill-switch-aware primitives, key normalisation
│  │  ├─ uia.py                 pywinauto UI Automation snapshot / click / set text / focus
│  │  ├─ shell.py               PowerShell tool (encoded command, timeout, output cap)
│  │  ├─ osagent_tools.py       the tool set Claude sees + approvals, auto-verify screenshots
│  │  ├─ mcp_server.py          minimal MCP (streamable HTTP) endpoint, bearer-token + Origin checks
│  │  ├─ claude_cli.py          locate/probe `claude`, auth status/login, billing-safe env, stream-json parser
│  │  ├─ runner.py              run lifecycle: stop / pause / voice-interrupt (kill + --resume)
│  │  ├─ model_loop.py          runs agents / OS Agent on any model the app has
│  │  ├─ safety.py              KillSwitch, global hotkey logic, risk rules, ApprovalManager
│  │  ├─ live.py                live screen stream (binary WebSocket frames) · cursor events
│  │  ├─ voice.py  hudshield.py local STT/TTS helpers; keeps the HUD from eating Claude's clicks
│  │  └─ server.py  history.py  config.py  events.py  prompts.py  procutil.py
│  ├─ backend.spec              PyInstaller spec    ·  build_backend.bat
│  ├─ requirements*.txt
│  └─ tests/                    127 tests incl. end-to-end against a fake `claude` CLI
├─ scripts/make_icons.py        generates build/icon.ico + icon.png
└─ build/                       icons
```

## Build the .exe

On a Windows 10/11 x64 machine with **Node.js 22+** and **Python 3.10–3.13** (3.12 recommended; 3.14+ is not supported yet) on PATH:

```bat
build.bat
```

That runs, in order (you can run them yourself):

```bat
:: 1) Python sidecar  → backend\dist\backend\backend.exe
cd backend
python -m venv .venv && .venv\Scripts\activate
pip install -r requirements.txt pyinstaller
pyinstaller --noconfirm --clean --distpath dist --workpath build backend.spec
cd ..

:: 2) UI + Electron + installers → release\
npm ci
npm run dist          :: = vite build + tsc (electron) + electron-builder --win nsis portable --x64
```

`electron-builder` bundles `backend\dist\backend\` into the app via `extraResources` (→ `resources\backend\backend.exe`).
The result needs **no Python or Node on the target PC**. The backend is one-dir (not one-file) on purpose: it starts
instantly and avoids the antivirus false-positives of self-extracting one-file exes.
Unsigned builds trigger SmartScreen; sign them for distribution.

**End users need nothing pre-installed** (no Python, Node or API key). If Claude Code is missing, the first screen has
an **Install Claude Code automatically** button that runs Anthropic's official installer
(`irm https://claude.ai/install.ps1 | iex`, no Node needed), then moves straight on to sign-in.

**No build tools on your PC either:** run the **Build installers (Windows + Linux)** GitHub Action (Actions tab → Run workflow,
or push a `v*` tag). It builds the installers and publishes them on the repo's **Releases** page (built `.exe` files are not committed to git — they are too large for it).

### Development

```bat
cd backend && python -m venv .venv && .venv\Scripts\pip install -r requirements-dev.txt && cd ..
npm install
npm run dev            :: Vite + tsc watch + Electron; backend runs from backend\.venv
npm run typecheck
npm run test:vector    :: providers, chat, local models, backup (after npm run build:electron)
npm run test:backend
```

## Using it

| | |
|---|---|
| **Sign in** | First launch: *Sign in with Claude Pro* → finish in your browser → the agent UI opens by itself. |
| **Chat** | Describe a task. Steps appear in a collapsible **Agent actions** accordion: screenshot thumbnails with the click marked, coordinates, PowerShell commands + output. Sending a message mid-run redirects Claude. |
| **Mini-HUD** | While Claude acts, the window minimises into an always-on-top pill (kept out of Claude's screenshots, click-through where Claude clicks) with status, voice waveform and **STOP / TAKE OVER**. |
| **Kill switch** | **Esc Esc** (quickly) or **Ctrl+Shift+Esc**, system-wide. Halts all mouse/keyboard threads, releases held keys/buttons, kills the Claude process. Keys the agent itself injects are ignored, so it cannot trip its own switch. |
| **Voice** | Hold **Alt+Space** (or the mic button) to talk; or enable *Hands-free* (optional wake word, default “hey claude”). Speaking while Claude works **pauses it instantly**, transcribes locally, then redirects it; speaking over Claude’s voice stops the speech. Say “approve”/“deny” to answer approval prompts. STT: faster-whisper (model downloaded once, then offline). TTS: edge-tts. No keys. |
| **Workflows** | “Save as workflow” on any message; run it later from the sidebar. |

## Safety model

* **Approvals** (modal, HUD buttons, or voice) before: deleting, sending email/messages, purchases, admin/system changes.
  Enforced three ways: Claude is instructed to call `request_approval`; PowerShell commands are risk-classified
  (delete/registry/`-Verb RunAs`/shutdown/download-and-execute…); GUI clicks check the control name under the
  pointer through UI Automation (Send/Delete/Buy/Place order…). Denial returns an error to Claude and nothing runs.
  Modes: *Smart* (default) · *Ask for everything* · *Never ask* (explicit opt-in). No answer in 4 minutes = deny.
* Claude Code runs with built-in tools limited to `WebSearch`/`WebFetch`, `--permission-mode dontAsk`, and an
  allow-list of exactly the `mcp__osagent__*` tools — it has no shell or file tools of its own; everything goes through
  the approval-aware bridge.
* **Per-run action budget** (default 150), `Win+L` and `Ctrl+Alt+Del` combos blocked.
* The local server binds to `127.0.0.1`; the UI socket needs a random per-launch token **and** an allowed Origin
  (so no web page can drive your PC); `/mcp` needs its own bearer token and rejects any request with an `Origin` header.
* Screenshots show your screen to Claude — don’t run it while sensitive windows are open.
* Windows can’t be controlled across UAC/elevation boundaries: the app runs un-elevated, so elevated windows
  and the secure desktop are out of reach (by design).

## Testing — what is and isn't verified

Verified in a Linux container:
* 127 backend tests (`npm run test:backend`): key handling, kill switch, hotkey logic, risk rules, approvals,
  screen scaling and coordinate mapping, input controller (incl. “drag is killed mid-way → button released”),
  UIA snapshot logic, PowerShell runner, stream-json parser, and **end-to-end runs through the real WebSocket API and
  the real MCP endpoint** against a fake `claude` CLI (approve/deny, stop, hotkey kill, voice interruption → `--resume`,
  budget, not-signed-in, API-key stripping).
* The **real Claude Code client connects to the MCP endpoint** (`claude mcp list` → ✓ Connected).
* A PyInstaller build of the spec starts and serves; the **real Electron** app boots headlessly: preload bridge,
  `file://` + strict CSP, sidecar spawn, HUD window, and sidecar teardown on both normal quit and Electron crash.
* UI rendered and driven in Chromium (light/dark, sign-in, approval, HUD, settings).

**Not verified (needs a real Windows box + Claude login):** pyautogui/pynput/pywinauto/mss on Windows, the low-level
hotkey hook, DPI behaviour on scaled displays, the HUD click-through shield, `claude auth login`, an actual model run
(`claude -p` stream-json shapes are implemented from Anthropic's docs and parsed defensively), electron-builder output.
Use **Settings → Claude account → Run test** after installing; logs are in `%APPDATA%\DZA OS Agent\logs`.

**DZA Vector (v5.0) was tested** on Linux against simulated providers for every API format and a tiny real GGUF on the processor, in the real app window. **Not verified:** paid API accounts, NVIDIA/AMD graphics cards, Hugging Face search and downloads, a real Ollama, and the Windows versions of these.

**Linux (v3.1) was tested** on a headless X11 server (Xvfb): the packaged AppImage/.deb contents start, the engine runs, window list, screenshots, mouse and the Esc-Esc kill hotkey work, and the packaging builds. **Not verified:** real desktops and window managers (GNOME/KDE/…), Wayland (unsupported), the AppImage's sandbox fallback on distributions that disable user namespaces, microphone/voice, and a live Claude/Codex login on Linux. Logs are in `~/.config/Claude OS Agent/logs`.

## Troubleshooting

* **“Install Claude Code” screen** — run the installer command shown, then *check again* (or set the path in Settings).
* **“API billing, not a subscription”** — `claude auth status` shows an API/console login or an `apiKeyHelper`; use
  *Sign in with Claude Pro* (`claude auth login --claudeai`).
* **Clicks land in the wrong place** — shouldn’t happen (per-monitor DPI awareness is set first); check Settings → About
  for the detected screen size, and note only the **primary** monitor is controlled.
* **Usage limit reached** — your plan’s limit; lower screenshot size / effort, or wait (claude.ai/settings/usage).
* **electron-builder “Cannot create symbolic link”** — enable Windows Developer Mode or build as Administrator.
