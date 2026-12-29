# Mochi email gateway

Mochi is a signed-email gateway for DeepSeek Harness. Each new thread gets a fresh DSH session, by default inside that day's workspace. Replies continue that session. Start with the [README](../README.md) for setup.

## v2: one-time signed tasks (replaces the shared static key)

Version 1 used one static `MOCHI-KEY` pasted into every email. That key was a bearer token: anyone who could read one task email could copy it and send new instructions. Version 2 removes the shared secret.

- The personal agent holds **100 one-time Ed25519 private keys** (one bundle per list).
- The desktop stores only the **matching public keys**, in `~/.dsh/data/mochi-mail/tokens.json`. The desktop generates the pairs, holds the private half in memory for the handover, and never writes it to disk.
- Each instruction email carries a **signature block**, not a key. The block signs the exact instruction text, title, timing, optional thread/task anchor and attachment hashes. Editing one character invalidates it.
- A token is burned the moment a task is accepted. A single-use token that never appears in email cannot be replayed or forged by an inbox-only attacker.
- **Why Ed25519 rather than HMAC:** HMAC verification needs the secret itself on the desktop. Ed25519 verifies with a public key, so a copy of the desktop's list does not let anyone sign a task.

The raw shape for the personal agent is in [AGENT-SPEC.md](AGENT-SPEC.md). That is the only document it needs: it describes the keys, how to sign, and what the email looks like — nothing about how the desktop is implemented.

## Settings page

Everything a user configures lives in **Settings → Mochi Mail** in the DSH Web interface (a `settings.section` page registered by [client.js](../client.js), served by `POST /api/mochi-mail` in [lib/ui-route.js](../lib/ui-route.js)):

- Monitored mailbox, allowed senders, subject tag, task folder.
- How new tasks are arranged (`groupBy`: `date`, `topic` or `task`), the time zone for dates, the keywords that keep projects apart, and extra DSH workspaces.
- Whether the keys file carries the model list (`shareModels`), whether the agent chooses a thinking level for each task (`agentEffort`), and **Copy model list** (`model_list`).
- Microsoft sign-in status and the device-code card (Connect / Check / Sign out / Check inbox now).
- Default mode (agent preset) and default model / reasoning effort, both picked from dropdowns built from the live LLM catalog (`POST /api/mochi-mail` actions `models` and `model_info`; `gateway.modelCatalog()` caches for five minutes). Choosing "DSH default" leaves provider/model/effort blank so the current DSH model selection is followed. DSH's effort is used only with DSH's own model, and an effort from Settings is dropped when the model does not offer it.
- Mochi's own plain-text signature (`mochiSignature`, default `Mochi` / `Desktop email assistant for DeepSeek Harness`). It is appended after a standard `-- ` delimiter to every reply Mochi sends (Started, Done/Failed, Not started). Blank disables it. This is separate from the personal signature plugin and is never the user's signature.
- Poll interval, acknowledgement/completion reply toggles, hourly task cap, attachment limit, and an optional Microsoft app of your own. Blank uses the app built into Mochi (`MOCHI_CLIENT_ID` in [lib/auth.js](../lib/auth.js)).
- One-time key list: remaining/used keys and expiry, issue a fresh list (`days`, `count`), revoke all keys.
- Handoff to the personal agent: a single **copyable, self-contained prompt** (protocol + private key bundle + signer helper) shown in a read-only text box with a Copy button and fallback selection.
- Recent tasks with status.

Settings are validated by [lib/settings.js](../lib/settings.js) and written through the profile's own `configEditor` on this plugin's row. Fields use live values on hosts with volatile settings. Stock Schemastery uses plain fields with the normal Cordis config update lifecycle. Fresh installs ship generic blank defaults in `cordis.patch.yml`; a profile override holds the user's values. Changing the monitored mailbox removes an old mailbox grant that belonged to another account and starts a sign-in for the new one.

The same `save_settings` operation is available to the `mochi_mail` tool (admin only), so chat and page share one implementation.

## Setting the window length

The list has a fixed window measured from when it is issued: `days` days (default 7). In Settings choose **Valid for (days)** and **Generate new keys**, or tell DSH "generate fresh Mochi keys for N days", or run:

