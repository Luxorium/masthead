# Masthead wiki

This wiki describes 0.3.0-beta.2. The [release overview](../plans/0.3.0/README.md) links to the design notes.
For 0.2.0, see the [stable wiki](https://github.com/Luxorium/masthead/tree/v0.2.0/docs/wiki).

Masthead runs a team of AI agents for you through a local browser or terminal client. It runs on your own computer (Linux, macOS 13 or newer, Windows 10 1809 or newer and 11; see [Platforms](Platforms.md)), serves a page at `http://127.0.0.1:7717` (`DEFAULT_PORT` in `server/paths.ts`) and drives the **agent programs already installed and signed in there**. Masthead never asks for, stores or handles a login: every agent uses whatever sign-in its program already has.

The agent programs are called **backends** (`server/backends/registry.ts`, see [Backend interface](Backend-Interface.md)):

- **Claude Code**, driven through the Claude Agent SDK, one process per running agent ([Claude backend](Source-Backend-Claude.md)).
- **Codex**, where it is installed and usable, driven through one shared `codex app-server` process with one thread per agent ([Codex backend](Source-Backend-Codex.md)). `codex app-server` is marked experimental by Codex itself.
- A scripted **fake** backend for tests and CI only. The page can never choose it; it needs `MASTHEAD_BACKEND=fake` together with `MASTHEAD_ALLOW_FAKE=1` ([Fake backend](Source-Backend-Fake.md)).

`BackendRegistry.detectAll()` looks for each backend at start-up and on demand, and reads the models of the usable ones.

You talk to one **lead** agent. Which agents it may start is set by a **team profile**: an ordered list of 1 to 5 tiers (`MAX_TIERS` in `shared/protocol.ts`), each naming a backend, a model, an effort ceiling and how many agents of that tier may run at once. Tier *i* may start only tier *i*+1, and the last tier starts nobody. The built-in **Claude** profile (`claudeProfile()` in `server/settings/settings.ts`) is Fable 5.2 (lead) → Opus 5.5 → Sonnet 5.5 → Haiku 5.5. When Codex is usable, the registry also builds a **Codex** profile from the installed Codex's model list (`codexProfile()`). The person can edit profiles and choose a different program for each level. Existing agents keep their program. [Team profiles and settings](Team-Profiles-and-Settings.md)

Agents are named in the order they start, from the radio spelling alphabet: the lead is **Alpha**, then Bravo, Charlie, and so on. Each agent also carries a short **title** describing its job. Agents message each other by name, and a finished agent sends a **report** to the agent that started it. Every agent starts at low **thinking effort**; the lead may raise its own, any other agent must ask the agent that started it ([Thinking effort](Thinking-Effort.md)).

The page can also be opened from your phone or another computer on your own Tailscale network, once you switch remote access on and approve that device on this computer ([Remote access](Remote-Access.md), [Using Masthead from your phone](Using-Masthead-From-Your-Phone.md)).

**Is it safe?** The page listens only on this computer and needs a secret that only your account can read. Other devices come in only through your own Tailscale, after you approve each one with a matching code, and each device has a role that limits what it can do. How agents are kept in hand is on [Safety model](Safety-Model.md); who can reach Masthead, and what it does not protect against, is on [Security model](Security-Model.md#in-short-how-masthead-stays-safe).

Use the [guide](../guide/README.md) for everyday tasks, including
[installing](../guide/installing.md) and [updating](../guide/updating-and-your-data.md).
The [terminal client](Source-Terminal.md) connects to the same service and uses the same team rules.
For beta features, start with [mixed teams](Team-Profiles-and-Settings.md),
[persistent question cards](Permissions-and-Questions.md), [chat search and export](../guide/finding-copying-and-shortcuts.md),
[tool details](Source-Web-Components.md), [folder startup reviews](Folder-Startup-Review.md),
and [Linux process scopes](Platforms.md#agents-programs-in-their-own-groups).

## The whole picture

```mermaid
flowchart LR
  subgraph Devices["Browser tabs"]
    LOCAL["Page on this computer<br/>web/src (Svelte 5)<br/>store.svelte.ts"]
    PHONE["Page on a phone<br/>(same page, over Tailscale)"]
  end
  TS["tailscaled<br/>tailscale serve (HTTPS)"]
  subgraph Server["Masthead server (Node, server/)"]
    subgraph transport["transport/"]
      HTTP["http.ts — local listener<br/>page, /ws, /blob"]
      REM["remote.ts — private listener"]
    end
    REMOTE["remote/<br/>access · authorise · registry · tailscale"]
    subgraph app["app/"]
      APP["app.ts — App<br/>composition root"]
      HUB["clients.ts — Hub<br/>tabs, versions, subscriptions"]
    end
    subgraph core["core/"]
      CONV["conversation.ts<br/>shell: apply / exec"]
      MACH["machine.ts<br/>pure step()"]
      SCHED["scheduler.ts<br/>slots per tier"]
      TOOLS["tools.ts · prompts.ts"]
    end
    AGENT["runtime/agent.ts — Agent"]
    subgraph backends["backends/"]
      SEAM{{"types.ts seam"}}
      REG["registry.ts"]
      CB["claude/"]
      XB["codex/"]
      FB["fake/ (tests)"]
    end
    SET["settings/settings.ts"]
    STORE["storage/<br/>store · transcript · blobs · images · migrate · atomic"]
    SVC["service/ · doctor.ts · cli.ts · main.ts · paths.ts"]
  end
  SH["shared/<br/>protocol.ts · protocol-v2.ts · toolline.ts"]
  CC["Claude Code processes"]
  CX["codex app-server"]
  DISK[("config folder<br/>data folder")]

  LOCAL <-- "JSON over WebSocket" --> HTTP
  TTY["Terminal chat"] <-- "JSON over WebSocket" --> HTTP
  PHONE --> TS --> REM
  REM -- "whois / device check" --> REMOTE
  REM --> HTTP
  HTTP --> APP
  APP <--> HUB
  APP --> CONV
  CONV -- events --> MACH
  MACH -- effects --> CONV
  CONV --> SCHED
  CONV --> TOOLS
  CONV <--> AGENT
  AGENT <--> SEAM
  REG --> SEAM
  SEAM <--> CB --> CC
  SEAM <--> XB --> CX
  SEAM <--> FB
  APP --> SET --> DISK
  APP --> STORE --> DISK
  SH -. "imported by both" .- LOCAL
  SH -. "imported by both" .- APP
```

The browser is only a view. All state lives in the server process, and closing a tab stops nothing. Every change to an agent's life cycle goes through the pure state machine in `server/core/machine.ts`, driven by the `Conversation` shell in `server/core/conversation.ts`. The folders and seams are explained on [Architecture](Architecture.md) and the machine on [State machine](State-Machine.md).

## Map of this wiki

Start with **[Architecture](Architecture.md)**, then **[State machine](State-Machine.md)**, **[Team rules](Team-Rules.md)** and **[Team profiles and settings](Team-Profiles-and-Settings.md)**. The full grouped list of pages is on the **[Index](Index.md)**. To find the page that explains a given source file, use the **[Code coverage map](Code-Coverage-Map.md)**.

- **Concepts:** [Architecture](Architecture.md) · [State machine](State-Machine.md) · [Agent life cycle](Agent-Life-Cycle.md) · [Team rules](Team-Rules.md) · [Compact team](Compact-Team.md) · [Team profiles and settings](Team-Profiles-and-Settings.md) · [Slot scheduling](Slot-Scheduling.md) · [Thinking effort](Thinking-Effort.md) · [Permissions and questions](Permissions-and-Questions.md) · [Backend interface](Backend-Interface.md) · [Glossary](Glossary.md)
- **Interfaces and operation:** [Browser/server protocol](Browser-Server-Protocol.md) · [Configuration and settings](Configuration-and-Settings.md) · [Command-line launcher](Command-Line-Launcher.md) · [Storage on disk](Storage-on-Disk.md) · [Platforms](Platforms.md) · [Remote access](Remote-Access.md) · [Using Masthead from your phone](Using-Masthead-From-Your-Phone.md) · [Building, testing and installing](Building-Testing-Installing.md) · [Live tests](Live-Tests.md) · [Project documents](Project-Documents.md)
- **Server source:** [core/conversation.ts](Source-Core-Conversation.md) · [core/machine.ts](Source-Core-Machine.md) · [core/scheduler.ts](Source-Core-Scheduler.md) · [core/prompts.ts](Source-Core-Prompts.md) · [core/tools.ts](Source-Core-Tools.md) · [runtime/agent.ts](Source-Runtime.md) · [Claude backend](Source-Backend-Claude.md) · [Codex backend](Source-Backend-Codex.md) · [Fake backend](Source-Backend-Fake.md) · [app/app.ts](Source-App.md) · [app/clients.ts](Source-Clients.md) · [transport/http.ts](Source-Http.md) · [transport/auth.ts](Source-Transport-Auth.md) · [transport/remote.ts](Source-Transport-Remote.md) · [remote/access.ts](Source-Remote-Access.md) · [remote/registry.ts](Source-Remote-Registry.md) · [remote/tailscale.ts](Source-Remote-Tailscale.md) · [settings](Source-Settings.md) · [paths.ts](Source-Paths.md) · [storage](Source-Storage.md) · [storage format](Source-Storage-Format.md) · [pictures](Source-Blobs.md) · [main.ts](Source-Main.md) · [cli.ts](Source-Cli.md) · [doctor.ts](Source-Doctor.md) · [service](Source-Service.md) · [Install scripts](Source-Install-Scripts.md) · [Build configuration](Source-Build-Config.md) · [CI](Source-CI.md)
- **Shared and web source:** [shared/protocol.ts](Source-Shared-Protocol.md) · [shared/toolline.ts](Source-Shared-Toolline.md) · [Web front end](Source-Web-Front-End.md) · [Web store](Source-Web-Store.md) · [Web components](Source-Web-Components.md) · [Web styles](Source-Web-Styles.md)
- **Walkthroughs:** [Sending a message](Walkthrough-Sending-a-Message.md) · [An agent starting another](Walkthrough-Starting-an-Agent.md) · [A report coming back](Walkthrough-Report-Coming-Back.md) · [An effort request](Walkthrough-Effort-Request.md) · [Stopping an agent](Walkthrough-Stopping-an-Agent.md) · [Restarting with saved conversations](Walkthrough-Restarting-the-App.md)
- **Tests:** [Tests](Source-Tests.md) · [Live tests](Live-Tests.md)

## Security and safety

Masthead's agents can run commands and change files as you, so two pages cover how it is kept in hand:

- **[Security model](Security-Model.md)**: who can reach the server. Two listeners: the local one on `127.0.0.1` (Host and Origin checks, the local secret, response headers, input checks, private file modes) and the private remote listener that only your own `tailscale serve` reaches, where every request is checked against Tailscale's `whois` and the approved-device registry. Ends with what it does not defend against.
- **[Safety model](Safety-Model.md)**: how the agents are kept bounded, visible and stoppable: tiers, the state machine's guarantees, backend tools that are switched off, approvals and permission modes, stopping, effort, limits, safe rendering, credentials, and what it does not protect against.
- **[Permissions and questions](Permissions-and-Questions.md)**: the approval cards, permission modes and the lead's questions, for both backends.
- **[Remote access](Remote-Access.md)**: the switch, pairing codes, device roles and tokens.

## Known limitations

- Any program running under your account can read Masthead's local secret. An approved device with the full-control role can act in Masthead as you can. [Security model](Security-Model.md#what-this-does-not-protect-against)
- The 0.2.0 release was tried on Linux and Windows 11. An earlier remote-access check used a real tailnet with a Linux host, an Android phone and a Windows device. macOS coverage comes from CI. See the plan for remaining real-machine checks. [Platforms](Platforms.md#what-ci-proves-and-what-needs-a-real-machine) · [Remote access](Remote-Access.md)
- Codex's app-server is experimental. Masthead uses the protocol types from Codex CLI 0.172.0. Its own sub-agent tools must be disabled for Masthead's tier rules. Effort changes apply from the next turn, and Codex does not report background command completion. [Codex backend](Source-Backend-Codex.md)
- Process scopes require a Linux systemd user service on cgroup v2. Codex gets a single scope for its shared app-server, so per-agent memory limits and retaining an agent's programs on restart apply to Claude Code. A whole-machine out-of-memory event and a real provider usage-limit pause remain open checks. [Platforms](Platforms.md#agents-programs-in-their-own-groups) · [Agent life cycle](Agent-Life-Cycle.md)
- A team can limit concurrent helpers and helper run time. There is no spend cap. Lowering a tier limit affects future starts. [Slot scheduling](Slot-Scheduling.md) · [Safety model](Safety-Model.md)
- Keep-awake prevents idle sleep only. Closing the lid or choosing Sleep can still suspend the machine. [Keeping the computer awake](../guide/keeping-awake.md)
- See the account notice for subscription considerations and the relevant terms. [Your account, API keys and the terms](../guide/accounts-and-terms.md)
- **Codex has a `wait` and a sleep of its own.** Checked live with Codex 0.172.0: its own top-level `wait` tool (for exec cells) hides a team tool of the same name ("failed to parse function arguments: missing field cell_id"), which is why Masthead's wait tool is called `wait_for_news`. Codex also has an interruptible `clock.sleep` that ends early when new input arrives; Masthead does not see it, so an agent sleeping there shows as working, is not parked, and its run clock runs ([Codex backend](Source-Backend-Codex.md)).

- Helpers waiting on a background command keep their working place. The parent gets a reminder at ten minutes, and the helper waits for the command by default. [Slot scheduling](Slot-Scheduling.md#parking) · [Team rules](Team-Rules.md#background-commands)

## How to read this wiki

Pages name source files from the repository root, such as `server/core/machine.ts`. Function names
are more reliable than line numbers, which move. Pages distinguish code inspection from test or
live-run evidence when they report verification.

Related pages: [Index](Index.md) · [Architecture](Architecture.md) · [Glossary](Glossary.md) · [Code coverage map](Code-Coverage-Map.md)
