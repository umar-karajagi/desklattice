# DeskLattice

DeskLattice is an independent, AI-assisted source fork of [Asterism](https://github.com/d3ara1n/asterism) v2.2.0, pinned to commit `20170708384bbe2cc426e2051a8af0da2c13849d`. It keeps the upstream MIT license and copyright (Chien Zhang). It is not an official Asterism or OpenSky release, and no affiliation is claimed.

## What this candidate adds

- A Windows-only, owner-supervised Desktop panel and window-target resources. The owner selects an exact eligible window; observation is separate from guarded input. Native UI Automation, target-scoped capture verification, click/type/scroll and a visible Stop latch are implemented in Rust plus TypeScript. Password fields, elevated/unknown-integrity windows and unverified focus/hit targets are denied.
- Opt-in Browser status-only agent roles with exact allowed origins; no DOM, cookies, storage, logs, arbitrary navigation or input is exposed in that mode. Independent per-card browser profiles and bounded profile clearing separate browser storage.
- Narrow linked-resource inspection marker compatibility, canonical JSON argument validation, Windows path/junction handling, and local runtime fixes.
- Explicit Google Gemini API-key preset (optional, not subscription login; no credentials bundled, no default provider, pay-as-you-go usage can cost money).
- Inherited ChatGPT and Hugging Face OAuth subscription sign-in is excluded; this fork has no independently authorized OAuth client registration. Supply your own supported API key only; no subscription entitlement is promised.
- Separate DeskLattice app identity, data directory and original icon. Crash/feedback telemetry and updater disabled, no public release automation.

This public candidate deliberately omits personal project modules, portal automation, application submission, recruiter email, private profiles, credentials/cookies, private provider/ACP setup, and local job runner paths. Generic upstream timers, agents, canvas, terminal and other upstream functionality are retained; **they are not an operating-system sandbox.** The owner must understand that generic shell/MCP tools run with their own user privileges. No portal submission or mass-application connector is present.

## Example: build a job-research workspace

This walkthrough uses **fictional job data** and the generic canvas resources retained from upstream. It is an illustrative setup, not a built-in job connector, a screenshot of a live DeskLattice run, or evidence of a submitted application.

### 1. Plan the workflow

```mermaid
flowchart LR
  T["Timer / manual start"] --> A["Job research agent"]
  N["Synthetic lead note"] --> A
  P["Candidate criteria note"] --> A
  A --> F{"Match criteria?"}
  F -- "Yes" --> Q["Review queue"]
  F -- "Missing facts" --> H["Needs information"]
  F -- "No" --> S["Skip"]
  Q --> R["Owner reviews and decides"]
  H --> R
  R --> L["Record verified outcome"]
```

The arrows above show the intended review process. They are not an executable DAG. The user controls the resources granted to the agent and must verify every real outcome.

### 2. Arrange the canvas

```mermaid
flowchart TB
  subgraph Canvas["DeskLattice canvas - example"]
    direction LR
    Lead["Note: Example job lead"]
    Criteria["Note: Matching criteria"]
    Timer["Timer: optional check-in"]
    Agent["Agent: Job Research"]
    Queue["Todo list: Review queue"]
    Lead -->|"linked resource"| Agent
    Criteria -->|"linked resource"| Agent
    Queue -->|"linked resource"| Agent
    Agent -->|"authorized timer link"| Timer
  end
  Owner["Owner"] -->|"review results"| Queue
  Owner -->|"run / stop"| Agent
```

Resource links make the selected resources visible and usable according to the agent's role. Links do not automatically run a workflow, grant unrelated account access, or create an OS sandbox. The timer is optional and delivers an event, not a guaranteed submission.

1. In a new, isolated workspace, create a general agent named **Job Research**. Configure a supported model with your own credentials; no credentials are supplied.
2. Add two Note resources: **Example job lead** and **Matching criteria**. Paste the fictional data below.
3. Add a **Todo List** named **Review queue**. Link only those three resources to the agent. Do not link signed-in browsers, terminals, private folders or other sensitive resources for this example.
4. Send the sample prompt below to run the review manually. Optionally add a Timer resource and authorize the agent's access to it for a reminder to revisit the queue. Verify the timer event and result; do not assume that a timer triggers external actions.
5. Inspect the agent history and queue. Stop if it attempts to access an unrelated account or submit anything.

### 3. Try it with synthetic input

**Example job lead** (fictional, not a real vacancy):

| Field | Value |
| --- | --- |
| Employer | Example Parcel Analytics |
| Role | Data Engineer |
| Experience | 2–4 years |
| Skills | SQL, Python, Spark, ETL |
| External application URL | None — sample only |

**Matching criteria:** SQL and Python; 3 years of experience; Spark exposure; no claims about missing skills or work authorization.

**Agent prompt:**

> Review the linked fictional job lead against the matching criteria. Record one item in the review queue with the role, supported matches, missing facts and a recommended next step. Use only linked notes. Do not browse, send messages, upload files, or apply for jobs. Label all data as synthetic.

Expected illustrative result:

| Lead | Review state | Next step |
| --- | --- | --- |
| Example Parcel Analytics | Review required | Check real requirements and eligibility before deciding whether to apply |

When adapting this example to real research, use current official job listings, factual applicant information, and supported application routes. Keep personal details in a private workspace, prevent duplicate submissions, and count an application only after a genuine receipt. DeskLattice's public source does **not** include a signed-in job portal, automatic application connector, recruiter email sender or private résumé data.

## Build (Windows x64 source)

Prerequisites: compatible Node (see package.json), npm, Rust x86_64-pc-windows-msvc, Visual Studio Build Tools with C++/SDK. Run `scripts\build-desklattice-windows.cmd` from the x64 Visual Studio Developer Command Prompt. It compiles/tests the native addon, installs dependencies, typechecks and tests, then builds the unsigned installer locally. No publishing. Use a new test profile; never import another application's data.

The existing private fork passed focused unit tests and live synthetic native Windows fixture checks before this independently sanitized rebrand. This candidate requires fresh build and smoke verification; see `RELEASE-REVIEW.md` for actual evidence and nonclaims. No prebuilt binaries are distributed.

## Provenance

Upstream [Asterism MIT license](https://github.com/d3ara1n/asterism/blob/20170708384bbe2cc426e2051a8af0da2c13849d/LICENSE) and [OpenSky MIT](https://github.com/saadkamal/opensky/blob/65e19fb570ce337893e7d5ca12ae90f163041f40/LICENSE) (referenced for Windows-control design) are retained in LICENSE/THIRD_PARTY_NOTICES.md. New source is AI-assisted; claims about test results are separately qualified. Upstream package namespaces and SDK conventions are kept internally for compatibility; they are not DeskLattice publication targets. Upstream developer information and repository links are attribution only.

See LICENSE, THIRD_PARTY_NOTICES.md and RELEASE-REVIEW.md for dependency/asset considerations. The fork's own source is MIT; dependencies have their own licenses.
