# Mochi Mail

<img src="docs/Mochi-at-work.gif" alt="Mochi holding an envelope" width="140">

**Hand a task to DeepSeek Harness on your desktop by email, while you are away from it.**

Ask a personal assistant such as Muse to send a signed email to the monitored mailbox. Mochi verifies it, opens a session for the task, runs it in DeepSeek Harness and emails the result back.

The hard part is trust: anyone can send an email. Mochi Mail uses **one-time signing keys**. Your personal assistant signs each task email with a private key that is used once and never travels in the email. This computer stores only the matching public keys, which cannot sign anything.

> **Before you install:** a task runs in DeepSeek Harness with the tools and file access you give it, and nobody is watching. The signature proves *who sent* a task. It does not make the files or web pages that task reads safe. Read [Security](#security-what-this-protects-against-and-what-it-does-not) first.

---

## Quick start

You need:

- DeepSeek Harness with its Web interface. Tested on 0.3.0-rc.5 and 0.4.0-rc.1; the bundled `mochi` mode needs a release that ships `@deepseek-ai/dsh-agent-preset`.
- An Outlook mailbox for Mochi to watch. **Only Outlook is supported for now:** a free Outlook.com address, or Microsoft 365. Use one you can dedicate to this. Gmail, Yahoo and iCloud cannot be Mochi's mailbox yet.
- Your own email address (the one you will send from, or the one your personal assistant uses). It can be with any provider, including Gmail.
- A personal assistant that can run a small Node.js script (the handoff includes the script; it only needs Node.js installed).

Steps:

1. **Install this plugin**, then restart DSH:

   ```sh
   dsh plugin --profile web add github:philweigeomatics/dsh-mochi-mail
   ```

   It adds a **Mochi Mail** page under **Settings** and a `mochi_mail` tool.

   To update later, run this and restart DSH. DSH 0.4 needs Mochi Mail 1.1.0 or newer.

   ```sh
   dsh plugin --profile web update dsh-mochi-mail
   ```

2. **Open Settings → Mochi Mail.** Everything is configured there.
3. **Fill in the mailbox settings.** Set **Monitored mailbox** to the address Mochi should watch. Set **Allowed senders** to your own email address(es), one per line. Choose **Default model** (and effort) from the dropdown — pick **DSH default** to follow your current DSH model, or pick one of the listed models. Review **Mochi's signature** if you want your own wording. Press **Save settings**.
4. **Connect the mailbox.** You do not need an Azure account or an app ID. If no sign-in exists yet, the page shows **Complete the Microsoft sign-in** with a short code and a **Open Microsoft sign-in** button. Open it, enter the code, sign in to the monitored mailbox, and approve Mail.ReadWrite and Mail.Send. The page notices the approval by itself. (If you connect a different mailbox later, saving the new address removes the old sign-in.)
5. **Generate one-time keys.** In **One-time task keys**, choose how many days the list should stay valid (default 7) and how many keys (default 100). Press **Generate new keys**. Generating a new list immediately invalidates the previous list. Then press **Download keys JSON** straight away and upload that file to your personal assistant, then delete the download. The private keys are held in memory only and are gone once DSH restarts. This is the normal flow on every later trip: if your agent already knows how Mochi works, the JSON key file is all it needs.
6. **First time only: give the agent the protocol.** In **Handoff to your personal agent**, press **Copy handoff prompt** and paste it into a private chat with your assistant. It bundles the protocol, its private one-time keys and the signing helper. **Never email it or post it anywhere.** The prompt also sits in a text box you can select manually if copying is blocked. The protocol and the signing helper, without keys, are also saved at `~/Mochi Handoff/`. A returning assistant that already has the protocol only needs the downloaded key file.
7. **Send a test task.** Tell your assistant something like:

   > Send a desktop task: create a file called hello.txt with the line "Mochi is live", then tell me when it is done.

   Within about a minute Mochi should create `Desktop/Mochi Tasks/<date>/<title>/`, start a DSH session named after the task, create the file, and send back a signed "Done" email.

### What approving the sign-in means

The approval screen shows an app called **Mochi Mail**. Microsoft may mark it as unverified, because the publisher has not been through Microsoft's business verification.

- You give access to the Mochi running on your computer. The sign-in is stored in DSH on that computer.
- Mail travels directly between your computer and Microsoft. It does not pass through a server run by the author, and the author cannot open your mailbox. The text and files of a task go to the AI model you use in DSH, as in any DSH chat.
- A work or school account may need an administrator to approve the app first. If that is not possible, use a free Outlook.com mailbox.

### Optional: use your own Microsoft app

Most people can skip this. Mochi has a built-in Microsoft app, so you need no Azure account and no payment card.

Use your own app if your organization requires it, if you do not want to depend on the built-in one, or if you publish a modified version of Mochi. In a modified version, also replace `MOCHI_CLIENT_ID` in `lib/auth.js`.

You need a Microsoft directory to keep the app in. A personal Outlook.com account usually has none. Signing up for a [free Azure account](https://azure.microsoft.com/free) creates one. Microsoft may ask for a phone number and a payment card. Mochi uses no paid Azure services. Microsoft can [block and later delete a directory that is not used](https://learn.microsoft.com/en-us/entra/fundamentals/inaccessible-tenant), and the app goes with it.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) → **Entra ID** → **App registrations** → **New registration**.
2. Give it a name you will recognize. You see this name when you approve the sign-in.
3. Under **Supported account types**, choose **Any Entra ID Tenant + Personal Microsoft accounts**. If you choose **Personal accounts only** instead, enter `consumers` as the **Tenant** in Mochi. If you limit the app to one organization, enter that organization's tenant.
4. Leave **Redirect URI** blank and register.
5. Under **Authentication**, turn on **Allow public client flows** and save. It is on the **Settings** tab, or under **Advanced settings** in the older layout. The sign-in fails without it.
6. Under **API permissions**, add the Microsoft Graph **delegated** permissions `User.Read`, `Mail.ReadWrite`, `Mail.Send` and `offline_access`.
7. Copy the **Application (client) ID** from the Overview page into **Settings → Mochi Mail → Advanced: use your own Microsoft app** and save. The ID is not a secret.

To move a connected mailbox to a different app, save the new ID (or clear it to use the built-in app) and press **Connect mailbox**. The old sign-in keeps working until you approve the new one. If the new one fails, Mochi says why and stays connected.

---

## What happens to a task email

```text
 You on your phone
   │  chat with your personal assistant (Muse, for example)
   │  "Send a desktop task: …"
   ▼
 Personal assistant                        (holds private one-time keys)
   │  signs the task, sends an email from an allowlisted address
   ▼
 Mochi mailbox  ───────────────►  Mochi Mail plugin in DSH
   │                                1. sender allowlisted?
   │                                2. [DESKTOP-TASK] in subject?
   │                                3. valid signature from an unused key?
   │                                4. within the 10-minute window / list not expired?
   │                                5. attachments match the signed list?
   │                                6. burn the key
   ▼
 A new folder in today's workspace under Desktop/Mochi Tasks/
   │  Separate brief, attachments and reply outbox
   ▼
 New DSH session (chosen mode and model)
   │  agent does the work using DSH's tools
   ▼
 Signed result email back to the sender
   │  your assistant can verify it with the desktop's public key
   ▼
 You read the answer on your phone
```

While DSH is running, the plugin checks the mailbox every minute. It is a plain background poller in the plugin; no LLM session is kept alive just to listen. Mail sent while DSH is off waits in the mailbox and runs when DSH is back, as long as the key list has not expired. What counts is that the mail *reached the mailbox* within 10 minutes of being signed.

---

## What the email looks like

Your personal assistant builds this for you; you do not type it by hand. It is shown here so you can recognise a valid one.

```text
To:      <the monitored mailbox>
Subject: [DESKTOP-TASK] <short title>

-----BEGIN MOCHI SIGNED TASK-----
payload: <base64url text>
signature: <hex signature>
-----END MOCHI SIGNED TASK-----
```

Everything outside the block is ignored. The payload is JSON signed with the one-time Ed25519 private key for the `tokenId` it names:

```json
{
  "version": 1,
  "tokenId": "001",
  "issuedAt": "2026-12-24T18:30:00Z",
  "expiresAt": "2026-12-24T18:40:00Z",
  "title": "Market map for EV charging in BC",
  "instructions": "Write the actual task in plain language here.",
  "attachments": [{ "name": "brief.pdf", "size": 12345, "sha256": "…" }]
}
```

The private key never appears in the email. A useful way to think about it: the email carries a wax seal, not the seal stamp.

**Signed is not encrypted.** Nothing in this system encrypts email content or attachments. The `payload` is only base64url-encoded so it survives mail formatting unchanged — anyone can decode it and read the instruction. Attachments are the original files, unchanged. The signature proves who sent the task and that it was not altered; it does not hide the content. You can read every task in your Sent Items and every reply in your inbox or in the Mochi mailbox's Sent Items. The signing helper also writes a quoted, human-readable copy of each task above the signed block for easy reading.

Full protocol for the personal assistant: [docs/AGENT-SPEC.md](docs/AGENT-SPEC.md). Your assistant does not need to know anything about DSH internals, only this protocol.

---

## Talking to your personal assistant

You do not write email subjects, payloads or keys. You talk to your assistant normally. Clear requests work best:

- “Send a desktop task: read the attached spreadsheet and give me a one-page summary of the top five accounts by margin.”
- “Send a desktop task to update the customer list in my Desktop folder and save the result as an Excel file.”
- “Send a desktop task to check today's Vancouver weather and write a short note.”

The assistant decides how to word the task, attaches files, signs the email and sends it. Useful phrases to teach it:

| You want | Ask your assistant |
|---|---|
| A new task | “Send a desktop task: …” |
| A follow-up in the same task | “Reply to that desktop task and ask it to …” |
| A different agent mode | “Send a desktop task using the researcher mode: …” (only if your DSH has that mode) |
| A different model | “Send a desktop task using the Baidu DeepSeek model: …” (optional). Use the names you see in DSH. |
| More or less thinking | “Send a desktop task and have it think hard: …” (optional). Without this, your assistant picks a level to suit the task. |
| Another model for the same task | “Reply to that desktop task and have it redone with Claude Sonnet.” |

**Naming a model.** Use the names you see in DSH, for example “the Baidu DeepSeek one”. The keys file includes a list of your models: the connection's name, the model's name and the ID DSH needs. Your assistant finds the one you mean and sends its ID.

- Your assistant can only recognise names that are on the list. If you say “Baidu”, the word has to be in the connection's display name. To rename one, open **Settings → Models → Edit → Advanced settings → Display name**.
- If you add or rename a model later, press **Copy model list** in Settings → Mochi Mail and paste it to your assistant. You do not need new keys.
- The signing helper stops, without using a key, when you asked for a model and your assistant forgot to set it.
- Your assistant also picks how hard the model should think, from the levels that model offers. Simple tasks get a light level and demanding ones a high level. It uses the most expensive levels only when you ask. To decide this yourself, turn off **Let my agent choose the thinking level**.
- The “Started” email says which model and thinking level are running. If you named no model, it is your default model.
- Replies keep the model and thinking level their task is using, unless you name another one.
- An assistant without the list can still send your own words, such as “baidu deepseek” or “the cheapest gpt”. Mochi then compares them with your models. If several fit, it takes your default when it is one of them, otherwise the lighter model, then the newest.
- If a word fits nothing, the task does not start. Mochi never swaps in another provider, because that could bill a different account.

Each signed email — task or follow-up — uses one key from the list. When the 100 keys are gone, or the days run out, issue a fresh list and give your assistant the new keys file.

---

## Activity, projects and follow-ups

The Mochi mascot lives at the bottom of the Harness sidebar, including New Session and non-chat panels. In an expanded sidebar with a compatible “Signed in to DeepSeek” row, the mascot sits beside that label. Otherwise it appears above Settings, and stays visible as an avatar when collapsed. Its working ring, nod and envelope motion run only when a task is starting, running or finishing. Hover for counts or see Settings → Mochi Mail. Queued work alone does not animate. Unavailable status shows a question mark or a text label. One shared local task-count check drives both views without polling the mailbox. Reduced motion keeps the busy indicator static.

One email thread is one task conversation.

- A **new thread** is a new task. It gets its own session, named after the task, inside that day's workspace, such as “Mochi · Dec 27, 2026”. Tasks of one day have separate folders and can run at the same time. The first task on another date starts another workspace.
- The date is the day the email arrived. Each sender gets their own workspace for the day.
- Later signed messages in the **same thread** are follow-ups: they run in the same session and workspace, with the full earlier conversation and files available. Follow-ups wait if the earlier task is still running.
- Every message needs its own unused key. Follow-ups also include the `taskId` from the previous signed result, so the thread is found even if the subject changed.
- Old quoted text is ignored: a reply that quotes the earlier signed block does not count as a new instruction, and a message with two unquoted signed blocks is rejected.
- Our own replies contain a `MOCHI SIGNED RESULT` block, never a `TASK` block, so they cannot be mistaken for instructions.
- A new task does not see earlier chats. It may look at the files of your earlier tasks when you refer to them. To point at one, begin the signed instructions with `Workspace: task-1a2b3c4d` (a previous task ID) and put the task on the next line.
- See **Recent tasks** to check whether a session was created or resumed.

### Other ways to arrange tasks

**Workspaces for new tasks** in Settings has two more choices.

- **Matching project, or a new workspace.** A clear topic match reuses the project's files in a new session. Mochi uses signed titles and instructions, not the transport subject. For instance, “2026 tax invoices” and “2026 T4” can share a workspace. Different years and ambiguous matches get separate folders. To keep companies or clients apart, list their names under **Keywords that keep projects apart**. A task that mentions one joins only a project that mentions it too. Tasks in one project run in arrival order, each with its own `mochi-requests/<taskId>/`.
- **A workspace for each task.** Nothing is shared.

With any choice, `Workspace: Exact project name` or, for a workspace of its own task, `Workspace: task-1a2b3c4d` picks an existing one. An invalid or ambiguous name stops the task instead of guessing. DSH workspaces that Mochi did not create are opt-in under **Additional DSH workspaces**. Enable only projects whose files the sender may access, because sharing a folder gives the agent access to everything in it.

**Updating from 1.2 or earlier:** new tasks now go into one workspace per day. Existing tasks stay where they are and replies still reach them. To keep the old behaviour, choose **Matching project, or a new workspace**. Then generate new keys and paste the handoff prompt to your assistant once, so it gets the model list and the new signing helper.

---

## Settings reference (Settings → Mochi Mail)

| Setting | What it means |
|---|---|
| **Monitored mailbox** | The address Mochi watches and replies from. Use a dedicated mailbox. Changing it removes the old mailbox sign-in and starts a new one. |
| **Allowed senders** | Only these addresses can send tasks. Put your own address(es) here. Mochi's own address is never allowed, which prevents reply loops. |
| **Subject tag** | Required in every task subject: `[DESKTOP-TASK]` by default. |
| **Task folder** | Where new task workspaces are created. Blank means `~/Desktop/Mochi Tasks`. |
| **Workspaces for new tasks** | **One workspace per day** by default. The other choices are **Matching project, or a new workspace** and **A workspace for each task**. Replies always continue their own session. |
| **Time zone** | Decides which day a task belongs to. Blank uses this computer's clock. Shown with one workspace per day. |
| **Keywords that keep projects apart** | Shown when matching projects. None by default. Company or client names whose work must not mix, separated by commas. Capital letters, spaces and hyphens do not matter, and only whole words count. |
| **Additional DSH workspaces** | None by default. Select only projects Mochi should be allowed to work in, then save. |
| **Default mode** | Agent preset for new sessions when the signed task does not name one. The plugin includes the `mochi` preset (built for unattended work: it never stops to ask the user a question). |
| **Default model / reasoning effort** | Chosen from dropdowns of the models this DSH actually has, with a **DSH default** choice. No model ids to type. DSH default changes when you pick another model in a DSH chat. |
| **Include my model list in the keys file** | On by default. Gives your assistant the names and IDs of your models. No API keys or web addresses. |
| **Let my agent choose the thinking level** | On by default. Your assistant picks a level for each task from the ones the model offers. Off means only when you name one. |
| **Mochi's signature** | Mochi's own plain-text signature, appended to every reply it sends (Started, Done/Failed, Not started). Defaults to `Mochi` / `Desktop email assistant for DeepSeek Harness`. It is separate from your personal email signature; leave blank for none. |
| **Check interval** | How often to look in the mailbox while DSH is running. |
| **Start Microsoft sign-in automatically** | When disconnected, show a new device sign-in code automatically. |
| **Started acknowledgement** | Sends a short unsigned “Started” email as soon as the session starts. |
| **Signed result on completion** | Sends the signed final answer when the task finishes. |
| **Max instructions per hour** | Safety cap on accepted signed emails in a rolling hour (0 = no cap). |
| **Max attachments** | Most files accepted on one email. |
| **Microsoft app: client ID / tenant** | Optional. Leave both blank to use Mochi's built-in Microsoft app, or enter [your own](#optional-use-your-own-microsoft-app). |

All changes take effect immediately; saving does not restart DSH. Settings are stored in this DSH profile's configuration for the plugin, not in the plugin's source folder.

### One-time keys section

- **Generate new keys** creates `count` new Ed25519 key pairs for `days` days. It immediately invalidates every earlier key. The private half stays in memory until you revoke it, replace it or restart DSH; it is never written to this computer.
- **Download keys JSON** downloads the current private bundle as `mochi-keys.json`. Upload that file to your personal agent. If the agent already knows the protocol, this file is all it needs after the old keys expire. The file contains private one-time keys — treat it like a password; never email it or post it publicly.
- **Revoke all unused keys** clears the list immediately.
- The countdown starts when the list is generated. It cannot be extended: generate a fresh list when you need more time. The desktop stores the absolute expiry date and checks it on every email, even before the file is cleared.
- Status shows list ID, how many keys remain and the local expiry time.

### Handoff section

- **Copy handoff prompt** is for the first time (or a brand-new assistant): it copies one self-contained message with setup explanation, the full protocol, the private key bundle and the signing helper source. Paste it into a private chat with that assistant. After the agent knows the protocol, you only need **Download keys JSON** each time you generate a new list.
- The protocol and signer are on disk in `~/Mochi Handoff/`: `AGENT-SPEC.md` and `mochi-signer.mjs`. Neither contains a key. If an older version left a key file there, the Settings page warns you: delete it once your agent has it.
- Treat the prompt and `mochi-keys.json` like a password. Anyone who gets them can send signed tasks from an allowlisted address until the list expires or you revoke it. Never put them in an email to Mochi or in a public chat.

---

## Security: what this protects against and what it does not

**Protects against**

- A stranger emailing a task: the sender address is not on the allowlist, and they have no signing key.
- Someone who reads your mailbox or intercepts an email: they see signatures, never keys, and cannot create a new signed task or change an old one.
- Replaying an old email: each key is burned the first time it is accepted.
- Swapping or adding attachments: their names, sizes and SHA-256 hashes are inside the signed payload and checked against the actual files.
- Use after the list expires or is revoked.
- A signed email being held back and delivered later: it must reach the mailbox within 10 minutes of when it was signed, and before its own expiry.
- A task casually changing the setup: administrative `mochi_mail` actions (`issue_tokens`, `revoke_tokens`, allowlist edits, sign-out, sign-in) are refused from an email-task session and from every subagent it starts.
- Connecting the wrong mailbox: a sign-in is saved only when Microsoft confirms it is the address you chose.

**Deliberately allowed**

- A task session keeps DSH's normal tools. If you ask your assistant to send an email, read finance or stock data, browse the web, work on files, or operate a desktop app (`cua_run_code` is DSH's computer-use tool), the agent can do it. The signature proves the instruction came from your personal assistant on your behalf. Restricting task types further is left to what you actually ask for.

**Does not protect against**

- **A task that turns hostile.** Mochi Mail is not a sandbox. A task with an unrestricted shell runs as you, so it can reach whatever your user account can reach, including this plugin's own files and DSH's credentials. Use DSH's sandbox and permission settings to limit what tasks may do.
- Someone who steals your personal assistant's memory or your private key file. They have the keys. If you suspect that, open **Settings → Mochi Mail** and revoke the list or issue a fresh one immediately.
- Someone already using your unlocked computer as you.
- A prompt hidden inside an attachment or web page. This is the most likely way a task turns hostile. Only forward material you would trust the agent to read, and check the result before acting on it.

**Why public keys are stored on the desktop:** this version uses Ed25519 signatures, not a shared HMAC secret. The desktop verifies with the public key alone, so a copy of its key list does not let anyone sign a task. The private half is never written to this computer by the Settings page.

---

## Troubleshooting

| Symptom | What to check |
|---|---|
| No sign-in code appears | Is **Monitored mailbox** filled in and saved? Press **Connect mailbox**. Check that **Start Microsoft sign-in automatically when disconnected** is on. |
| Signed in as the wrong account | Set the right mailbox, save, and use **Sign out** then **Connect mailbox**. |
| Task email gets no reply and no task appears | Unverified mail is ignored silently. Confirm the sender is on the allowlist, the subject contains `[DESKTOP-TASK]`, the email contains a current signed block, and the key list is not expired or revoked. |
| “Not started” notice | The email was correctly signed but could not run: for example an unknown mode or model, attachments that do not match, or the hourly limit. The notice gives the reason, and that key is used up. |
| Task ran but no completion email | Check **Recent tasks** and the workspace on disk. **Settings → Mochi Mail** shows the last inbox check time. |
| Handoff copy button does nothing | Select the text in the large box and copy it with Ctrl+C. |
| After changing the mailbox, emails are ignored | Finish the new sign-in shown on the page. |
| Mochi says the mailbox was connected through a different Microsoft app | It keeps working. To switch, press **Connect mailbox** and approve the new sign-in. |
| Microsoft asks for admin approval | The account belongs to an organization that controls apps. Ask its administrator, or use a free Outlook.com mailbox. |

`mochi_mail` with `action: "status"` (from any normal DSH chat) returns the same diagnostic state in JSON, including the last check time and rejection counters.

---

## Files this plugin keeps on this computer

| Path | Contents |
|---|---|
| `~/.dsh/data/mochi-mail/tokens.json` | Public keys of the current one-time list plus activation/expiry/use state. No private keys. |
| `~/.dsh/data/mochi-mail/result-signing-key.json` | Desktop's own Ed25519 key pair used to sign result emails; its public half is in the handoff bundle. |
| `~/.dsh/data/mochi-mail/state.json` | Mailbox identity, seen message IDs and the task ledger, including each task's instructions in plain text. |
| `~/.dsh/data/mochi-mail/locks/` | Durable send markers that stop duplicate completion emails. |
| `~/Mochi Handoff/` | `AGENT-SPEC.md` and `mochi-signer.mjs` for your personal assistant. No keys. |
| DSH credentials store | Microsoft Graph grant for the Mochi mailbox (refresh token). |
| `~/Desktop/Mochi Tasks/` (or your Task folder) | One folder per day, such as `2026-12-27/`, with a folder for each task inside. Each task has its own `email.md`, `attachments/` and `outbox/<taskId>/`. |

---

## Limits and behaviour

- DSH must be running. Polling is about once a minute.
- File attachments: up to 25 MiB each, default 20 files and 100 MiB total per email. They are downloaded byte-for-byte (a PDF stays the same PDF), never encrypted or modified. Cloud-link attachments and attached Outlook items are not downloaded.
- Mochi's own mailbox must be Outlook.com or Microsoft 365, because Mochi reads it through Microsoft Graph. No desktop mail client is involved. Tasks can come from any email provider.
- A new task is an ordinary top-level DSH session, named after the task, under its workspace in the sidebar. You can open it, read its transcript and continue the conversation there.
- If DSH restarts mid-task, queued and running tasks are recovered where possible; a task whose session never started is marked failed rather than run twice.
- If the agent ends with an error or no answer, the result email is labelled “Failed” and is still signed.
- HTML emails are converted to plain text for parsing. Sending plain text is the most reliable form.
- **Replies only.** Mochi only ever emails the allowlisted sender of a correctly signed message. It has no feature to send mail to a third party, and unverified mail gets no reply — only a counter in status. Every reply ends with Mochi's own signature (`-- ` followed by the text set under **Mochi's signature**), never your personal signature.
- **Harness changes, plugins and connectors:** expect a brief status, changes, checks and any setup still needed. Code, README files, installers and ZIPs stay on the computer. Questions and record collection normally get a text answer.
- **Reports and models:** only final reviewable documents, spreadsheets, presentations and images deliberately placed directly in `outbox/<taskId>/` can be mailed. Limits: 20 files, 18 MiB total. Modified files elsewhere are never picked up. Say “summary only” for no files. To request an earlier document, name it in a signed follow-up.
- **Games and software:** the result starts with Play or Open when the agent selects an HTTPS address checked with DSH's web_fetch in this turn. If it has no checked address, Mochi explains what is missing. A request to build something is not permission to publish it. A successful HTTP check does not prove gameplay or access under your account.
- **Submission and delivery:** Mochi records submission, not guaranteed arrival. On an explicit attachment rejection, it can submit the signed summary without files once. A matching new Exchange failure report can also trigger a text-only fallback. Ambiguous network failures are not blindly retried.
- The signing helper needs Node.js 20 or newer on the assistant's side.

