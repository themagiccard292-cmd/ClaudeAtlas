# Putting DZA Vector in the Microsoft Store

The package is built and tested by the GitHub Actions workflow **Microsoft Store package** (`.github/workflows/store.yml`). It never uploads anything to Microsoft by itself.

## Once: the account and the name

1. Create a free individual developer account, starting at <https://storedeveloper.microsoft.com> (other pages show the old sign-up). It needs a personal Microsoft account, a government-issued ID and a selfie, so only the owner can do it.
2. In Partner Center choose **New product → MSIX or PWA app** and reserve the name **DZA Vector**. The name is held for three months.
3. Open **Product management → Product identity**. Copy the three values into the repository: **Settings → Secrets and variables → Actions → Variables**:

   | Variable | Value in Partner Center |
   |---|---|
   | `STORE_IDENTITY_NAME` | Package/Identity/Name |
   | `STORE_PUBLISHER` | Package/Identity/Publisher (starts with `CN=`) |
   | `STORE_PUBLISHER_NAME` | Package/Properties/PublisherDisplayName |

   They are not secret. Without them the workflow builds a test package that the Store refuses.

## Every version

1. Run the workflow and download `DZA-Vector-Store.appx` from the finished run.
2. In Partner Center start a submission, upload the file under **Packages**, and fill in the pages below. Also needed: price and markets, category, the age rating questions, and at least one screenshot (four or more recommended). Certification can take up to three business days.
3. The version must be higher than the last one in the Store.

## Text for the listing

**Description** (the first lines are required by Store policies 10.2.4 and 11.16; keep them first)

> Needs separate software or accounts: to control your computer, DZA Vector uses Claude Code (by Anthropic) or OpenAI Codex, which the app helps you install, with your own Claude or ChatGPT subscription. Other AI services need your own API key. Local models need a download.
>
> This app shows live content made by generative AI. It can be wrong. You can report AI content in Settings → About.
>
> DZA Vector brings AI chat, models that run on your own computer, and agents together in one app. Ask it to do something on your PC and it can see the screen, use the mouse and keyboard, and run commands. You choose what it must ask you about first, and Stop ends it at any time.
>
> Not made or endorsed by Anthropic, OpenAI or Microsoft.

**Privacy policy:** <https://github.com/themagiccard292-cmd/DZA-Vector/blob/main/docs/PRIVACY.md>

**Why it needs `runFullTrust`**

> DZA Vector is a desktop app (Electron) with a local engine. At the user's request it reads the screen, moves the mouse, types, uses UI Automation and runs PowerShell commands in the user's own account. These are desktop APIs that need full trust. Risky actions ask the user first, and the app never asks for administrator rights for itself.

**Notes for certification**

> The app shows live generative AI content. Settings → About → "Report AI content" reports it to the developer.
> Computer control depends on Claude Code or OpenAI Codex. The app offers to run their official installers only when the user presses the install button. Local models use llama.cpp, downloaded from its official GitHub release and checked against a fixed checksum, only after the user picks a model.
> To test without a subscription: choose "Continue without signing in".

Before the first submission, add a test login or an API key for the reviewers in Partner Center's notes, never in this repository.

## What is different from the normal version

- Updates come from the Store. The app's own updater is off.
- "Start with Windows" is switched in the Windows startup settings.
- Data lives in the package's own folder. The first start copies chats, settings and agents from a normal installation; the account sign-in is not copied. Uninstalling removes this data.