```text
mochi_mail  action: "issue_tokens"  days: N  count: 100
```

That writes a new `tokens.json` (public keys), keeps the private bundle in memory for the Settings page to hand over, and **immediately invalidates the previous list**. There is no way to extend an old list; generate a new one. After the window, every unused key is dead. `revoke_tokens` (confirm true) clears the list on the spot.

For the person at the desk, `tools/provision.mjs --days N --count 100` does the same from the command line. That command *does* write `~/Mochi Handoff/mochi-keys.json`; move it to your agent and delete it, because any task could read it.

### Returning users: download the JSON keys only

A personal agent that has already been given the protocol keeps it in memory. On later trips only the keys change. In **Settings → Mochi Mail → One-time task keys**:

1. Choose **Valid for (days)** and **Number of one-time keys**.
2. Press **Generate new keys** (confirm). This replaces the desktop public-key list and creates a fresh private bundle in memory.
3. Press **Download keys JSON**. The browser receives `mochi-keys.json` from `POST /api/mochi-mail` action `download_keys` (`gateway.downloadKeysBundle()`).
4. Upload that JSON file to Muse / the personal agent, replacing its previous `mochi-keys.json`, then delete the download. Do this before DSH restarts; afterwards the bundle is gone and you need a new list.

Nothing else needs to be re-sent: the protocol spec and signer remain with the agent. Use **Copy handoff prompt** only for the first setup or a brand-new agent. The download endpoint validates that the active list exists, is neither revoked nor expired, still has unused keys, and that this process still holds its private bundle; otherwise it returns a clear error and the button is hidden for inactive lists. The JSON contains private one-time keys: never email it to Mochi or post it publicly.

The desktop never stores the days; it stores absolute `activatedAt` and `expiresAt`. Every verification checks them.

## What happens to an accepted email