---

## For maintainers

- Host entry: [index.js](index.js) — wires the gateway, the `mochi_mail` tool and the settings route.
- Browser page: [client.js](client.js) — `Settings → Mochi Mail` via the `settings.section` slot.
- Gateway: [lib/gateway.js](lib/gateway.js) — polling, verification, threads, session creation, result emails.
- Protocol: [lib/signed-envelope.js](lib/signed-envelope.js), [lib/signing.js](lib/signing.js), [lib/tokens.js](lib/tokens.js), [lib/settings.js](lib/settings.js), [lib/ui-route.js](lib/ui-route.js).
- Agent-facing tool: [lib/tools.js](lib/tools.js) — also supports `save_settings` so chat and page share one implementation.
- Personal-assistant handoff: [docs/AGENT-SPEC.md](docs/AGENT-SPEC.md), [tools/mochi-signer.mjs](tools/mochi-signer.mjs).
- Deeper technical notes: [docs/DETAIL.md](docs/DETAIL.md).
- Tests: `npm test`. They use synthetic keys and mailboxes and never touch the network.

Fresh installs ship with blank `mailboxAddress`, `allowFrom` and model defaults in `cordis.patch.yml`; each user fills them in **Settings → Mochi Mail**. The `mochi` agent preset is included in the same bundle. Never commit a profile override, `~/.dsh` data or key files.

## License

[MIT](LICENSE). A community plugin, not affiliated with DeepSeek or Microsoft.
