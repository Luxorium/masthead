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
| **Config folder**, **Data folder** | "does not exist yet (made on first start)" is fine. Not a folder: "Move … out of the way." Not writable: "Make … writable by your user." |
| **Secret** | "does not exist yet (made on first start)" is fine. A folder: "Remove …; a new secret is made on the next start." Readable by others (macOS, Linux): "Restart Masthead: a secret others could read is replaced with a new one (sign in again with masthead)." Windows, reachable by others: "Delete … and restart Masthead; a new private secret is made." |
| **Port 7717** (or the port your service uses) | "in use by another program": "Stop that program, or use another port: masthead --port <n>." "served by this Masthead" is fine. |
| **Service** | "not installed" is fine if you start Masthead yourself; to start it at login: `masthead service install`. Installed but not running: `masthead service install`. "written by an older Masthead" (it lacks the out-of-memory setting or the record of why it stopped): run `masthead service install` (or `scripts/install.sh` again) once. |
| **Service memory** | Linux, while the service runs: how much memory Masthead and the programs its agents started use, and how many there are, with how many agent programs are open (for example "4 agent programs open (2 waiting without a working place)"). A `[WARN]` past half the computer's memory: close browsers or tools the agents left open, or restart Masthead when nothing is working; when helpers wait without a place, switching off **Waiting helpers give their place to others** keeps fewer programs open. |
| **Agent programs** | Where the service-memory line is not shown, while Masthead runs: how many agent programs are open, and how many wait without a working place. |
| **Temporary folder** | A `[WARN]` when `/tmp` is a small or nearly full memory disk (tmpfs). Agents now keep their scratch files in Masthead's own folder, but other programs may still fill `/tmp`. |
| **SDK private binary** | A `[WARN]`, not a failure: an unused private copy of Claude Code was installed with Masthead. Harmless, but you can reinstall without it: run the install command from [Installing Masthead](installing.md) again (it includes `--os=none --cpu=none`). |
| **Keep awake** | The tool that keeps the computer awake was not found, so it may sleep while agents work. On Linux: "Install systemd (systemd-inhibit), or keep the computer awake yourself". See [Keeping the computer awake](keeping-awake.md). |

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
**Service memory** above).

### "Masthead needs Claude Code to work"

Masthead could not find Claude Code, or Claude Code is not signed in.

1. Install Claude Code ([setup](https://code.claude.com/docs/en/setup)).
2. Run `claude` once in a terminal and sign in.
3. Restart Masthead: `masthead stop`, then `masthead`.
4. Press **Reload this page**.

If you installed Claude Code while Masthead was running as a service, run `masthead service install`
again so the service finds it. `masthead doctor` shows where Masthead looks.

### "Masthead isn't answering" or "Not connected"

The page lost Masthead. Run `masthead status`; if it is not running, run `masthead`. If it does not
start, run `masthead serve` in a terminal to see why.

### "You've reached your Claude usage limit."

Your Claude plan's limit was reached. Helpers pause (**Paused until … · usage limit**) and carry on by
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
