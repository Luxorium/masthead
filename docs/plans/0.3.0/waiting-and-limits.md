# 0.3.0: waiting and limits

Branch `work/limits`. Evidence: the real-use review of 0.2.1-beta.1 (task folder
`research/real-use.md`), items 3 (polling part), 5, 6 and 8 of its final list. This page is the design
written before the code; where the code ends up different, the wiki pages say what the code does.

## 1. A way to wait that is not `sleep`

**Problem.** A lead made 479 shell calls in 22 h, 245 with `sleep` (79 min, longest 560 s). While an
agent is inside a shell call, nothing reaches it: Claude Code hands a queued message to the model only
at its next request, after the tool returns. The person waited a median 133 s (at most 540 s) for a
first reply, against 6–14 s elsewhere. Agents sleep because nothing better exists to wait for a helper's
report, a background command, a web page or a time.

**The tool.** `wait` (every agent, both backends):

- input `seconds` (integer, 1 to `WAIT_MAX_SECONDS` = 900);
- returns early, saying why, when: a message or report is delivered to this agent; the person writes to
  it; one of its own background commands ends (only where the backend reports background commands:
  Claude Code's `system/background_tasks_changed`; Codex reports none, so not there);
- returns at once if something was delivered after the agent's previous step began (a message that came
  in while the model was writing the `wait` call has not been read yet);
- a second `wait` while one is pending, or a wait cancelled by the end of the turn, the process or the
  agent, returns at once;
- what it returns: `A report from "charlie" arrived.` / `A message from "charlie" arrived.` / `The
  person wrote to you.` / `A background command ended.` / `Waited 300 s; nothing arrived.` The message
  itself reaches the model in the same step: Claude Code and Codex both take a message during a turn
  (`midTurnDelivery`; Claude Code adds it to its next request, Codex through `turn/steer`).
- The tool description carries the one sentence the agents need ("Use instead of sleep …"); nothing is
  added to the system prompt.

**900 s maximum.** Long enough for a build, a deploy or a page to come back; short enough that an agent
that forgot what it waits for looks again. Claude Code bounds in-process MCP tool calls only by
`MCP_TOOL_TIMEOUT` (unbounded by default, sdk.d.ts `createSdkMcpServer`): Masthead's server sets its own
`timeout` above the maximum so a person's `MCP_TOOL_TIMEOUT` cannot cut a wait short. Codex's limit on a
dynamic tool call is not documented in its protocol types: checked by a live run before relying on it.

**State.** Like an open approval card: the agent is in a turn, so its phase stays `running`, and a new
counter `holds.waits` (not a hold that keeps it from finishing) stops the run clock, so time spent waiting
does not count toward the run-time limit, just as waiting for helpers does not. `waitReason()` gains
`wait`. Keep-awake is unchanged: the conversation is working (the agent is live), so the computer stays
awake, as it does while helpers work.

**What the page shows.** `AgentInfo.waitUntil` (ms since 1970, optional, never stored meaningfully:
cleared on restore). The status line and the team row read "Waiting for 2 helpers · until 14:05" (helpers
from the live children it sees), else "Waiting · until 14:05", with the waiting dot, not the working one.
`list_agents` shows `waiting (wait tool) until 14:05`.

**A person's message during a long shell call.** Checked: the Agent SDK (0.3.332) has
`Query.backgroundTasks(toolUseId)`, which moves one running foreground Bash command into the background
(as Ctrl+B in Claude Code): the command keeps running, the tool returns "running in the background", the
turn goes on and the model reads the queued message at its next request; Claude Code sends a
notification when the command ends. Nothing is killed, so this is safe. Masthead does it only for the
person's own message, only for a shell call (`Bash`, `PowerShell`) that has run for at least 10 s, only on
Claude Code (a backend without the method does nothing). A Claude Code that does not support it, or has
background tasks switched off, throws: ignored, the message waits as before. Verified by a live run before
it ships. Codex has no such call (its long commands already yield by themselves), so nothing changes there.

## 2. Messages between agents: a loop guard instead of 1,000

**Problem.** A 155-agent chat hit `MAX_AGENT_MESSAGES` (1,000) after 39 min; 116 messages were refused
over 38 min; only the agents were told; the person pressed Stop.

**Guard** (`server/core/guard.ts`, pure, clock injected):

- **Loop:** more than `messageLoopLimit` messages (default 100) between the same two agents, either way,
  within 10 minutes. Trips for that pair only, and stays tripped until the person allows more: a loop does
  not end by itself.
- **Rate:** more than `messageRateLimit` messages between agents (default 200) in the whole chat within one
  minute. A throttle: messages over the budget are refused until the minute rolls on; the person is told
  once per trip.
