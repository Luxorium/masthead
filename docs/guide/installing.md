# Installing Masthead

[Back to the guide](README.md)

Download the `.tgz` and `SHA256SUMS` from the same GitHub release. The commands below download
both files into the current folder, check the checksum of the package, and install it if the
checksum matches. You can delete both files after installing.

The examples use **0.2.0**, the latest stable release. To try a beta, choose a release marked
**Pre-release** and replace the `version` value with its version number, without the leading
`v` (for example, `0.3.0-beta.2`). Use a folder where you can save the two downloads.
[Latest stable release](https://github.com/Luxorium/masthead/releases/latest) ·
[All releases](https://github.com/Luxorium/masthead/releases)

By default npm 12 blocks direct installs from GitHub download URLs with `EALLOWREMOTE`. These
commands give npm a verified local file. [npm configuration](https://docs.npmjs.com/cli/v12/using-npm/config/#allow-remote)

## Download and install on Linux

```sh
version=0.2.0
package="luxorium-masthead-$version.tgz"
release="https://github.com/Luxorium/masthead/releases/download/v$version"
curl -fLO "$release/$package" &&
  curl -fLO "$release/SHA256SUMS" &&
  awk -v file="$package" '$2 == file' SHA256SUMS | sha256sum -c &&
  npm install -g --os=none --cpu=none "./$package"
```

## Download and install on macOS

```sh
version=0.2.0
package="luxorium-masthead-$version.tgz"
release="https://github.com/Luxorium/masthead/releases/download/v$version"
curl -fLO "$release/$package" &&
  curl -fLO "$release/SHA256SUMS" &&
  awk -v file="$package" '$2 == file' SHA256SUMS | shasum -a 256 -c &&
  npm install -g --os=none --cpu=none "./$package"
```

On Linux and macOS, the checksum command prints the file name followed by `OK`. If a download or
checksum check fails, npm does not run. Check the version number and try again.

## Download and install on Windows

Paste the whole block into PowerShell.

```powershell
& {
    $version = '0.2.0'
    $package = "luxorium-masthead-$version.tgz"
    $release = "https://github.com/Luxorium/masthead/releases/download/v$version"
    Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -OutFile $package "$release/$package"
    Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -OutFile SHA256SUMS "$release/SHA256SUMS"
    $pattern = '^([0-9a-f]{64}) [ *]' + [regex]::Escape($package) + '$'
    $entry = Select-String -Path SHA256SUMS -Pattern $pattern -ErrorAction Stop
    $actual = (Get-FileHash -LiteralPath $package -Algorithm SHA256 -ErrorAction Stop).Hash
    if (@($entry).Count -ne 1 -or $entry.Matches[0].Groups[1].Value -ne $actual) {
        throw 'The checksum does not match. Check the version and download the files again.'
    }
    npm.cmd install -g --os=none --cpu=none ".\$package"
}
```

> Masthead has been checked on Linux and on a real Windows 11 PC. On macOS it is built and tested
> automatically but has not yet been tried by a person on a real Mac. If something goes wrong,
> please [report it](https://github.com/Luxorium/masthead/issues).

## What you need on every computer

- **Node.js 22 or newer**, from [nodejs.org](https://nodejs.org) or your package manager.
- **Claude Code**, signed in with your own account (or Codex: see
  [Teams and agent programs](teams-and-agent-programs.md)).

## Windows

1. Install Node.js 22 or newer from [nodejs.org](https://nodejs.org) (the "LTS" installer).
2. Open **PowerShell** and install Claude Code with one of:
   - `irm https://claude.ai/install.ps1 | iex`
   - `winget install Anthropic.ClaudeCode`
3. Run `claude` once and follow the steps to sign in. Then close it.
4. Install Masthead: follow the [Windows download steps](#download-and-install-on-windows).
   They call `npm.cmd` rather than `npm` for the reason given in the next step.
5. Run `masthead.cmd open` to open the browser, already signed in. In beta.2, run `masthead.cmd` in a project folder for terminal chat.
   In PowerShell type `masthead.cmd`, not `masthead`: stock Windows PowerShell refuses npm's
   `masthead.ps1` with "running scripts is disabled on this system". In Command Prompt plain
   `masthead` works. To make plain `masthead` work in PowerShell for good, you may run
   `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once (optional).
6. Optional: to start Masthead each time you log in, run `masthead.cmd service install`.
   This uses the Windows Task Scheduler. Remove it again with `masthead.cmd service uninstall`.

## macOS

1. Install Node.js 22 or newer, from [nodejs.org](https://nodejs.org) or with `brew install node`.
2. Install Claude Code, for example `brew install --cask claude-code`
   (other ways: [Claude Code setup](https://code.claude.com/docs/en/setup)).
3. Open **Terminal**, run `claude` once and follow the steps to sign in. Then close it.
4. Install Masthead: follow the [macOS download steps](#download-and-install-on-macos).
5. Run `masthead open` to open the browser, already signed in. In beta.2, run `masthead` in a project folder for terminal chat.
6. Optional: to start Masthead each time you log in, run `masthead service install`.
   Remove it again with `masthead service uninstall`.

## Linux

1. Install Node.js 22 or newer from your distribution (or [nodejs.org](https://nodejs.org)).
2. Install Claude Code ([setup](https://code.claude.com/docs/en/setup)).
3. Run `claude` once in a terminal and follow the steps to sign in. Then close it.
4. Install Masthead: follow the [Linux download steps](#download-and-install-on-linux).
   If npm says it has no permission, your Node.js is installed for the whole system; see
   [npm's guide](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally),
   or use the script under "Installing from source".
5. Run `masthead open` to open the browser, already signed in. In beta.2, run `masthead` in a project folder for terminal chat.
6. Optional: to start Masthead each time you log in, run `masthead service install`.
   Remove it again with `masthead service uninstall`.

Why `--os=none --cpu=none`: it stops npm from downloading a spare copy of Claude Code that one of
Masthead's parts brings along. Masthead never runs it; it uses the Claude Code you installed.

## Installing from source

Building from source needs [Git](https://git-scm.com) and Node.js 22.12 or newer. Use a current
Node.js 22 or 24 release to match the build and test dependencies used in CI.

```sh
git clone --branch v0.2.0 https://github.com/Luxorium/masthead
cd masthead
npm ci
npm pack
npm i -g --os=none --cpu=none ./luxorium-masthead-0.2.0.tgz
```

(In PowerShell write the last line with `.\luxorium-masthead-0.2.0.tgz`.) On Linux, instead of the
last two lines you may run `scripts/install.sh`: it installs Masthead for your user only (no root
password needed) and adds the `masthead` command, an entry in your app launcher, and a service that
starts Masthead when you log in. Run again later, it keeps the port of the service you already have
(unless you set `MASTHEAD_PORT`). Remove that install with `scripts/uninstall.sh` from the same folder.

## Check that it worked

Run `masthead doctor`. Every line should start with `[ OK ]` (a `[WARN]` is fine to read and usually
harmless). If a line starts with `[FAIL]`, the line under it, starting `fix:`, says how to fix it. See
[Troubleshooting](troubleshooting.md).

## The commands

On Windows, in PowerShell, write `masthead.cmd` wherever this guide says `masthead`.

| Command | What it does |
|---|---|
| `masthead` | In beta.2, opens keyboard-operated chat in your terminal. In earlier releases it opens the browser |
| `masthead chat` | Opens terminal chat explicitly (beta.2) |
| `masthead open` | Opens Masthead in your browser, signed in |
| `masthead status` | Says whether it is running |
| `masthead stop` | Stops it. Helpers that are working are stopped too |
| `masthead service install` | Starts Masthead each time you log in (`uninstall`, `status` too) |
| `masthead doctor` | Checks your set-up and says how to fix what is wrong |
| `masthead --no-browser` | Starts it without opening the browser and prints the address to open |
| `masthead serve` | Runs Masthead in this terminal, to see why it does not start |
| `masthead remote off` | Removes Masthead's entry from Tailscale (turns remote access off) |

## Uninstalling

1. If you added the service: `masthead service uninstall`.
2. Installed with `npm`: `npm uninstall -g @luxorium/masthead`.
   Installed with `scripts/install.sh` on Linux: run `scripts/uninstall.sh` from the same folder.
3. Your chats and settings are kept. To remove them too, delete the folders listed in
   [Updating, and where your data is kept](updating-and-your-data.md).
