# Chorus architecture

Updated 2 December 2026. This describes the current application. Earlier research/design notes are [archived](archive/architecture-v1.md).

## One repository, separate responsibilities

```mermaid
flowchart LR
    User[Browser] --> Web[Chorus Web: Next.js views]
    Web --> Proxy[Transport-only API proxy]
    Proxy --> API[Python API v2]
    CLI[Command line] --> API
    Nano[Nanoville: separate repository] --> API
    SDK[Shared client and UI in sdk/] -. generated copies .-> Web
    API --> Harness[Harness service]
    Harness --> Bench[Benchmark runtime]
    Harness --> Apps[App experiment runtime]
    Bench --> Provider[Provider router and usage ledger]
    Apps --> Provider
    Provider --> Models[Configured model providers]
    Bench --> DB[(SQLite records and snapshots)]
    Apps --> DB
    Apps --> Git[Local experiment Git repositories]
```

`chorus launch` supervises one Python API and one web process. Defaults remain 43187 and 43189. Nanoville is a separate API consumer on its own port and is not required. The web owns display and input; the engine owns models, prompts, permissions, execution, storage, usage and evaluation.

Under Compose, one app container supervises the production Next.js web process and one Python engine, with SQLite and experiment repositories in a persistent volume. The engine stays on container loopback. A separate controller serves previews on host loopback and receives control requests over a private Unix socket. Only the controller has the Docker daemon socket. [Container startup and volumes](running-chorus.md#start-with-docker-compose)

`chorus/harness/` is current execution code. `chorus/services/` also contains the older engine, and `/api/v1` remains readable for historical sessions; production legacy writes are disabled. Do not infer current behavior from old templates or catalogs.

## Run types

### App experiments

The web home page creates repository experiments with four app briefs and an **Other** option for a custom problem statement. There are ten roles, with six selected initially. The engine copies the bundled or explicitly configured frontend/backend starter into an isolated Git repository and assigns worktrees.

```mermaid
stateDiagram-v2
    [*] --> Plan
    Plan --> Build: all planners complete
    Build --> Judge: workers finish or fail; freeze evidence
    Judge --> Completed: validated report
    Judge --> JudgeFailed: incomplete or invalid review
    JudgeFailed --> Judge: retry frozen result
    Plan --> Interrupted: planning guard, pause or restart
    Build --> Interrupted: pause or restart
    Interrupted --> Plan: resume planning
    Interrupted --> Build: resume building
    Plan --> Killed: kill
    Build --> Killed: kill
    Judge --> Killed: kill
```

`SPEC.md` is authoritative shared planning/task state. Agents edit code in their assigned worktrees, create local PR records and merge reviewed contributions into the primary branch. These are local operations, not GitHub pull requests. Tool permissions depend on actor and phase. Git operations disable external hooks/configuration and validate paths/branch identity.

The final judge reads frozen evidence and code without running the application. New app experiments pin per-worker call and repeated-read limits for Plan. A planner that reaches either guard stops dispatching calls while other planners can finish. Chorus pauses the run if Plan ends with unfinished agents. Resume gives those agents a new bounded attempt and preserves the published plan. Operators can also pause during Plan or Build. [Planning guard configuration and saved-run compatibility](running-chorus.md#accounting-and-configuration)

**Run** and **Terminal** are user operations. The engine exports regular committed blobs from the selected `main` revision into a disposable container without Git metadata. The container shares neither the experiment checkout nor credentials. Its loopback network lets the frontend and backend communicate. The controller relays registered HTTP and WebSocket ports and exposes one short-lived, origin-bound terminal ticket at a time. Each forwarded port gets a distinct browser origin. The iframe wrapper uses same-origin browser history inside the preview and exchanges navigation messages with Chorus. Run logs and terminal I/O remain transient.

Custom runs snapshot the full user brief and publish a typed deliverable plan through the same SPEC lease. Build can write UTF-8 artifacts under `deliverables/`, in addition to the existing starter paths. The last planning completion locks the plan, and freeze checks its declared outputs against the committed `main` tree. Artifact downloads and the deliverable rubric use that same commit. Individual and collaboration scorecards retain their existing criteria. Custom runs use `experiment-v5-custom` and `experiment-v5-custom-deliverables`. Preset runs retain the `experiment-v4` runtime, saved-run recovery, and application rubric.

The **Generate** setup action calls the selected Agent model once and validates three to five profiles for the current brief. Chorus stores the profiles and generation usage in a setup record keyed to the brief. Launch snapshots only the selected profiles and includes the generation call in session usage. Generated teams use `experiment-v6-generated-team` and `experiment-v6-generated-personas`. Plan and Build receive the saved role guidance under the harness's phase instructions, and the brief still selects the rubric. Existing catalog-only runs keep their original prompts and version checks.

### Benchmarks

Five checked problems use a separate catalog of fifty personas and 2–50 selected agents. They are available through CLI/API and saved-session views.

```mermaid
stateDiagram-v2
    [*] --> Ready
    Ready --> Running: start
    Running --> Paused: pause or recoverable error
    Paused --> Running: resume saved budgets
    Running --> Frozen: finish, caps or stop
    Frozen --> Verification: deterministic answer checks
    Verification --> Review: optional final model judge
    Verification --> Completed: no judge
    Review --> Completed: report
    Review --> Paused: interrupted review
```

Workers run independently with per-agent turn/call/tool budgets. Board posts and accepted canvas edits commit independently. The shared canvas requires a fenced exclusive lease. A model judge cannot overrule the deterministic answer checker. Do not apply these benchmark turn limits to app experiments.

### DeepSWE repository benchmarks

The source launcher offers locally registered DeepSWE repository tasks. Each trial has a fresh Git workspace, a shared call limit and deadline, an integrated patch, and a binary verifier reward. New configurable runs use `deepswe-v15`. A numbered worker slot owns its worktree and binds a model, optional reasoning effort, and guidance mode. An empty-body session request uses the default task and fixed team (`deepswe-v15-fixed-team`).

V7 budgets planning separately for each worker within the trial's shared call ceiling. Recovery uses a compact SPEC and Board snapshot and preserves explicit completion as the gate to Build. If planning remains incomplete after recovery, the engine records the stop and grades frozen main. The admitted Plan counts persist across restarts.

During Build, workers can inspect their Git status and read a file at a merged main revision. Finishing requires a clean worktree and completed synchronization. The worker's current tip must be integrated or explicitly abandoned. Protected merges require confirmation for destructive file changes, and exact file restore uses a pinned Git blob. A reviewer can finish without contributing a patch. A worker that spends 12 consecutive calls rereading unchanged evidence or 32 calls without progress receives focused recovery guidance. Repeated finish rejections can trigger publication recovery sooner. Its recovery can use up to eight calls within the original trial ceilings. If the worker stalls, Chorus records the stop, waits for other workers to finish, and grades frozen main. Earlier trials keep their pinned solving behavior and historical patches remain available for verification retry. Resuming an older unfinished campaign requires its original engine and prompt versions.

Each trial starts with the pinned repository and public task statement. Solver context is confined to the current session. Grading begins after the submission is frozen. Version 4 included task-specific feedback during solving and should be identified separately in comparisons.

After solving, the engine freezes the submitted Git tree and patch digest. The Pier adapter replays the patch against the pinned base and checks the collected artifact against the submitted tree. A separate Docker verifier built from the upstream test files grades it. Submission errors and missing grades produce a retryable verification failure. Retry reads the original patch. New results can include a bounded verifier failure category and TypeScript diagnostic codes. The export contains no new raw verifier log excerpts.

The web launcher creates a campaign even for one trial. SQLite migration 5 adds its manifest, frozen rosters, version pins and trial slots. Each slot acquires its session ID in the same transaction that creates the session. The Python campaign service runs conditions in seeded repeat blocks, one trial at a time per campaign. Restart pauses unfinished campaigns for explicit resume. Reports recompute scores from accepted rewards, count ungraded slots separately and compare only matched repeats on compatible task and verifier pins. [DeepSWE setup and reproducibility guide](deep-swe-integration-plan.md)

## Data and live updates

Opted-in repository experiments pin a public check profile and use the `+public-checks-v1` execution and prompt suffix. A Build agent requests a configured check against a full `main` SHA. A disposable offline runner receives only committed regular files and returns bounded text and exit status. The `public_check` records associate a request and outcome with that commit and its author. A newer merge is unchecked until a worker asks for a check. Interruption settles outstanding requests as cancelled, and resuming requires a fresh agent request. Freeze records the latest outcomes for the submitted SHA. Campaign conditions record whether they used the capability and pin its profile. Saved sessions without the capability retain their original versions and recovery behavior. [Public check setup](running-chorus.md#enable-agent-requested-public-checks)

Pydantic models define contracts; `scripts/export_contracts.py` generates JSON Schema, OpenAPI and TypeScript and copies shared client/UI files into `web/`. `--check` detects drift without rewriting files. Nanoville export is explicit. Runtime client validation rejects unexpected response shapes, including errors defined in `chorus/error_codes.py`.

Each session has a current snapshot/revision and ordered durable records. Commands carry an ID and expected revision. Workers publish against cancellation generations; stale cancelled work cannot publish. SQLite writes are serialized within one process; run only one engine per database. Model calls stay outside database transactions.

The browser subscribes to server-sent snapshot events. Reconnection uses the latest revision; intermediate snapshots may be skipped. Separate record cursors retain the audit history. Closing a tab does not stop agents. Storage currently writes full revision snapshots and several views reread large record sets; measure before changing retention or optimizing.

Compose saves data in the project's `work` volume. A source installation defaults to `~/.local/share/chorus/`. The database and sibling `experiments/` directory together form saved work. Keep both outside Git along with real exports and test recordings.

## Visibility and measurement

Model keys remain in the engine. Author-only stated summaries, observer records and model context have separate visibility rules; provider-private reasoning is never requested or stored. App conversation/tool/request/output/summary records are hidden by the API during active runs and exposed after completion or kill. Judges read a frozen evidence boundary. Historical journals remain observer-only.

Every dispatched attempt is metered, including retries, failure, cancellation and judging. Keep reported/estimated costs and covered/unknown values distinct. Saved versions and problem/persona snapshots help interpret runs; live model calls are not guaranteed to reproduce byte for byte.

## Shared recovery and Build feedback

New app and custom runs pin `+plan-guard-v4`. DeepSWE v13 introduced the publication checkpoint, which remains active in v14. Plan recovery gives the worker the current SPEC revision and section-body syntax. A rejected edit can receive one correction opportunity. An accepted edit can be followed by explicit completion on the next provider response. A response without a tool call at this step gets one retry within the solving budget. All calls consume any configured solving budget. Completed peers keep their work, and rejected tool attempts retain their linked model-call IDs.

Build recovery uses the worker’s published actions and new evidence separately. A new recovery episode gets 60 seconds to make progress. Its deadline is saved with the worker and survives an interrupted run. Recovery operates with or without an overall call ceiling. On stop, Chorus preserves private changes and existing PRs. The run’s existing pause or grading policy still applies. The frozen submission includes the Git integration snapshot for new repository trials and app experiments.

An opted-in public check profile can set `feedbackOnMerge = true`. Chorus uses its existing approved offline commands after merges and at the last Build checkpoint. Check results apply to their exact committed revision and successful lookups reuse results for that revision. A failed final check offers the last publisher one revisit. The profile's command limits, time limits and isolation remain in force. The final evaluator keeps its independent evidence and reports the official result on the frozen submission.

Saved app runs with older Plan and Build guard versions retain their previous recovery policy. Supported older campaigns, including v13, resume and create their remaining trials with the saved engine and prompt versions. The v8 study snapshots retain read and frozen-verification retry support. Use the saved study environment to resume that study’s solving policy.

## Changes and recovery

Preserve engine/prompt version checks and historical readability. Execution changes need the relevant version bump and a documented recovery path. New starters apply only to new experiments; existing workspaces are not replaced. Starter import hardening does not change an existing run's scheduler or prompts.

Use [AGENTS.md](../AGENTS.md) for invariants, [CONTRIBUTING.md](../CONTRIBUTING.md) for extension recipes, [SECURITY.md](../SECURITY.md) for trust boundaries, and [running Chorus](running-chorus.md) for configuration and backup.

New Git-backed runs give workers a bounded literal workspace search and revision-checked text replacements. Both use the assigned worktree. Targeted edits require a unique span and the revision returned by a file read. File changes are saved atomically. During Build recovery, the tool list follows the current worktree and PR state. A worker can report a blocker, and existing commit, merge, and destructive-change protections continue to apply. The focused recovery budget allows four workspace or PR inspection responses per recovery episode. Chorus keeps recent source excerpts and search results available after the inspection allowance is used, and persists the allowance with the existing deadline. Saved v9 through v12 repository trials and older app runs retain their pinned recovery tools and prompts. After two recoveries without a merge, the next recovery keeps its deadline through private writes and commits until a merge, finish or an explicit blocker. The checkpoint remains scoped to that worker. An abandoned repository branch tip offers repair or truthful finish actions before the worker can submit another PR.

DeepSWE v14 and new app runs with `+review-handoff-v1` give stalled planners a bounded retry focused on saving an edit, completing Plan, or reporting a specific blocker. Build recovery with unpublished work starts at the next actionable Git step. Saved runs retain their original recovery policy. New DeepSWE runs also check the persisted wall-clock deadline when admitting calls, accepting results, and merging. When the deadline expires, verification uses the last eligible `main`. A TypeScript merge check reports removed named exports still imported by local callers and invokes the existing protected PR confirmation flow.

A configurable DeepSWE slot can review one file on the starting revision. The slot specifies the recipient, path, and question. The model submits only a finding, and Chorus attaches the exact commit, path, and recipient. The provider request includes a bounded batch of unread directed posts that arrived before dispatch. Its record stores the IDs actually included. A late structured review can reopen a finished builder once, within a six-call allowance and the existing run limits. The freeze audit records directed posts still awaiting delivery. Preset apps with both engineering owners check late dependency merges on current `main` and give the reopened owner a focused finish turn once the workflow passes and its worktree is clean.

DeepSWE v15 (`deepswe-v15` and `deepswe-v15-fixed-team`) introduces Tier 1 solver ergonomics while keeping saved `deepswe-v7` through `deepswe-v14` sessions and campaigns resumable on their pinned versions. V15 uses real token-counted 64K history windows across cloud providers (preserving recent exchanges within a 128K cloud ceiling), places mutable status, remaining solving time, and handoff context in ephemeral trailing user turns after append-only conversation history, exposes optional per-condition and per-slot `reasoningEffort` (mapping DeepSeek `medium` to `low` with `thinking: true` on Jarvis Labs and scaling output allowances up to 32K tokens with an empty-output recovery cue), enables parallel tool calls and transient HTTP retries, pauses untouched Build sessions cleanly on unrecovered provider failure, adds line-range `workspace_read`, regex/case-insensitive per-file-capped `workspace_search`, CRLF-safe 64 KiB `workspace_edit`, `git_diff`, flexible `workspace_restore` revisions, clean non-conflicting `pr_merge` synchronization, a four-minute pre-deadline publication warning when unpublished edits exist, completeness-first DeepSWE prompts with a one-time partial-finish guard, and retained Build history across recovery and pre-submit/review revisits.

New app and custom runs pin `+judge-citations-v3`. The judge keeps canonical frozen evidence anchors available throughout the attempt and ends inspection after two responses with repeated evidence. Report finalization offers a structured submission tool, validates it through the same report contract and allows a citation replacement and one complete rewrite. If citations still fail, Chorus removes unresolved references from a valid draft and marks a numeric score that loses all its references as not assessable. Results and the assessment record disclose the repair. Every remaining reference still resolves within frozen evidence before Chorus accepts the report. Saved v1 and v2 judges keep their pinned finalization. New app Build recovery can offer an explicit finish after approved checks pass on merged main, while preserving open checklist items and requiring the worker to finish.
