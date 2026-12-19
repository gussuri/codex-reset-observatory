# Codex usage monitor runbook

The local monitor observes the weekly usage window exposed by the official
Codex app-server. An unexpected weekly quota recovery is immediately confirmed
as a formal random reset on the public observatory, while Tibo posts provide
retrospective context and corroboration.

## 日常運用

> **通常運用ではWindows GUIアプリを起動している間だけ監視します。黒いターミナルを開きっぱなしにする必要はありません。**

### 普段の状態

`Codex Usage Monitor`を起動すると監視が始まり、アプリを閉じると監視が止まります。

- GUI source: `apps/codex-usage-monitor/`
- GUI executable: `apps/codex-usage-monitor/dist/CodexUsageMonitor.exe`
- 通常のpolling: 120秒
- 最低polling: 60秒

monitorはCodex公式app-serverから週次利用枠を定期取得し、Vercel webhookへ安全なスナップショットを送信します。GUIには監視状態、週間使用率、残量、次回通常リセット、最終成功取得時刻、送信状態を表示します。

### 自動監視が動いているか確認する

GUIの状態表示で`監視中`または`再接続中`になっていることと、最終確認時刻が更新されていることを確認します。

必要に応じて、Supabaseのlatest monitor stateが更新され続けていることでも確認できます。ただし、個人のusage raw値がpublic APIに表示されるとは限りません。

### 手動で監視画面を表示する

通常はデスクトップまたはStart Menuから`CodexUsageMonitor.exe`を起動します。アプリ起動時に監視が自動開始され、ウィンドウを閉じるとapp-server、polling、監視プロセスが終了します。

開発・デバッグで黒いコンソールのログを確認したい場合だけ、Windows Terminalまたはcmdで次を実行します。

```powershell
cd /d C:\Users\Yura\Documents\codex-reset-observatory
corepack pnpm run monitor:codex-usage
```

CLIは開発・デバッグ用です。`[Codex usage monitor] app_server_started {}`や`[Codex usage monitor] snapshot_sent ...`などのログを確認できます。終了するには`Ctrl+C`を押します。

### 二重起動に注意

GUIを起動している状態でCLIを起動すると、二重監視になる可能性があります。デバッグ時はGUIを閉じてからCLIを起動してください。

### PC再起動後

PC再起動やWindowsログオンだけではmonitorは自動起動しません。通常運用へ戻る場合はGUIアプリを起動してください。

Task Scheduler、Startup folder、registry Run key、Windows serviceは現在の運用では使用しません。

## Data source and safety

The monitor starts the official local executable with `codex.exe app-server` and
uses JSONL over stdio. It completes the `initialize` handshake before calling
`account/rateLimits/read`. It does not read `auth.json`, tokens, cookies, or a
private ChatGPT API. The app-server owns authentication.

Only these fields leave the machine:

- `monitorProtocolVersion` (protocol version integer, currently `2`)
- `postReason` (post intent: `initial`, `recovery_candidate`, `banked_reset_count_change`, `structure_change`, or `heartbeat`)
- `limitId`
- `planType`
- `usedPercent`
- `windowDurationMins`
- `resetsAt`
- `observedAt`
- `bankedResetAvailableCount` only for an explicit count-change event

When the read-only app-server response reports the explicit
`rateLimitResetCredits.availableCount` field, that value is the only source for
the local BANKED reset count. The monitor sends only the new count and the
boolean `bankedResetCountChange` marker for a positive count transition. The
ordinary `credits` object is a separate product and is never used as a BANKED
count or distribution signal. Missing or unsupported reset-credit metadata
never creates a distribution event. If the monitor has a previously explicit
count, the GUI keeps it with the `（前回確認）` marker until a new explicit
count is available; otherwise it shows `--`.

The monitor selects the weekly window by `windowDurationMins = 10080`, preferring
the `codex` limit id. It does not assume that the weekly window is `primary` or
`secondary`. Ambiguous or invalid responses are rejected without creating a
recovery event. Raw stdout, stderr, account identifiers, and credentials are
never logged or sent to the site.

## Polling and notifications

The normal poll interval is 120 seconds and cannot be lower than 60 seconds.
`account/rateLimits/updated` is only a refresh hint; it is debounced and followed
by a fresh `account/rateLimits/read`. A notification by itself is never treated
as a reset.

The local monitor reads every two minutes but sends a webhook only for the initial
snapshot, a confirmed recovery candidate, a positive BANKED reset-count change, a
monitoring-structure change, or an eight-minute heartbeat after the last
successful send. Ordinary unchanged usage snapshots stay local, so the server
still receives a heartbeat before its ten-minute comparison gap.