- 0 switches either off. Reports are never counted or refused (they are how work ends). An effort request
  to a parent counts as a message, as today.
- **The person:** a card in the lead's chat, in plain words ("Bravo and charlie sent each other 41 messages
  in 10 minutes, which looks like a loop, so Masthead stopped passing them on." / "Agents in this chat sent
  more than 120 messages in a minute …"), with how many were held back and an **Allow more** button. Allow
  more clears the trip and doubles that limit for this chat. Shown again on a new trip.
- **The agent refused:** `Error: Masthead stopped passing messages between "bravo" and "charlie": 41 in 10
  minutes looks like a loop. Do not send it again; put what you need in your report, or end your turn. The
  person was asked whether to allow more.` (rate: "… wait a minute or end your turn …").
- **Survives a restart:** the trip, the count held back and the chat's allowances are in
  `meta.messageGuard` (optional, saved with the conversation). The rolling windows are in memory: a restart
  starts them afresh. The old `agentMessages` counter is kept and still counted, never enforced.
- Settings `messageRateLimit`, `messageLoopLimit`: optional fields, filled on load; settings format stays
  2; a test loads a 0.2.1 settings file.
- **Why these defaults** (real use of 0.2.1-beta.1, 13 recorded chats on three machines; counts only:
  `send_message` plus effort requests, reports not counted, sliding windows): the busiest pair of agents
  sent each other 40 messages in 10 minutes (one 155-agent chat doing real work; its next pairs 33, 28,
  27, 22; every other chat's busiest pair 15 or fewer; 5 pairs above 20, none above 40). The busiest chat
  sent 78 messages in one minute (the same chat; its median minute 26, its 99th percentile 69; every other
  chat 38 or fewer). A steady 13-agent run over 22.5 hours peaked at 18 a minute and 10 per pair in
  10 minutes. The defaults are over twice the highest seen: 100 per pair in 10 minutes, 200 per chat a
  minute.

## 3. Background commands: never ended for waiting

**Today (0.2.1).** A helper that has ended its turn and waits only on its own background commands is
finished after 10 minutes (`BACKGROUND_WAIT_MS`) with "A background command was still running when Masthead
closed this agent." `Agent.end('done')` then closes the process at once (`kill` because background work
runs): what happens to the command itself is measured, not assumed (section 6).

**Change.**

- Setting `backgroundWaitMinutes` (optional, default 0 = no limit, up to 1440). At 0 nothing is ended for
  waiting on a background command; a value restores the old behaviour after that many minutes.
- The helper keeps its process and its working place: Claude Code wakes it by itself when the command ends
  (a turn Masthead cannot hold back), so it cannot give its place up (section 4).
- The one that started it is told, as a message it reads (not only a line on the page): after 10 minutes,
  then every 60 minutes while it lasts: `"bravo" ended its turn, but a background command it started is
  still running (25m so far). Its report comes when the command ends; stop it with stop_agent if you do
  not need it.` Only while that agent can receive a report (the lead, or live). The line on the page that
  says so at once stays, without "(at most 10 minutes)".
- A report is still sent exactly once: when the command ends, the turn Claude Code starts by itself
  carries the earlier text (0.2.1 rule, unchanged), or the helper is finished by `BackgroundIdle`.

## 4. The queue

### (a) Seeing it

The Team panel gets a **Waiting for a place** section above the outline when agents are queued: per
level, the agents queued in this chat (name, title, how long), "N more in other chats", "M of L working
across all chats", and the level's limit with − / + right there (the same control as the levels editor,
not only in Advanced). Phone: the section stacks, 44 px targets. Screen reader: a labelled region, a list,
counts in words, the limit an `output` with `aria-live="polite"`.

Data: a new page message `slots` (to every tab, at most every 250 ms, only when changed):
`{ t: 'slots', tiers: [{ tier, limit, working, queued }], queue: [{ convId, agentId, tier, since }] }`,
from the scheduler (app-wide), because places are shared by every chat and the page alone only sees its
own chat. A page that does not know the message ignores it; protocol version unchanged.

### (b) Giving the place back while waiting

