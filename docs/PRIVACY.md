# Privacy Policy

**Claude OS Agent** — by DZA devs · Last updated: 30 November 2026

This policy explains what Claude OS Agent ("the app", "we") does with your information. The short version: **the app runs on your PC, has no accounts, no analytics and no servers of ours, and never sees your Claude password or tokens.** Everything it does send out goes to the services listed below, and only to make a feature you use work.

## 1. Who we are

Claude OS Agent is an independent Windows app made by DZA devs. It is **not made, endorsed or operated by Anthropic.** It works by driving your own, unmodified Claude Code installation that you sign in to with your own Claude account.

## 2. What stays on your PC

The app stores the following in its data folder (`%APPDATA%\ClaudeOSAgent`):

- your chats, including screenshots Claude took while working for you;
- your saved workflows and schedules;
- your settings (including appearance, voice and Privacy Guard options, and any extra "words to hide" you type);
- log files used to fix problems.

We do not receive any of this. You can delete a chat (and its screenshots) from the sidebar at any time, and you can delete the whole folder to remove everything. Uninstalling the app may leave this folder behind; delete it yourself if you want it gone.

## 3. What is sent to other services

| Service | What is sent | Why |
|---|---|---|
| **Claude, through your Claude Code** (Anthropic) | Your messages, screenshots of your screen, text read from windows, and command output that Claude asks for | This is how Claude sees and controls your PC. Anthropic's own terms and privacy policy apply to this data. |
| **Web search / page fetch** (through Claude Code, only if Claude uses them) | Search terms or addresses | So Claude can look things up for a task. |
| **Microsoft's online text-to-speech** (edge-tts) | The text of Claude's replies | Only when **Speak replies** is turned on. Turn it off and nothing is sent. |
| **Speech-recognition model host** (Hugging Face) | A normal download request | A one-time download of the speech model the first time you use voice. |
| **GitHub** | A normal web request (your IP address and the app version) | To check for and download app updates. |

**Voice recording stays on your PC.** Speech recognition runs locally (faster-whisper); your microphone audio is not uploaded.

We do not run any server that receives data from the app, and the app contains no advertising, tracking or analytics.

## 4. Your Claude account

You sign in through Anthropic's own sign-in flow in your browser. **The app never sees or stores your password, cookies or access tokens**, and it does not use an API key. Whether your account can be used this way is governed by Anthropic's terms (see our Terms & Conditions).

## 5. Privacy Guard (sensitive information)

By default the app tries to keep sensitive material away from Claude before anything leaves your PC: it hides windows and pages that look like banking and payments, password managers, e-mail and graphic/adult content, blacks out password fields, and removes things like e-mail addresses, card numbers and secrets from text. Signing in to anything **always** asks for your approval first.

**This is a best-effort safeguard, not a guarantee.** It works from window titles, web addresses, form fields and text patterns, and it cannot recognise sensitive content inside an image. Do not leave sensitive material on screen when Claude is working. You can add your own words to hide in Settings → Safety & control.

## 6. Local network use

The app's engine listens only on your own computer (127.0.0.1) and requires a secret token that is generated each time the app starts, so other programs and websites cannot control it.

## 7. Diagnostics you choose to share

Settings → About → **Copy diagnostics** builds a report only when you press it. It leaves out your e-mail address, tokens, chat text, blocked words and Windows user name, and it redacts the log excerpt. Nothing is sent anywhere unless you paste it somewhere yourself.

## 8. Your choices

- Turn **Privacy Guard**, **Speak replies**, **Desktop notifications** and **Start with Windows** on or off in Settings.
- Delete any chat, workflow or schedule.
- Stop Claude at any moment with the STOP button or by pressing Esc twice.
- Delete the data folder, and uninstall the app, to remove everything we store.

## 9. Children

The app is intended for adults. Claude has its own minimum-age requirements, which you must meet.

## 10. Changes to this policy

If this policy changes, the new version ships with an app update and its date changes above. Significant changes are mentioned in the app's "What's new".

## 11. Contact

Questions or concerns: open an issue at <https://github.com/themagiccard292-cmd/ClaudeAtlas/issues>.