A positive BANKED reset-count change is sent immediately as an explicit count
change. Weekly quota recoveries, by contrast, follow a two-step confirmation state
machine to prevent false positives from transient app-server glitches.

A positive BANKED count change is first saved as a durable observation with its
original observed time, independently of whether a Tibo notice can be found.
The shared, versioned post-association matcher then checks the notice's BANKED
claim, audience, lifecycle, schedule, and edit identity against that observation.
An unresolved or conflicting match remains pending and does not create a public
history event or execution estimate. The bounded reconciliation job retries
pending observations when posts arrive or their classification changes. Only an
accepted association can project the observation into BANKED history; each
observed grant remains a distinct event even when one recurring notice supports
more than one grant. The BANKED notice may be shown as an announcement before
delivery, but the delivery itself is not inferred from the notice alone.

The monitor sends the safe snapshot to:

`https://codex.gussuriworks.com/api/webhook/codex-usage`

with `Authorization: Bearer $env:CODEX_USAGE_MONITOR_SECRET`. The webhook rejects
unknown fields and stores the latest state in Supabase. It is fail-closed when
the secret or storage is unavailable.

## Recovery interpretation & Two-Step Confirmation State Machine

To prevent false alarms caused by temporary fluctuations in `usedPercent` or
`resetsAt` (such as the false-positive reset event `usage-reset-512a8b31-e43e-4f91-b5e6-7023b87e80ec`
on 2026-09-09), the local monitor does not post a recovery upon the first
anomalous observation. Instead, it employs a local confirmation state machine.

> **Incident Data Notice**:
> The raw app-server snapshot sequence for the 2026-09-09 incident (`512a8b31...`)
> was not recovered and remains unavailable:
> - **actual 9/9 sequence**: unavailable
> - **current regression**: synthetic analogue
>
> The synthetic regression represents the class of transient recovery-like observations
> that could produce a false reset. The exact 2026-09-09 snapshot sequence was not recovered.

### Refresh Trigger Distinction

Observations arrive via three distinct triggers:
- `poll`: Periodic client-side poll timer tick (default 120s, minimum 60s). Represents an independent, unprompted client observation.
- `notification`: Triggered by `account/rateLimits/updated` push notifications from the Codex app-server. Notifications may burst or arrive repeatedly during server glitches, internal syncs, or cluster failovers.
- `initial`: The initial handshake observation on session start.

### State Transitions

1. **Candidate Start (`recovery_candidate_started`)**:
   When an observation shows both a decrease of at least 1 percentage point
   (`baseline.usedPercent - snapshot.usedPercent >= 1`) and a schedule advance of
   at least 1 hour (`snapshot.resetsAt - baseline.resetsAt >= 3600s`), the monitor
   enters the candidate phase.
   - Candidates can be started by any trigger (`poll` or `notification`). This captures the earliest possible detection timestamp.
   - The pre-recovery baseline snapshot is **frozen** (`preRecoveryBaseline`).
   - The initial detection snapshot is recorded as `firstEvidenceSnapshot`.
   - The candidate start time is recorded.
   - **No webhook is sent yet** (`postReason: null`).
   - Audit log `recovery_candidate_started` is emitted.

2. **Temporal Independence & Trigger Guard (`MIN_RECOVERY_CONFIRMATION_DELAY_MS = 60s`)**:
   - Notifications arriving while a candidate is pending can update candidate progress or cancel it immediately upon reversion, but **cannot confirm** the candidate (`trigger === "notification"` always yields `postReason: null`).
   - Observations arriving within 60 seconds (`elapsedMs < MIN_RECOVERY_CONFIRMATION_DELAY_MS = 60_000ms`) cannot confirm the candidate prematurely.
   - This prevents false confirmations during multi-stage transient anomalies (e.g. drop at 0s, second notification at 50s or 90s, reversion at 90s or 110s).

3. **Confirmation (`recovery_candidate_confirmed`)**:
   A recovery candidate is confirmed **only** when an observation satisfies all of:
   - **Scheduled poll trigger**: `trigger === "poll"`, ensuring client-side independent verification rather than a server-pushed notification burst.
   - **Hold duration**: At least one minimum poll interval has elapsed (`elapsedMs >= MIN_RECOVERY_CONFIRMATION_DELAY_MS = 60s`, typically the scheduled poll at 120s).
   - **Usage drop maintained**: Usage remains recovered relative to the frozen `preRecoveryBaseline` (`preRecoveryBaseline.usedPercent - snapshot.usedPercent >= 1%`).
   - **Schedule forward maintained**: `resetsAt` remains meaningfully forward relative to `preRecoveryBaseline.resetsAt` and follows an accepted schedule state below.
   - **First Evidence Timestamp Preservation**: Upon confirmation, the snapshot enqueued and posted to the webhook is `firstEvidenceSnapshot`. This ensures that the public observatory reflects the exact original time of recovery (t=0s) rather than the confirmation-delay time (t=120s), keeping regular proximity and probability windows accurate.
   - Audit log `recovery_candidate_confirmed` is emitted.
   - The candidate is cleared and the baseline advances to the current snapshot.