1. The gateway polls the mailbox every minute (config `pollMinutes`). It runs in the Host process; no dispatcher session or LLM is kept running to listen.
2. A message is accepted only when:
   - the sender address is on the allowlist,
   - the subject contains `[DESKTOP-TASK]` (config `subjectTag`),
   - the body contains **exactly one** unquoted `BEGIN MOCHI SIGNED TASK` block,
   - its `tokenId` exists in the active list, is unused, the list is active and not expired,
   - the signature verifies with that token's public key,
   - the mail service received it within 10 minutes of `issuedAt` and before `expiresAt` (Exchange's received time, so mail sent while DSH was off still counts),
   - the non-inline attachments match the signed manifest exactly (name, size, SHA-256).
3. Everything that can reject has passed; the token is burned in `tokens.json` **before** any folder or session exists.
4. For a new thread, [workspace-routing.js](../lib/workspace-routing.js) checks the signed first-line override. With `groupBy: date` and no override, the task gets its own folder inside `<task root>/<date>/`, which is the workspace and the session's working directory; see [Date workspaces](#date-workspaces). With `groupBy: topic` it scores signed project terms and years against eligible registered workspaces. It does not use the incoming transport subject or inspect files. With no confident match it creates a new dated folder under the task root. Explicit unavailable or ambiguous targets fail instead. A reused workspace gets a separate `mochi-requests/<taskId>/` with `email.md` and `attachments/`. A new workspace uses these names at its root. The session, model choice, thread identity and approvals are separate in either case.
5. A follow-up resumes the original session in the same workspace. Its attachments go under `attachments/followup-<taskId>/`, its brief in `followups/<taskId>.md`. Mochi serializes turns per workspace, even when the email threads differ, except in a date workspace, where each task has its own folder and only its own replies wait. Other workspaces can run independently.
6. The agent works in that folder. Its final assistant message is emailed back to the sender with a **signed result block**.
7. The email is marked read. Message IDs are recorded in `state.json`, so a message is handled once even after restarts.

Mail that fails before or at the signature check is ignored silently and only counted in `status.polling.rejected`. If the signature is valid but the task cannot run (timing, unknown `taskId`, mode or model, attachments, hourly limit), the key is burned and the sender gets one unsigned “Not started” notice. A Graph outage while reading attachments is retried instead.

## Writing a task email

The personal agent signs locally; the only thing that travels is the base64url payload and its hex signature. See [AGENT-SPEC.md](AGENT-SPEC.md) for the exact contract and the `mochi-signer.mjs` helper. Minimal shape:

```text
To: <the monitored mailbox set in Settings>
Subject: [DESKTOP-TASK] Market map for EV charging in BC

-----BEGIN MOCHI SIGNED TASK-----
payload: eyJ2ZXJzaW9uIjoxLCJ0b2tlbklkIjoiMDAxIiw... 
signature: <128 hex characters>
-----END MOCHI SIGNED TASK-----
```

The payload JSON fields:

| Field | Meaning |
|---|---|
| `version` | `1` |
| `tokenId` | The one-time token id from the agent's bundle, e.g. `"001"` |
| `issuedAt`, `expiresAt` | UTC ISO timestamps; the mail must reach the mailbox within the 10-minute window |
| `title` | Short plain-text task title |
| `instructions` | The whole human-readable instruction |
| `attachments` | `[{name, size, sha256}]` for every attached file; omit or `[]` when none |
| `taskId` | Follow-ups only: the Task ID from the signed result being answered |
| `mode`, `model`, `provider`, `effort` | Optional route overrides. `model` is normally an exact ID from the [model list](#model-list). It may also be a rough name, matched by [model-choice.js](../lib/model-choice.js) without a model call, or `default`. In a follow-up it changes the session's model. `effort` is a thinking level of that model, matched by ID or name, or `default`. In a follow-up it changes the level, with or without a new model. A level the model does not offer is replaced by its usual one, and the Started email says so. If DSH refuses the change, for example because the conversation is too long for the new model, the email gives DSH's reason and the session returns to the model it had. Defaults: the configured default mode (`mochi` when blank) and the configured provider/model; blank provider/model/effort uses the current DSH default model selection. |

## Threads and follow-ups

- One email thread is one task conversation. Different conversations can share a workspace but do not share chat history. See the [handoff instructions](AGENT-SPEC.md) for explicit workspace routing.
- Later signed messages in the same thread (same Graph `conversationId`, or carrying the `taskId` from a result) continue **the same session and workspace**. A new thread starts a new task.
- Each message consumes its own token. Send follow-ups as replies in the same thread, include `taskId`, and attach files normally.
- Only unquoted signed blocks count. Quoted lines (`>`) are ignored, so a reply that quotes the old task is not mistaken for a new instruction. A message containing two unquoted task blocks is rejected.
- Follow-ups are delivered one at a time; if two arrive before the first finishes, the newer waits in the same thread and runs afterwards.
- Our replies use `SIGNED RESULT` blocks, never `SIGNED TASK`, so they can never be mistaken for instructions.
- A brand-new unrelated task goes in a new email/new thread.

## Date workspaces

- The day comes from the time the mail service received the email. With no `timeZone` set, [day.js](../lib/day.js) reads the computer's own clock, because Node's built-in time zone rules can be older than the operating system's.
- The folder is `<task root>/2026-12-27/` and the workspace is titled `Mochi · Dec 27, 2026`. A second sender, or a changed mailbox, gets `2026-12-27 (2)`.
- Each task's folder is named after its title. `task.folder` is that folder and `task.dayFolder` is the day's. Sessions start in the day's folder because DSH 0.3 only attaches a session whose folder is the workspace's own.
- `Workspace: task-…` naming a dated task opens a new session that may read that task's folder. Other senders' tasks cannot be named.

## Model list

[model-list.js](../lib/model-list.js) adds `models` to the keys file and the handoff prompt:

```json
{ "howToUse": "…", "effortChosenBy": "agent", "asOf": "…", "default": "official/flash",
  "available": [{ "connection": "Baidu Cloud", "name": "DeepSeek V4.1 Flash", "id": "baidu-1/deepseek-v4.1-flash",
                 "effort": ["off", "low", "high", "max"], "usualEffort": "high" }] }
```

`connection` and `name` are the display names shown in DSH. The list is read fresh at each download, holds at most 300 models (`notListed` counts the rest) and has no API keys or addresses. If the list cannot be read, the keys are handed over without it. `effort` holds the levels DSH reports for the model, and is left out when it reports none. `effortNames` appears only when a level's display name differs from its ID. The signing helper checks `--model` and `--effort` against the list before it uses up a key. The desktop still checks the model itself.

## Keywords that keep projects apart

These apply only with `groupBy: topic`.

`projectKeywords` is a list of company or client names, separated by commas or new lines. [workspace-routing.js](../lib/workspace-routing.js) works out which of them a task is about:

- Keywords in the signed title decide. If the title names none, the first 320 characters of the signed instructions do. The transport subject never counts.
- An earlier Mochi project uses its first signed task in the same way. An opted-in DSH workspace uses its title.
- If the two sets of keywords differ, the task does not join that project. Equal sets are only a precondition: the normal topic match still has to succeed, so a shared keyword never joins two projects by itself.
- Case, full-width letters, spaces, hyphens and underscores are ignored. Keywords match whole words, except next to Chinese, Japanese or Korean text, which has no spaces.
- A mention is a mention. “This is not about Acme” still counts as naming Acme, and the task then stays out of projects that do not mention it.
- An explicit `Workspace:` line and signed follow-ups are not affected.

## Signed replies

When a task or follow-up finishes, the reply contains a `BEGIN MOCHI SIGNED RESULT` block signed by the desktop's own result key (`result-signing-key.json`; the matching public key is in the agent's bundle). The agent verifies it with the public key to know the result really came from this desktop. `status` is `done` or `failed`; the block also carries `taskId`, `threadId`, `tokenId`, `completedAt` and the result text. The "Started" acknowledgement is unsigned and is not the result. Every reply ends with Mochi's own signature.

Replies are only ever sent to `task.from` — the verified sender of an incoming email. Unverified messages receive no reply. There is deliberately no send-to-other-people feature in this build.

## Installing a list / handoff to a personal agent

From a normal DSH session:

```text
mochi_mail  action: "issue_tokens"  days: 7  count: 100
```

For a brand-new personal agent, in **Settings → Mochi Mail** press **Copy handoff prompt** and paste that single text into a private chat. It contains everything the agent needs: the protocol, its private key bundle (JSON) and the signing helper source. A returning agent that already knows the protocol only needs **Download keys JSON** after each **Generate new keys** (see "Returning users" above). The files without secrets are also written to `~/Mochi Handoff/`:

- `AGENT-SPEC.md` — the handoff spec
- `mochi-signer.mjs` — the agent's signer (`--to <desktop mailbox>` is required; no address is hard-coded)

The desktop keeps only `tokens.json` (public keys) and `result-signing-key.json`. The private bundle and handoff prompt must never be emailed to Mochi or posted publicly. Generating a new list replaces the prompt.

## Security model

- **No signing key on disk.** `tokens.json` holds public keys only; leaking it lets nobody create a signed task.
- **Not a sandbox.** A task with an unrestricted shell runs as the desktop user. It could rewrite `tokens.json`, read DSH's credential store or change this plugin. The guards below stop mistakes and casual misuse, not a hostile process. Limit tasks with DSH's sandbox and permission settings.
- **No secret in the emails.** A mailbox-only attacker sees signatures but cannot produce a new one.
- **A visible task instruction is not authorization to do anything else.** The signed payload defines the task. The task session keeps DSH's tools because the owner may ask for anything in the instruction; the signature proves the instruction came from the owner's personal agent.
- **The signature does not protect you from the person at your desk, or from a compromised personal agent.** A one-time key in a stolen bundle is as good as that instruction. Add an explicit approval step if you want a local check before work starts.
- **Task-session tools:** the build gives a task session the full default DSH toolset. Only `mochi_mail` admin actions (`save_settings`, `issue_tokens`, `revoke_tokens`, `allow_add`, `allow_remove`, `signin_start`, `signout`) are refused when the calling agent is a task session or a subagent descended from one. Read-only diagnostics remain available. 
- **Limits:** default at most 30 accepted instructions per rolling hour (`maxTasksPerHour`), up to 20 non-inline attachments (25 MiB each, 100 MiB total per email).
- **Expiry and revocation:** after `expiresAt` the gateway clears the token store and rejects every signature. `revoke_tokens` clears it immediately. Signing after the list expiry is rejected by the signer and by the desktop.
- **Fail closed:** malformed blocks, unknown/used tokens and bad signatures start no work and send no reply. Wrong timing, attachment mismatches and unknown `taskId`s start no work.

## Behaviour and limits

- The Host must be running. Mail sent while it is off waits in the mailbox and is picked up on the next poll.
- Polling gives about a one-minute response delay.
- HTML mail is converted to text for parsing. If a mail client wraps a long payload line, the verifier re-joins base64url continuation lines before checking. Sending plain text is still the most reliable form.
- [Delivery selection](../lib/delivery.js) uses the signed title, signed instructions, follow-up context and final assistant delivery hint. The transport subject never decides delivery. The model chooses a concise answer, a technical summary, documents or a playable/openable link. Failed tasks and text-only requests do not send files. Record gathering is local by default. Build tasks can return a separately requested document, never a source archive.
- [Reply files](../lib/outbox.js) must be deliberately placed directly inside `outbox/<taskId>/`. There is no scan based on timestamps. File type, header, link and size checks are a filter, not malware scanning. The limit is 20 files and 18 MiB combined. The signed result lists the name, size and SHA-256 of each included attachment. Larger replies use a draft. Files of 3 MiB or more use [upload sessions](https://learn.microsoft.com/en-us/graph/outlook-large-attachments). Mochi checks each upload before submitting the draft and attempts to remove an incomplete draft on upload failure.
- Only a selected HTTPS address with a matching successful DSH web_fetch status line in the signed turn can become a Play/Open link. Links mentioned in the page body, by a search engine, in command output or in a previous turn are not evidence. Mochi does not create a hosting account, open a tunnel or assume permission to publish. An HTTP check does not test the whole UI.
- A submitted message is not proof of delivery. A definite attachment rejection (400, 413, 415 or 422) gets at most one signed no-file fallback; an ambiguous error gets no automatic resend. For attachment submissions with a new correlation tag, a matching [Exchange non-delivery report](https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxomsg/6f3751db-583b-4b31-b2ed-58fcc440e5b9) seen in the inbox within 72 hours can trigger one short signed summary. The [Graph property check](https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get?view=graph-rest-1.0), original owner in the preview, mailbox, allowlist, reply setting and durable lock must all pass. The notice itself cannot supply instructions, content or a reply address. Silent filtering and unmatched notices cannot be detected.
- If the Host restarts mid-task, queued/running tasks are resumed as far as DSH can; a task that was starting but never materialized is marked failed, not run twice.
- If an agent ends without usable final text (error/abort/no answer), the reply is labelled "Failed" and still signed.
- `cua_run_code` is DSH's computer-use tool: it can see the screen and operate desktop apps. It stays available to task sessions because the owner's signed instruction may ask for it.
- Message IDs and task records live in `~/.dsh/data/mochi-mail/state.json`. Token list in `tokens.json`. Result signing key in `result-signing-key.json`. The old v1 static key was deleted on upgrade.

## Administration (any DSH session)

`mochi_mail` actions:

| action | does |
|---|---|
| `status` | Mailbox, token list summary, allowlist, poll state, recent tasks |
| `save_settings` | Update settings (same fields as the Settings page); admin only |
| `poll_now` | Scan the inbox immediately |
| `tasks` | Recent tasks |
| `issue_tokens` | Create a fresh list: `days`, `count`; collect the private keys in Settings |
| `revoke_tokens` | Clear all tokens (requires `confirm: true`) |
| `signin_start`, `signin_poll`, `signout` | Manage the Mochi mailbox Microsoft sign-in |
| `allow_add`, `allow_remove` | Edit the sender allowlist at runtime |

From a task session only `status`, `poll_now`, `tasks`, `signin_poll` are permitted.

The sender allowlist is whatever the user saves in Settings → Mochi Mail (also visible via `mochi_mail` `status`). A fresh install has none.
