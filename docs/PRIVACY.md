# Privacy Policy

**DZA Vector** — by DZA devs · Last updated: 22 December 2026

This policy explains what DZA Vector ("the app", "we") does with your information. The short version: **the app runs on your PC, needs no account, has no analytics, and never sees your Claude or ChatGPT password or tokens.** If you add an API key, it is encrypted on your computer and sent only to the service it belongs to. An optional DZA account (section 4a) exists only if you choose to sign in with Google. Everything the app sends out goes to the services listed below, and only to make a feature you use work.

## 1. Who we are

DZA Vector is an independent Windows and Linux app made by DZA devs. It is **not made, endorsed or operated by Anthropic or OpenAI.** It is also not made by Google, xAI, Meta, OpenRouter, Ollama or Hugging Face. OS Agent and Agents work by driving your own, unmodified Claude Code and/or OpenAI Codex installation that you sign in to with your own Claude and/or ChatGPT account, or by using a model you added yourself.

## 2. What stays on your PC

The app stores the following in its data folder (`%APPDATA%\Claude OS Agent` on Windows, `~/.config/Claude OS Agent` on Linux; the Microsoft Store version uses `%LOCALAPPDATA%\Packages\<the app's package>\LocalCache\Roaming\Claude OS Agent`, starts with a copy of the normal version's data if there is any, and Windows removes that folder when it is uninstalled):

- your chats, including screenshots the AI took while working for you, and which AI (Claude or ChatGPT) each chat used;
- your saved workflows and schedules;
- your **agents** (their instructions, memory notes and activity logs), the list of **computers** you saved for them (name, address, user name, port and the path of your SSH key file — never a password or the key itself), and each agent's private browser data (cookies and logins for sites you signed in to in that agent's window);
- your **AI Chat** conversations, including attached files and earlier versions of edited chats;
- your **API providers**: their names, addresses, model lists, monthly token counts and estimated costs, and your **API keys, encrypted** with your computer's own password store (Windows DPAPI, or the Linux keyring). A key you choose not to have remembered is only kept until you close the app;
- your **local models**: the model files you download, their settings and speed measurements, the llama.cpp engine, and the encrypted key of the local API server;
- a safety copy of your settings, chats, agents and encrypted keys from before the last two updates (the `backups` folder). Deleting a chat does not remove it from these copies; delete the folder if you want it gone everywhere;
- your settings (including appearance, voice and Privacy Guard options, and any extra "words to hide" you type);
- log files used to fix problems.

We do not receive any of this. You can delete a chat (and its screenshots) from the sidebar at any time, and you can delete the whole folder to remove everything. Uninstalling the app may leave this folder behind; delete it yourself if you want it gone.

## 3. What is sent to other services

| Service | What is sent | Why |
|---|---|---|
| **Claude, through your Claude Code** (Anthropic) | Your messages, screenshots of your screen, text read from windows, and command output that Claude asks for | Only for chats that use Claude. This is how Claude sees and controls your PC. Anthropic's own terms and privacy policy apply to this data. |
| **ChatGPT, through your Codex** (OpenAI) | The same kind of data: your messages, screenshots of your screen, text read from windows, and command output that ChatGPT asks for | Only for chats that use ChatGPT. This is how ChatGPT sees and controls your PC. OpenAI's own terms and privacy policy apply to this data. |
| **The API providers you add** (OpenAI, Anthropic, Google, xAI, Meta, OpenRouter, or any address you enter) | In AI Chat: your messages, instructions and attached files. In Agents and OS Agent, when you choose one of their models: the same kind of data as for Claude above, including screenshots if the model can see pictures. Your key for that service is sent with each request | Only when you use one of their models. Their own terms and privacy policies, and their prices, apply. |
| **Hugging Face and GitHub**, for local models | Your search words and normal download requests | Only when you search for or download a model; the llama.cpp engine comes from its GitHub releases. A model that runs on this computer sends your messages nowhere. |
| **Web search / page fetch** (through Claude Code or Codex, only if the AI uses them) | Search terms or addresses | So the AI can look things up for a task. |
| **Microsoft's online text-to-speech** (edge-tts) | The text of the AI's replies (Claude's or ChatGPT's) | Only when **Speak replies** is turned on. Turn it off and nothing is sent. |
| **Speech-recognition model host** (Hugging Face) | A normal download request | A one-time download of the speech model the first time you use voice. |
| **GitHub** | A normal web request (your IP address and the app version) | To check for and download app updates. |

**Agents.** When an agent works, the same kinds of data go to the AI that runs it (Claude or ChatGPT): its instructions and memory, text read from its private browser pages, and output of commands it ran on This PC or on a saved computer. Commands for a saved computer are sent over SSH directly from your PC to that computer; we are not involved. Each agent's web browser contacts the websites it visits like any browser would.

**Voice recording stays on your PC.** Speech recognition runs locally (faster-whisper); your microphone audio is not uploaded.

We do not run any server of our own that receives data from the app, and the app contains no advertising, tracking or analytics. The only exception is the optional account described in section 4a, which uses a hosted database service (Supabase) and only if you sign in.

## 4. Your Claude and ChatGPT accounts