| Scenario | Candidate Start | Intermediate Events | Confirmation Check | Result |
| :--- | :--- | :--- | :--- | :--- |
| **Transient Glitch (45s)** | Notification @ 0s | None | Reverts @ 45s (< 60s) | Cancelled (`usage_reverted`), 0 webhooks |
| **Notification Glitch (50s)** | Notification @ 0s | Notification @ 50s | Reverts @ 90s | Cancelled (`usage_reverted`), 0 webhooks |
| **Extended Glitch (90s)** | Notification @ 0s | Notification @ 90s | Reverts @ 110s | Cancelled (`usage_reverted`), 0 webhooks |
| **Genuine Recovery** | Notification or Poll @ 0s | Normal user activity | Poll @ 120s (>= 60s) | Confirmed, 1 webhook with t=0s snapshot |

4. **Cancellation (`recovery_candidate_cancelled`)**:
   A pending candidate is cancelled and cleared if:
   - **Usage reverted (`usage_reverted`)**: The current usage bounces back towards the
     baseline (`preRecoveryBaseline.usedPercent - snapshot.usedPercent < 1%`).
   - **Reset time reverted (`reset_at_reverted`)**: `resetsAt` reverts to the old
     schedule, leaves the established schedule pattern, or shifts without evidence.
   - **Structure change (`structure_change`)**: `planType`, `limitId`, or
     `windowDurationMins` changes. Candidate is cancelled and `structure_change` is posted.
   - **Comparison gap (`comparison_gap`)**: More than 10 minutes pass without observation.
   - **Stale observation (`stale_observation`)**: An out-of-order snapshot arrives.
   - When cancelled, `recovery_candidate_cancelled` is logged with the specific reason,
     the candidate is cleared, and baseline rebases to the latest snapshot. Zero webhooks
     are sent for the false alarm.

The first non-zero poll can also already show an anchored timer. If the first
evidence was at 0% and near one week, the next reading rose to 1–5%, and its new
timer implies an anchor strictly between the two polls (outside the ordinary
30-second jitter), the monitor keeps that candidate without confirming it.
It then waits at least 60 seconds after that anchor observation for an
independent poll with the same timer. Old-date reversions, arbitrary shifts,
and short-lived drops still do not confirm a reset.

### Reset schedule states

The monitor compares a pending candidate with one of four schedule states. The
30-second tolerance is retained; it is not widened for the incident.

- **Undetermined:** A short interval may fit both a fixed timestamp and an
  observation-following weekly timestamp. The monitor keeps this state until
  the observations separate the two patterns; a fixed state also requires at
  least 60 seconds since first evidence. For example, fixed `resetsAt` values
  at +10s, +20s, and +31s remain uncommitted; a scheduled poll at +120s with
  the same timestamp establishes the fixed pattern and remains confirmable.
- **Fixed:** The timestamp remains within ±30 seconds of the first evidence
  value. Once this pattern is established, a later move into a rolling pattern
  cancels the candidate.
- **Rolling:** The first and current `resetsAt - observedAt` offsets stay within
  ±30 seconds of the 10080-minute window, and `resetsAt` movement tracks the
  observation interval within ±30 seconds. This accepts a consistent moving
  schedule as a calculation model; it does not claim that the provider's
  internal reset behavior has been verified. If usage rises while `resetsAt`
  appears stationary inside a sub-30-second interval, even a scheduled poll
  waits for more evidence unless that interval independently shows positive
  rolling movement.
- **Fixed after usage:** In the established rolling case, this transition is accepted only after rolling was
  established, the fixed timestamp is more than 30 seconds after the last
  rolling observation, usage increased by at least 1 percentage point, and the
  new timestamp is within ±30 seconds of the last rolling value. The transition
  snapshot and its rolling predecessor are kept in candidate schema v2. Later
  observations must remain within ±30 seconds of the freeze snapshot.