**Today.** An agent that is `waiting` keeps its slot (`scheduler.ts`, class comment: "an agent that is
waiting for agents it started keeps its slot"). VM A: two Sonnets waiting on their own Haikus held 2 of
4 Sonnet places while 8 Sonnets queued.

**Design: parking.**

- An agent is **parked** when it is not the lead and is waiting with nothing it could start by itself:
  between turns, held only by its helpers and/or an answer it waits for (no background work, no usage
  pause, nothing unanswered), or inside `wait` with no background work. Parking gives its working place
  back (`Scheduler.park`): `running(tier)` drops, the next queued agent starts. The process stays.
- It needs its place again before it can do anything: every delivery goes through `Agent.deliver()`,
  which, for a parked agent, puts the message in its backlog and asks for the place back
  (`acquire(…, { resume: true })`); the message is sent when the place is granted. Shown as `queued`
  meanwhile. Inside `wait`, the tool asks for the place back before it returns. So an agent is only ever
  held at a point where it is already stopped (between turns, or inside a blocking tool call), never
  mid-thought.
- **Who goes first:** an agent asking for its place back goes ahead of agents that have never started,
  in the order it first got a place. Otherwise a parent with a fresh report could wait behind the very
  helpers it asked for.
- **Bounded processes:** at most as many parked agents per level as the level's limit; beyond that an
  agent waits holding its place, as today. A level so never has more than twice its limit of processes.
- **Never parked:** the lead (its level is unlimited); an agent with background work (Claude Code starts a
  turn by itself when the command ends, which Masthead cannot hold back); a paused agent (its pause already
  gave the place back); an agent with an approval card open (short, and the person is there).
- **Starvation:** nothing waits on a place held by an agent that is waiting: working agents always end
  their turn (finish, park, or the run-time limit). Agents that never started can wait behind agents
  asking for their place back; these are at most the level's limit, and each works one turn before it
  parks again or ends.
- **Counts stay true:** "working" means holding a place, everywhere: `Scheduler.running()`, the Team panel
  (`AgentInfo.parked` marks a waiting agent without a place), `slots`, and a line at the top of
  `list_agents` for the levels the viewer can start: `Places: Sonnet 3 of 4 working, 2 queued (all chats).`
- **Restart:** parking is memory only; after a restart nothing runs anyway.
- **A stop while it asks for its place back** cancels the request (`Agent.end()` already cancels a queued
  request) and drops the backlog, as for any queued agent.

**If it cannot be made safe in this release:** (a) ships on its own, and this section says why.

## 5. Settings added (all optional, filled on load, format stays 2)

| Setting | Default | Range |
|---|---|---|
| `backgroundWaitMinutes` | 0 (no limit) | 0–1440 |
| `messageRateLimit` | 200 per minute per chat | 0 (off)–10,000 |
| `messageLoopLimit` | 100 between two agents in 10 min | 0 (off)–10,000 |
| `parkWhileWaiting` | on | on / off |

## 6. Measured (2026-11-28, this machine)

- **A blocking team-tool call of 900 s returns normally on both programs.** Claude Code 2.1.332 (Agent
  SDK 0.3.332, in-process MCP server with Masthead's `timeout` of 20 minutes): the call started at 2.1 s,
  returned at 902.2 s, the turn ended normally. Codex 0.172.0 (`dynamicTools`, no timeout of Masthead's):
  started at 3.8 s, returned at 903.9 s, the turn ended normally. So `seconds` is capped at 900 for both;
  no program needs a lower cap.
- **Claude Code 2.1.332 blocks a foreground `sleep 30` itself** ("Blocked: sleep 30 followed by … use
  Monitor with an until-loop … or run_in_background"). Older versions (the real-use VM) did not. `wait`
  still matters there for reports, messages and set times, and on Codex.
- **`Query.backgroundTasks(toolUseId)` works through Masthead's own spawn:** with a 30 s foreground Python
  call running for 8 s, it returned true, the tool returned at once ("Command was manually backgrounded by
  user …"), the command carried on and finished (output 4242, exit 0), and the message queued just before
  was answered in the same turn. Haiku first went on with its task (it read the output file and polled it)
  and answered the message at the end of that turn: the person is answered sooner than with the call
  blocking, but not necessarily at once.
- **What closing a Claude Code process does to a background command (0.2.1's 10-minute close):** the
  background `sleep 7777` ran in its own process group (pgid = its pid), so Masthead's group signal did not
  reach it directly; it was gone 6 s after `close('now')` all the same: Claude Code ends its background
  commands itself when it is closed. So in 0.2.1 the 10-minute close also killed the command. Not measured:
  a Claude Code that is killed (SIGKILL after the 3 s grace) before it can end them.

## 7. To measure, not assume

- What happens to a background command when `Agent.end('done')` closes a Claude Code process today
  (process group SIGTERM, `killTree`): measured with a throwaway Claude Code session.
- Claude Code reads a message delivered during `wait` in the same turn; a report and a message both end the
  wait early (live test, Haiku).
- `Query.backgroundTasks(toolUseId)` through Masthead's own spawn: the command survives, the message is read.
- Codex: a dynamic tool call held for 90 s and for 300 s is not cut off; a steered message during it.
