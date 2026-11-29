# Troubleshooting

[Back to the guide](README.md)

## Start with `masthead doctor`

Open a terminal and run `masthead doctor`. It checks your set-up and prints one line per check:

- `[ OK ]`: fine.
- `[WARN]`: worth a look, but Masthead works.
- `[FAIL]`: needs fixing. The line under it, starting `fix:`, says what to do.

| Check | If it fails, what it says to do |
|---|---|
| **Node.js** | "Install Node.js 22 or newer." |
| **Claude Code** | Not found: "Install Claude Code (https://code.claude.com/docs/en/setup) and sign in by running `claude` once." Found but its version could not be read: "Check that `<path> --version` works." |
| **Codex** (and any other agent program one of your teams uses) | One line each, saying its version, whether it is signed in and which teams use it. If no team uses it, it is only a note. A `[WARN]` when only helper levels use it and it is not ready: those helpers cannot start. A `[FAIL]` when it is a team's main assistant's program and not ready: that team cannot start. The `fix:` line is the program's own message, for example "Codex is not signed in. Run `codex login`." |
| **Config folder**, **Data folder** | "does not exist yet (made on first start)" is fine. Not a folder: "Move … out of the way." Not writable: "Make … writable by your user." |
| **Secret** | "does not exist yet (made on first start)" is fine. A folder: "Remove …; a new secret is made on the next start." Readable by others (macOS, Linux): "Restart Masthead: a secret others could read is replaced with a new one (sign in again with masthead)." Windows, reachable by others: "Delete … and restart Masthead; a new private secret is made." |
| **Port 7717** (or the port your service uses) | "in use by another program": "Stop that program, or use another port: masthead --port <n>." "served by this Masthead" is fine. |
| **Service** | "not installed" is fine if you start Masthead yourself; to start it at login: `masthead service install`. Installed but not running: `masthead service install`. "written by an older Masthead" (it lacks the out-of-memory setting or the record of why it stopped): run `masthead service install` (or `scripts/install.sh` again) once. |
| **Service memory** | Linux, while the service runs: how much memory the programs inside Masthead's service use, how many other programs run there, and the biggest ones by name. When each agent has its own group (next line), this is Masthead itself; otherwise it includes everything the agents started. Memory the system only borrows for files is not counted. When known, it also shows how many agent programs are open and how many are waiting without a working place. A `[WARN]` past half the computer's memory: close chats you no longer need and ask agents to close programs they have finished with. |
| **Agent processes** | How each agent's programs (its browser, commands and so on) are kept together so a stop ends all of them. On Linux, when Masthead runs as the service, it says "each agent in its own systemd scope": every agent's programs run in a separate group of their own, so one agent using too much memory is stopped alone and Masthead carries on. It lists how many run and the memory of the biggest ones, any kept from before the last restart, the memory limit per agent and whether programs are kept through a restart. Otherwise it says why not (for example Masthead was started by hand, or it is macOS or Windows); that is fine and nothing needs doing. A `[WARN]` "systemd-run was not found": install systemd's `systemd-run` if you want separate groups. A `[WARN]` "high": stop agents you no longer need, or set a **Memory limit per agent** in Settings. |
| **Agent programs** | Where the service-memory line is not shown, while Masthead runs: how many agent programs are open, and how many wait without a working place. When helpers wait without a place, switching off **Waiting helpers give their place to others** keeps fewer programs open. |
| **Temporary folder** | A `[WARN]` when `/tmp` is a small or nearly full memory disk (tmpfs). Agents now keep their scratch files in Masthead's own folder, but other programs may still fill `/tmp`. |
| **SDK private binary** | A `[WARN]`, not a failure: an unused private copy of Claude Code was installed with Masthead. Harmless, but you can reinstall without it: run the install command from [Installing Masthead](installing.md) again (it includes `--os=none --cpu=none`). |
| **Keep awake** | The tool that keeps the computer awake was not found, so it may sleep while agents work. On Linux: "Install systemd (systemd-inhibit), or keep the computer awake yourself". See [Keeping the computer awake](keeping-awake.md). |
| **Log file** | Never a problem: where Masthead's own log is and how big it is (see [Masthead's own log](#mastheads-own-log) below). "made on the next start" means Masthead has not run since it was installed or updated. |
| **Agent temporary folder path** | A `[WARN]` when the path is too long for browsers and other programs that make local sockets. Use the shorter on-disk cache path suggested by doctor. |
| **Scratch folders** | How much the agents' scratch folders hold (their temporary files and browser profiles), and the three largest chats. A `[WARN]` past 5 GB. A chat's folder goes when you delete the chat, and when Masthead starts once the chat has been idle 7 days; delete chats you no longer need, or remove a chat's folder (the fix line names where they are) when none of its agents is working. |

## Common problems

**Another device cannot open the `….ts.net` address at all ("server not found", "can't resolve").**
That device's Tailscale is not using Tailscale DNS ("Use Tailscale DNS" off, `accept-dns=false`), so
it cannot look up `….ts.net` names. You can recognise it when the computer's own Tailscale address
(`100.x.y.z`, in the Tailscale app) answers a ping but the name does not. Fix it on that device: in the
Tailscale app turn on **Use Tailscale DNS** (Windows: tray icon → Preferences; phones: settings), or
run `tailscale set --accept-dns=true`. Then open the address again.

**Windows: "masthead.ps1 cannot be loaded because running scripts is disabled on this system."**
Stock Windows PowerShell does not run npm's `masthead.ps1`. Type `masthead.cmd` instead (for
example `masthead.cmd doctor`), or use Command Prompt, where plain `masthead` works. To make plain
`masthead` work in PowerShell for good, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`
once (optional). `masthead doctor` on Windows prints its fixes with `masthead.cmd`.

**"SDK private binary" after installing with `--omit=optional`.** npm ignores `--omit=optional` for a
global install, so the unused private copy of Claude Code comes along anyway. Reinstall with
`npm i -g --os=none --cpu=none <package or .tgz>`: no platform package matches "none", so it is
skipped.

### The browser did not open, or opened without signing in

The page says "Open Masthead with the `masthead` command (`masthead.cmd` in Windows PowerShell) or
its launcher entry to sign this browser in", or "Masthead did not accept this browser's key. Open it
with the `masthead` command (`masthead.cmd` in Windows PowerShell) to sign in again".

1. Run `masthead` again.
2. Still not signed in? Run `masthead --no-browser` in a terminal. It prints a **sign-in address**.
3. Copy that address into your browser. Keep it private: anyone with it can use your Masthead.

This happens most with browsers installed as a snap or flatpak on Linux, which cannot open the small
sign-in file Masthead hands them.

### "Port 7717 is already in use", "Another Masthead (or another program) is using port 7717" or "Masthead did not start"

Another program, or another copy of Masthead, uses the port.

1. Run `masthead status`. If Masthead is already running, just run `masthead` to open it.
2. If another program uses the port, stop it, or use another port: `masthead --port 7790`
   (use the same `--port` with `masthead status` and `masthead stop`). If you installed the service
   with `masthead service install --port 7790`, the other commands use its port by themselves.
3. If the service runs on another port and you also started a second Masthead by hand on 7717,
   plain `masthead status` and `masthead stop` look only at the service's port. Add `--port 7717`
   to reach the other one.

### "Masthead was restarted"

A restart (an update, a crash, or the computer running out of memory) stops every agent, together
with the tools and browsers they had open. Afterwards the main assistant gets a turn of its own,
with the list of helpers the restart stopped, and carries on; a message of yours that was never
answered is sent again once. If the system recorded why (for example it ran out of memory), the
chat says so. If it was memory, close what the agents left open and run `masthead doctor` (see
**Service memory** and **Agent processes** above).

On Linux, when Masthead runs as the service, Settings has **Keep agents’ programs running when
Masthead restarts**. With it on, browsers, servers and other programs an agent (a helper or the main
assistant) left running are kept through a restart or update, for that agent: until it finishes, its chat is deleted, you press
**Stop all**, or 6 hours pass without it being woken. The agents themselves still
stop and are woken as usual. With it off (the default) a restart stops everything, as before. A helper
the restart cut off, and the main assistant when it is asked to carry on, are told in one short line
whether the programs they had left running are still running or were stopped.

### A helper "Stopped because it ran out of memory"

This happens on Linux when Masthead runs as the service, where each agent's programs have a group of
their own. The helper shows as failed, and the main chat says, for example, "Bravo: Stopped because it
ran out of memory: its programs passed the limit of 2 GB per agent, so the system stopped them. A
message resumes it." Only that helper was stopped: Masthead, the main assistant and the other
helpers carry on, and the main assistant is told too.

- **"passed the limit of … per agent"**: the limit is your setting **Memory limit per agent** in
  Settings. Raise it or set it to Off, or ask for the work to be done with less (for example, fewer
  browser tabs at once).
- **"the computer had none left"**: the whole computer ran out of memory. Close programs and chats
  you do not need; `masthead doctor` shows what uses the most.

Then send the helper a message, or ask the main assistant to wake it: it carries on with what it
remembers. Masthead does not restart it by itself, because memory is probably still short.

> Checked on Linux on 2026-11-28 with a test copy of Masthead: a helper that went over a 1 GB limit
> was stopped alone, the main chat said why, and the main assistant and Masthead carried on. A whole
> computer running out of memory has not been tried.

### Masthead's own log

Masthead writes its own notes (starting, stopping, problems it met) to `masthead.log` in its data
folder: `~/.local/share/masthead/masthead.log` on Linux, `~/Library/Application Support/Masthead/masthead.log`
on macOS, `%LOCALAPPDATA%\Masthead\masthead.log` on Windows (`masthead doctor` shows the exact path
on its **Log file** line). The newest lines are at the end. It is kept small: past 1 MB the file is
renamed `masthead.log.1` (replacing an older one) and a new one is started. What agents do is not written there. Attach the end of it when you report a
problem, after checking it holds nothing you want to keep private. On Linux the service also writes
to the system journal: `journalctl --user -u masthead.service`.

### Turning off the separate groups for agents (Linux)

If agents do not start properly when Masthead runs as the service, or you want the old way back, you
can switch the separate groups off. Agents then run inside Masthead's service, exactly as in earlier
versions, and the two settings about agents' programs disappear.

1. Run `systemctl --user edit masthead.service`. An editor opens.
2. Add these two lines where it says to, then save and close:

   ```
   [Service]
   Environment=MASTHEAD_AGENT_SCOPES=off
   ```

3. When no helper is working, run `systemctl --user restart masthead.service`.
4. `masthead doctor` now says "switched off with MASTHEAD_AGENT_SCOPES=off" on its **Agent processes**
   line.

To switch them back on, run `systemctl --user revert masthead.service`, then restart it as in step 3.

You may not need this: if Masthead cannot make a group for an agent, it starts that agent the old way
by itself, notes it once in its log, and tries again 10 minutes later. (These steps use systemd's own
commands; they have not been tried with Masthead.)

### "Codex stopped unexpectedly"

All Codex agents share one Codex program that Masthead runs in the background. If it ends without
Masthead asking (another program stopped it, or the computer ran out of memory), Masthead starts it
again within a few seconds:

- An agent that was working gets this notice, and is asked to carry on where it was. For a helper,
  the main chat shows the same line with the helper's name. A message sent to the agent shortly
  before, which Codex had not kept, is sent to it again, with a note to check before repeating work.
- A permission card that was open goes away; the agent asks again if it still needs to.
- Agents that were not working are told nothing; they pick up again the next time they are needed.
- If you pressed **Stop** just before, or while Codex is being started again, the agent stops and is
  not asked to carry on. If you sent a message to the main assistant while Codex was restarting,
  that message stays in the chat and goes into its context for the next turn.

"Codex stopped again while this agent was working" means it stopped a second time during the same
piece of work: the agent is not asked to carry on twice, so send it a message to carry on. "Kept
stopping when Masthead started it again" means Codex stopped, or failed to start again, three times
within two minutes, so Masthead stopped trying; check that `codex` works in a terminal, then send a
message to try again. Scripts that stop programs by name (for example `pkill -f codex`) also stop
Masthead's Codex.

"Codex could not be started. Masthead's log has the details." means a Codex command Masthead runs
before starting it failed. Run `codex` in a terminal to see whether it works. Masthead's log is in
the system journal on Linux (`journalctl --user -u masthead`), in `~/Library/Logs/Masthead/masthead.log`
on macOS, or in the terminal where you ran `masthead serve`.

### "Masthead needs Claude Code to work"

Masthead could not find Claude Code, or Claude Code is not signed in.

1. Install Claude Code ([setup](https://code.claude.com/docs/en/setup)).
2. Run `claude` once in a terminal and sign in.
3. Restart Masthead: `masthead stop`, then `masthead`.
4. Press **Reload this page**.

If you installed Claude Code while Masthead was running as a service, run `masthead service install`
again so the service finds it. `masthead doctor` shows where Masthead looks.

### "… is not ready on this computer, so helpers on this level cannot start"

A team uses Codex (or Claude Code) for some helper levels, and that program is missing or signed
out. The rest of the team works, and the main assistant does that work itself.

1. Sign in to the program (for Codex: run `codex login` in a terminal), or install it.
2. In the settings, under **Agents on this computer**, press **Check again**.
3. Or edit the team and choose another program for that level under **Runs on** (see
   [Teams and agent programs](teams-and-agent-programs.md#using-both-programs-in-one-team)).

`masthead doctor` shows the same problem as a `[WARN]` line for that program.

### "Masthead isn't answering" or "Not connected"

The page lost Masthead. Run `masthead status`; if it is not running, run `masthead`. If it does not
start, run `masthead serve` in a terminal to see why.

### "You've reached your Claude usage limit."

Your Claude plan's limit was reached (with Codex it says **your Codex usage limit**: your Codex
plan's limit). Helpers pause (**Paused until … · usage limit**) and carry on by
themselves when it resets. Nothing is lost.

### Helpers sit in "Waiting for a place"

Each level lets only so many helpers work at once, across all your chats. The Team panel's
**Waiting for a place** shows who waits, in what order, and how many work in other chats. They start
as places free up; nothing is wrong. To let more work at once, press **+** there (it applies to every
chat; another device needs to be allowed **everything**), or stop helpers you no longer need. A
helper that was waiting for its own helpers and wants its place back goes first.

### "Masthead stopped passing messages between two helpers"

Two helpers sent each other more messages than usual (100 in 10 minutes by default), which looks like
a loop, so Masthead stopped passing them on; or the helpers in a chat sent more than 200 messages in a
minute, so some are held back. A card in the chat says which, and how many were held back. If the work
is real, press **Allow more**: the helpers carry on and the limit doubles for this chat. If they were
going round in circles, stop them instead. A device allowed read only sees the card without the button. The
two limits are in the settings (with **Show team controls** on): **Most messages between agents in a
minute, in one chat** and **Most messages between two agents in 10 minutes**; **No limit** switches
one off.

### A helper waits on a background command for a long time

A helper that started a command in the background (a server, a long build) waits for it before it
reports, however long that takes. After 10 minutes the one that started it is told and can message
it for a report now, or stop it. To have Masthead end such helpers after a while, set **Longest wait
on a background command** in the settings (with **Show team controls** on).

### "Moved the running command to the background"

You wrote to an agent while a command it ran had been going for 10 seconds or more. With Claude Code,
Masthead moves that command to the background so the agent can read your message: the command keeps
running and nothing is lost. The agent may finish what it was doing before it answers you.

### Something else

- Check [GitHub issues](https://github.com/Luxorium/masthead/issues), or open a new one with what you
  did, what you saw and the output of `masthead doctor`.
- Report security problems privately, as [SECURITY.md](../../SECURITY.md) describes.