The 2026-10-25 incident contains three recovered observations at 06:11:35.968Z,
06:13:35.922Z, and 06:15:36.214Z. Their usage was 0%, and their reset offsets
were 604802.032s, 604802.078s, and 604801.786s. The observations show an
approximately one-week window advancing with observation time. They do not show
how the provider behaves after usage begins. In particular, `usedPercent > 0`
with a rolling offset is handled as a bounded calculation model, not as a
verified provider contract.

Candidate storage at `%LOCALAPPDATA%\CodexUsageMonitor\pending-recovery-candidate.json`
uses schema v2 for the schedule mode and any rolling-to-fixed transition
evidence. Existing schema-v1 candidates remain readable only under their former
fixed-timestamp rule; the loader does not invent missing rolling observations.
This storage version does not change webhook protocol v2 or the database schema.

### Local update and rollback handling

Before a local executable or shortcut switch, close the GUI and copy both
`%LOCALAPPDATA%\CodexUsageMonitor\pending-posts.json` and
`%LOCALAPPDATA%\CodexUsageMonitor\pending-recovery-candidate.json` to a dated
backup outside the active state directory. Keep `pending-posts.json` in place:
it is the durable delivery queue and can contain confirmed observations waiting
for retry. A newer monitor reads v1 and writes v2.

For rollback, close the GUI and check whether a v2 candidate exists. An older
binary does not understand v2 and deletes an unsupported candidate when loading
it. Keep the old binary stopped while that candidate exists; restore a compatible
newer binary and the backed-up candidate before resuming, or wait until the
candidate has been confirmed/cancelled and removed. The outbox remains separate;
do not replace it with an older backup over newer queued work. Never delete or
replace the state directory during a shortcut switch. This change does not update
the installed executable or shortcut.

### Post-Recovery Usage Protection

If a user immediately begins heavy work following a reset (e.g. `80% -> 5% -> 8%`),
the confirmation check compares against the frozen `preRecoveryBaseline` (80%),
yielding `80% - 8% = 72% >= 1%`. The post-recovery consumption is correctly recognized
as valid quota usage rather than a cancellation.

### Noise Absorption & Regular Schedule Updates

- **Sub-1% fluctuations**: Tiny usage changes (< 1%) update the baseline smoothly without
  accumulating across polls into a false reset candidate.
- **Schedule-only updates**: When `resetsAt` advances without quota recovery (e.g. standard
  rolling weekly window updates), the baseline advances its schedule without triggering a candidate.

### Observatory Server Processing

The server compares incoming weekly snapshots against the DB baseline.
The previous scheduled reset is used only as context. An observation within 5
minutes of that schedule is marked `regular`. When a measured recovery is near
the regular schedule, the webhook stores a canonical `regular_completed`
history row.

An unexpected weekly recovery (`cycleHint === 'unexpected'`) observed by the
monitor is an immediate, confirmed random reset event. It does not wait for Tibo
posts. When observed:
1. A confirmed global reset history item is generated immediately.
2. `lastRandomResetAt` and the probability forecast clock are updated.
3. The Next.js data cache is revalidated so the public UI and API reflect the event immediately.

Subsequent Tibo posts (official notices, teasers, or completion confirmations)
serve as retrospective corroboration and enrichment (providing reasons, titles,
scopes, and source links) that merge into the canonical monitor event without
shifting execution time or creating duplicates.

### Webhook Protocol Version 2 & Server Authorization Guard

To eliminate server-side confirmation bypass (e.g. if the monitor restarts during a transient anomaly, posting an `initial` snapshot of 40% usage against a DB baseline of 60%, or if an unconfirmed heartbeat is sent), the webhook enforces Protocol Version 2:

- **Protocol Versioning**: Safe webhook payloads specify `monitorProtocolVersion: 2` and a validated `postReason`.
- **Authorized Reasons**:
  - `initial`: Handshake or process restart snapshot. Updates baseline in DB state; **strictly prohibited** from creating recovery execution estimates.
  - `recovery_candidate`: Only emitted after local two-step confirmation (independent scheduled poll verification after `MIN_RECOVERY_CONFIRMATION_DELAY_MS`). **Authorized** to generate random reset execution estimates.
  - `banked_reset_count_change`: Explicit increase in banked reset credits. Processed for BANKED distributions against active notices.
  - `structure_change`: Monitoring structure change. Rebases baseline; **prohibited** from creating recovery estimates.
  - `heartbeat`: Routine heartbeat. Updates heartbeat timestamp; **prohibited** from creating recovery estimates.