You sign in through Anthropic's or OpenAI's own sign-in flow in your browser. **The app never sees or stores your passwords, cookies or access tokens**, and these two do not use an API key. Whether your accounts can be used this way is governed by Anthropic's and OpenAI's terms (see our Terms & Conditions). When you switch a chat from one AI to the other, the earlier messages of that chat are sent to the AI you switched to, so it can continue the conversation.

The **Claude** and **ChatGPT** buttons in AI Chat only open claude.ai or chatgpt.com in your own browser. The app cannot see that window, what you write there or your sign-in; the website's own privacy policy applies.

## 4a. The optional DZA account (only if you sign in)

You never have to sign in. If you do (**Sign in with Google** in the cloud-icon account menu), the app uses **Supabase** (a hosted database and sign-in service, acting on our behalf) and **Google** (for the sign-in itself). Google sees that you signed in to "DZA Vector via Supabase"; the app never receives your Google password.

**What is stored on the account server**

- your Google account's **e-mail address and display name**, and the sign-in session that keeps you signed in;
- for each computer you link: its **name**, operating system, a **public encryption key**, whether it is set to run your agents, and the **time it last checked in**;
- each **account agent's definition in plain text**: its name, its job description (the instructions you wrote), schedule, mode, which of your computers it may use, and a short status (last run time, run count). Do not put secrets in an agent's instructions;
- **encrypted messages** between your computers. These are stored only until the receiving computer picks them up (and deleted by a clean-up job after 15 minutes at the latest). The server can see **that** a message was sent, between which two of your computers and when, and its size, but **not its content**.

**What is NOT readable by the server or by us.** Commands and their output, screenshots, mouse and keyboard actions, agent logs and memory, and notifications travel only inside messages that are encrypted on one of your computers and decrypted on another (X25519 key agreement and AES-256-GCM). Private keys never leave the computer that made them. A computer only accepts messages from computers you approved on that computer by comparing a short security code.

**Control of your computers by your agents.** Letting your other computers run commands, or see and control the screen, mouse and keyboard, is **off by default on every computer** and is switched on separately, on the computer to be controlled, by its owner. A visible banner shows when another computer is using this one, and Esc twice, Ctrl+Shift+Esc or the banner's Stop button cut it off and switch it back off. Everything such an action does is subject to the same Privacy Guard and approval rules as the rest of the app, and risky actions ask the person at the controlled computer.

**Who can see your account data.** Row-level security means one signed-in user can only read or change their own rows. Supabase, as our hosting provider, and the people who administer our Supabase project technically have access to the stored data described above (not to message contents or private keys, which are not stored there). Anyone who can sign in to your Google account can see your account's rows, but cannot make one of your computers do something unless it was approved on that computer.

**Your choices.** Sign out in the account menu (this removes the account's permissions and agents from that computer); remove a computer from the device list; delete an account agent. To have your account's data deleted completely, remove your computers and agents in the app and open an issue (see Contact) asking for deletion. The free hosting plan may pause the account service after a period of inactivity; the rest of the app is unaffected.

## 5. Privacy Guard (sensitive information)

By default the app tries to keep sensitive material away from the AI (Claude or ChatGPT) before anything leaves your PC: it hides windows and pages that look like banking and payments, password managers, e-mail and graphic/adult content, blacks out password fields, and removes things like e-mail addresses, card numbers and secrets from text. Signing in to anything **always** asks for your approval first. Agents are never allowed to sign in or type into password fields; you sign in yourself once in the agent's own browser window.

**This is a best-effort safeguard, not a guarantee.** It works from window titles, web addresses, form fields and text patterns, and it cannot recognise sensitive content inside an image. Do not leave sensitive material on screen when Claude is working. You can add your own words to hide in Settings → Safety & control.

## 6. Local network use

The app's engine listens only on your own computer (127.0.0.1) and requires a secret token that is generated each time the app starts, so other programs and websites cannot control it. While you sign in with Google, the engine briefly accepts the sign-in answer on a loopback address; it can only complete a sign-in that the app itself started.

If you switch on the **API server** under Local Models, other programs on this computer (not on your network) can use your local models with the key shown there. It is off until you switch it on.

## 7. Diagnostics you choose to share

Settings → About → **Copy diagnostics** builds a report only when you press it. It leaves out your API keys, e-mail address, tokens, chat text, blocked words and Windows user name, and it redacts the log excerpt. Nothing is sent anywhere unless you paste it somewhere yourself.

## 8. Your choices

- Choose, per chat, whether Claude or ChatGPT answers (and never connect the one you do not want to use).
- Remove an API key, provider or local model at any time; the key is erased from the app (an encrypted copy can remain in the safety copies described in section 2 until they are replaced or you delete them; also delete it at the provider if it may have been seen by someone).
- Turn **Privacy Guard**, **Speak replies**, **Desktop notifications** and **Start with Windows / Start at login** on or off in Settings.
- Delete any chat, workflow or schedule.
- Stop the AI at any moment with the STOP button or by pressing Esc twice.
- Delete the data folder, and uninstall the app, to remove everything stored on your PC (account data on the account server is removed as described in section 4a).

## 9. Children

The app is intended for adults. Claude and ChatGPT have their own minimum-age requirements, which you must meet.

## 10. Changes to this policy

If this policy changes, the new version ships with an app update and its date changes above. Significant changes are mentioned in the app's "What's new".

## 11. Contact

Questions or concerns: open an issue at <https://github.com/themagiccard292-cmd/DZA-Vector/issues>.
