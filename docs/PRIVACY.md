# Privacy Policy

**DZA OS Agent** — by DZA devs · Last updated: 9 December 2026

This policy explains what DZA OS Agent ("the app", "we") does with your information. The short version: **the app runs on your PC, has no accounts, no analytics and no servers of ours, and never sees your Claude or ChatGPT password or tokens.** Everything it does send out goes to the services listed below, and only to make a feature you use work.

## 1. Who we are

DZA OS Agent is an independent Windows and Linux app made by DZA devs. It is **not made, endorsed or operated by Anthropic or OpenAI.** It works by driving your own, unmodified Claude Code and/or OpenAI Codex installation that you sign in to with your own Claude and/or ChatGPT account.

## 2. What stays on your PC

The app stores the following in its data folder (`%APPDATA%\Claude OS Agent` on Windows, `~/.config/Claude OS Agent` on Linux):

- your chats, including screenshots the AI took while working for you, and which AI (Claude or ChatGPT) each chat used;
- your saved workflows and schedules;
- your **agents** (their instructions, memory notes and activity logs), the list of **computers** you saved for them (name, address, user name, port and the path of your SSH key file — never a password or the key itself), and each agent's private browser data (cookies and logins for sites you signed in to in that agent's window);
- your settings (including appearance, voice and Privacy Guard options, and any extra "words to hide" you type);
- log files used to fix problems.

We do not receive any of this. You can delete a chat (and its screenshots) from the sidebar at any time, and you can delete the whole folder to remove everything. Uninstalling the app may leave this folder behind; delete it yourself if you want it gone.

## 3. What is sent to other services

| Service | What is sent | Why |
|---|---|---|
| **Claude, through your Claude Code** (Anthropic) | Your messages, screenshots of your screen, text read from windows, and command output that Claude asks for | Only for chats that use Claude. This is how Claude sees and controls your PC. Anthropic's own terms and privacy policy apply to this data. |
| **ChatGPT, through your Codex** (OpenAI) | The same kind of data: your messages, screenshots of your screen, text read from windows, and command output that ChatGPT asks for | Only for chats that use ChatGPT. This is how ChatGPT sees and controls your PC. OpenAI's own terms and privacy policy apply to this data. |
| **Web search / page fetch** (through Claude Code or Codex, only if the AI uses them) | Search terms or addresses | So the AI can look things up for a task. |
| **Microsoft's online text-to-speech** (edge-tts) | The text of the AI's replies (Claude's or ChatGPT's) | Only when **Speak replies** is turned on. Turn it off and nothing is sent. |
| **Speech-recognition model host** (Hugging Face) | A normal download request | A one-time download of the speech model the first time you use voice. |
| **GitHub** | A normal web request (your IP address and the app version) | To check for and download app updates. |

**Agents.** When an agent works, the same kinds of data go to the AI that runs it (Claude or ChatGPT): its instructions and memory, text read from its private browser pages, and output of commands it ran on This PC or on a saved computer. Commands for a saved computer are sent over SSH directly from your PC to that computer; we are not involved. Each agent's web browser contacts the websites it visits like any browser would.

**Voice recording stays on your PC.** Speech recognition runs locally (faster-whisper); your microphone audio is not uploaded.

We do not run any server that receives data from the app, and the app contains no advertising, tracking or analytics.

## 4. Your Claude and ChatGPT accounts

You sign in through Anthropic's or OpenAI's own sign-in flow in your browser. **The app never sees or stores your passwords, cookies or access tokens**, and it does not use an API key. Whether your accounts can be used this way is governed by Anthropic's and OpenAI's terms (see our Terms & Conditions). When you switch a chat from one AI to the other, the earlier messages of that chat are sent to the AI you switched to, so it can continue the conversation.

## 5. Privacy Guard (sensitive information)

By default the app tries to keep sensitive material away from the AI (Claude or ChatGPT) before anything leaves your PC: it hides windows and pages that look like banking and payments, password managers, e-mail and graphic/adult content, blacks out password fields, and removes things like e-mail addresses, card numbers and secrets from text. Signing in to anything **always** asks for your approval first. Agents are never allowed to sign in or type into password fields; you sign in yourself once in the agent's own browser window.

**This is a best-effort safeguard, not a guarantee.** It works from window titles, web addresses, form fields and text patterns, and it cannot recognise sensitive content inside an image. Do not leave sensitive material on screen when Claude is working. You can add your own words to hide in Settings → Safety & control.

## 6. Local network use

The app's engine listens only on your own computer (127.0.0.1) and requires a secret token that is generated each time the app starts, so other programs and websites cannot control it.

## 7. Diagnostics you choose to share

Settings → About → **Copy diagnostics** builds a report only when you press it. It leaves out your e-mail address, tokens, chat text, blocked words and Windows user name, and it redacts the log excerpt. Nothing is sent anywhere unless you paste it somewhere yourself.

## 8. Your choices

- Choose, per chat, whether Claude or ChatGPT answers (and never connect the one you do not want to use).
- Turn **Privacy Guard**, **Speak replies**, **Desktop notifications** and **Start with Windows / Start at login** on or off in Settings.
- Delete any chat, workflow or schedule.
- Stop the AI at any moment with the STOP button or by pressing Esc twice.
- Delete the data folder, and uninstall the app, to remove everything we store.

## 9. Children

The app is intended for adults. Claude and ChatGPT have their own minimum-age requirements, which you must meet.

## 10. Changes to this policy

If this policy changes, the new version ships with an app update and its date changes above. Significant changes are mentioned in the app's "What's new".

## 11. Contact

Questions or concerns: open an issue at <https://github.com/themagiccard292-cmd/ClaudeAtlas/issues>.