- **Server Confirmation Invariant**: Under Protocol v2, the server evaluates `evaluateCodexUsageRecovery()`, but will **only** promote an unexpected recovery to a public random reset if `postReason === "recovery_candidate"`. Any arithmetic drop received under `initial`, `heartbeat`, or `structure_change` updates the baseline safely without creating an execution estimate or provisional recovery observation.
- **Backward Compatibility**: Payloads lacking `monitorProtocolVersion` are treated as legacy Protocol v1 for rolling deployment compatibility, falling back to server-side arithmetic evaluation without failing.

### Personal Banked Reset vs Random Reset
If a weekly recovery occurs concurrently with an explicit decrease in banked
reset credits that is clearly within the active grant window (< 20 days since grant),
it is treated as personal banked reset consumption and suppressed from the public
random reset history. If indistinguishable from natural 30-day expiration or if
credit count is unavailable, the recovery fails open and publishes the random reset.

## Windows configuration and CLI debugging

Set the secret in the current user's environment without printing it:

```powershell
[Environment]::SetEnvironmentVariable('CODEX_USAGE_MONITOR_SECRET', '<value>', 'User')
```

Do not put the value in a task argument, GUI configuration file, or repository
file. The GUI inherits the current user's environment. The value is never
shown in the UI or logs.

For CLI debugging, run from the repository root:

```powershell
corepack pnpm run monitor:codex-usage
```

If the monitor is stopped, the server keeps the last state. After a gap over 10
minutes, the next snapshot rebases instead of inventing a reset. The GUI and CLI
both use the same monitor core.

## Local bounded diagnostics

The CLI and GUI also write JSONL diagnostics under the monitor's existing
per-user state directory's `diagnostics` subdirectory
(`%LOCALAPPDATA%\CodexUsageMonitor\diagnostics` on Windows; the same
platform-specific state directory used for pending posts elsewhere).
Diagnostics use three rotating files, each capped at 1 MiB by default. The sink
is initialized lazily on its first recognized diagnostic event, which occurs
after the monitor owns the pending-post lock. Startup repairs malformed rows
and removes stale diagnostic generations and temporary files. An oversized
row is skipped. If the directory cannot be written, the monitor emits one
fixed warning and continues without retrying diagnostics.

Rows use a fixed schema and event-specific field allowlists. They record local
poll start and completion times, RPC duration, the selected weekly usage and
reset values, comparison reason and baseline/current values, recovery
candidate lifecycle, and webhook delivery result, including a fixed recovery
outcome classification and the observation timestamp of the sent snapshot.
Heartbeat comparison reasons remain separate from the selected post reason.
The upstream generation time is recorded as `unknown`; the monitor records
when it completed the local read. Diagnostics omit credentials, account
identifiers, raw RPC output, response bodies, and exception messages. No
additional provider or database requests are made for diagnostics.

These logs explain the monitor's local observations and decisions; they do not
prove that the upstream service generated a snapshot at the recorded read
time. The local fake app-server integration tests exercise the diagnostic
flow without making real provider or webhook calls.

## Troubleshooting

- `monitor_secret_missing`: set the User-scope `CODEX_USAGE_MONITOR_SECRET` and
  restart the GUI after the environment value is available.
- `app_server_spawn_failed`: verify the local Codex installation and
  `CODEX_CLI_PATH`.
- `snapshot_rejected`: the app-server response had no unambiguous weekly Codex
  window or failed validation; no reset was created.
- `webhook_http_*`: check the production URL and server configuration. The
  monitor retries by restarting the app-server session; it does not log the
  response body.
- `pending_posts_lock_recovery_orphaned` / `pending_posts_lock_recovery_corrupt`:
  the monitor fails closed and leaves the pending queue and both lock files
  untouched. Recovery gates are not removed automatically because a stale-PID
  decision cannot prove that another recovery operation will not still access
  the queue. Before manual intervention, verify that every monitor entrypoint
  (GUI host, CLI, and monitor-host) has stopped. Preserve the pending queue;
  address only the `.lock.recovery` gate after confirming no monitor process is
  alive. Then start the monitor and let the normal lock logic inspect or recover
  any canonical `.lock` file.
- New canonical locks include the OS process start time. Schema 1 locks remain
  readable; when the live process with that PID started clearly after the lock's
  `acquiredAt`, the PID was reused and only that canonical lock can be recovered.
  A live owner with matching or uncertain identity, an inaccessible process,
  malformed lock, or unavailable identity remains protected. The GUI reports a
  lock conflict or manual-review requirement instead of showing an unexplained
  normal stop.

The database migration is
`20260811043509_add_codex_usage_recovery_observation.sql`. Both tables have RLS
enabled, no client-role grants or policies, and are intended for the service
role webhook only.
