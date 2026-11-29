# Masthead gaps after 0.3.0-beta.1

A November 2026 review compared Masthead with Claude Code, Codex and OpenCode on Linux,
and with the Claude and ChatGPT web products. The CLI studies tried selected workflows
and read the official documentation. The web studies relied on public documentation and release
notes for signed-in features. Observations from long Masthead runs helped rank needs such as
holding a message while an agent is busy and asking a quick status question.

The studies combined 181 observations into 90 gaps, including partial matches and features
outside Masthead's scope. This list preserves the ranking of the 63 deferred gaps. The
study weighed how often a feature would help, the time or risk it might save, and its
implementation cost. The beta numbers are proposals. [Claude Code workflows](https://code.claude.com/docs/en/common-workflows) ·
[Codex app-server](https://developers.openai.com/codex/app-server) ·
[OpenCode CLI](https://opencode.ai/docs/cli) ·
[Claude help](https://support.claude.com/en/) ·
[ChatGPT release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)

## OpenCode backend candidate

The separate backend candidate is OpenCode via its installed CLI's `opencode acp` interface.
A Linux prototype opened an ACP session, streamed a turn and handled a permission request.
A Masthead backend still needs team tools and tier enforcement, compatible permission defaults,
version checks, and tests for resume, interruption, effort, and reporting. It would use the
person's existing OpenCode configuration and provider sign-ins. [OpenCode ACP](https://opencode.ai/docs/cli/acp)

## Highest-priority gaps

| Rank | Gap | What remains | Suggested beta |
| ---: | --- | --- | --- |
| 1 | Changes panel | Review a Git folder's file list, totals and diffs in one place. A baseline is needed to show what changed since a chat or turn began. | 2 |
| 2 | Control over queued messages | Send now or hold until the active turn ends. See, edit or retract messages still held by Masthead. | 2 |
| 3 | Opt-in browser notifications | Notify on completion, questions or approvals while a tab is open. Keep notifications off by default and use the browser's permission control. | 2 |
| 4 | Side question | Ask a busy lead about its work without changing its current turn or transcript. A temporary tool-free session still costs usage. | 3 |
| 5 | Plan first, then approve | Have the lead plan without editing. Let the person approve the plan or ask for changes before work starts. | 3 |
| 6 | Other file attachments | Accept files such as PDFs and CSVs. Decide how to store them, cap uploads and apply device permissions. | 2 |
| 7 | Edit and resend | Retry from an earlier user message. Decide what happens to helpers and account for the changed transcript history. | 3 |
| 8 | Fork a chat | Start a new chat from a chosen message. The new chat needs its own history and a clear working-folder choice. | 3 |
| 9 | Archive, pin and delete chats in bulk | Organise the chat list while keeping archived chats searchable. | 2 |
| 10 | Unread marks and navigation | Mark unseen replies and jump to the next chat needing attention. Decide if marks sync across devices. | 2 |
| 11 | Git worktree per chat | Give each chat its own branch and add a way to bring changes back. Per-helper worktrees need a separate design. | 3 |
| 12 | Live task list | Display the lead's latest reported checklist in the Team panel. | 2 |
| 13 | Group chats by folder | Group existing chats in the sidebar. A default team per folder would require a separate setting. | 2 |
| 14 | Composer model and effort controls | Choose the lead's model and effort within the team's limits. | 2 |
| 15 | Codex automatic approval | Use the CLI's reviewer for **Decide automatically** once its behaviour and usage are verified. | 2 |
| 16 | Undo file changes | Revert a turn's effects. A lead's edit checkpoints cover only some edits. Team and shell changes require a different approach. | 3 for lead edits |
| 17 | Background command list and stop controls | Show individual jobs and stop them. Codex does not report background completion. | 3 |
| 18 | Goal mode | Continue until a user-defined goal is met, with pause, stop and usage checks under Masthead's team rules. | 3 |
| 19 | Usage cap | Pause at a selected share of reported usage, and cap API spending where cost is reported. | 3 |
| 20 | Comments on changed lines | Send line-specific feedback from the proposed changes panel. | 3 |
| 21 | Output file previews | Open team output beside the chat. Apply path, device and rendering restrictions. | 3 |
| 22 | Per-chat permission mode | Set how one chat asks, including a read-only mode. | 3 |
| 23 | Scheduled prompts | Run saved prompts on the local machine with history and unattended-run limits. | Later |
| 24 | Version notices | Show local CLI version changes. Any remote check for a new Masthead version would be optional. | 2 for CLI notices |
| 25 | Connected tools view | Show connected servers, skills and plugins, their status and available usage information. | 3 |

## Remaining ranked gaps

| Rank | Gap | What remains |
| ---: | --- | --- |
| 26 | Instructions and memory | Show the instruction files and memories the agent program loads. |
| 27 | Usage and cost history | Summarise reported usage and costs by model, level and time. |
| 28 | Recaps and titles | Summarise activity while the person was away and suggest a clearer chat title. |
| 29 | Context meter in the composer | Keep context use visible and show a breakdown where the CLI provides one. |
| 30 | Start a chat from a script or link | Open a filled-in composer. Sending still requires an explicit action. |
| 31 | Run a command yourself | Provide a shell or command input under the relevant local and device permissions. |
| 32 | Extra folders | Add more working folders to one chat. |
| 33 | Fold or expand tool lines | Control transcript detail and thinking visibility in bulk. |
| 34 | Retry a failed helper's task | Ask the lead to handle a failure directly from its notice. |
| 35 | Choice of send key | Choose whether Enter or a key combination sends. The beta recalls the last message with the up arrow in an empty composer. |
| 36 | Phone pairing QR code | Encode the Tailscale address and keep the matching-code approval. |
| 37 | More approval controls | Add a note on allow, change mode from a card, or manage saved rules. |
| 38 | Continue in a terminal | Open a stopped agent's existing session in its CLI. |
| 39 | Code review button | Ask for a read-only review of changes, a branch or a commit. |
| 40 | Saved prompts | Reuse instructions across chats. |
| 41 | Quick throwaway chat | Start without selecting a project folder, using scratch space. |
| 42 | Suggested next message | Offer a reply the person can choose to send. |
| 43 | Readability settings | Offer text size, fonts and colour choices. |
| 44 | Installable app window | Open Masthead as a browser-installed window on a secure origin. |
| 45 | Translations | Translate the interface and maintain corresponding guide pages. |
| 46 | Dictation | Add voice input with clear handling of where it is processed. |
| 47 | Fast mode per level | Choose faster responses where the CLI supports a higher usage rate. |
| 48 | Fallback model | Choose whether an overloaded model can be replaced. |
| 49 | Command sandbox | Explore consistent OS-level restrictions across agent programs. |
| 50 | Git context | Show the branch and pull request status through the person's existing tools. |
| 51 | Context-full options | Offer a fresh chat with a summary when a session fills up. |
| 52 | In-app help | Add first-run steps and contextual guidance. |
| 53 | Inline diagrams and HTML | Render diagrams and sandbox previews of other output. |
| 54 | Diagnostic bundle | Export logs and checks with secrets and chat content omitted. |
| 55 | Import a terminal session | Bring in an existing Claude Code or Codex session. |
| 56 | Local web preview | Open a team's development server in a restricted pane. |
| 57 | Multiple computers | Navigate separately approved Masthead instances from one page. |
| 58 | Web search per chat | Set whether agents can search the web in a chat. |
| 59 | Memory per chat | Choose whether a chat uses the agent program's saved memories. |
| 60 | Settings scope and cancellation | Show where a choice is saved and when cancelling leaves it as it was. |
| 61 | Pop-out status | View a team's status in a small separate window. |
| 62 | Rich paste | Preserve basic document structure when pasting into the composer. |
| 63 | Deleted chat link | Explain when a saved chat link points to a chat that has gone. |

## How beta 1 affects the ranking

- Tool-level diffs give the changes panel a starting point. Reviewing all changes in a folder,
  commenting on a line and undo each call for additional work.
- The Team panel queue concerns helpers waiting for capacity. Controls for messages the person
  sends to a busy assistant remain a separate gap.
- Search already covers recent main and helper messages. Search of complete history and reliable
  jumps to older matches remain open. The tab's count covers pending answers in the browser,
  and optional notifications are a separate feature.
- Export covers one selected transcript with finished content. A whole-team export and redaction
  are still possible extensions.
- Slash menus surface supported CLI commands and skills. Side questions, goals, forks and
  plan-and-approve need Masthead behaviour of their own.

Masthead's scope remains local, with remote access over the person's own approved Tailscale
devices. Public sharing links, hosted execution, external push services, a directory that holds
provider credentials, and embedded copies of agent programs are outside the release plan.
[Project rules](../../../AGENTS.md)
