// Every word the page shows, in one place: plain language for anybody, no team jargon on first sight.
// No translations yet; keeping the text here makes wording reviews (and a later translation) one file.
// Functions take what varies (names, counts, times); everything else is a plain string.

import { noticeProgram, type RateLimitNotice } from '../../../shared/protocol.ts';
import type { RemoteRole } from './remote/types.ts';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** A device role in the page's words (the audit log stores the id). */
const roleWord =(role: string) => ({ full: 'everything', approve: 'answer approvals and stop work', read: 'read only' })[role] ?? role;
/** A date and time for lists (remote devices, activity). */
const when = (ts: number) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const T = {
  folderCheck: {
    title: 'Review this folder before starting',
    intro: 'These programs can use settings found in or above this folder. Review them before starting.',
    folder: 'Working folder',
    claude: 'Claude Code',
    codex: 'Codex',
    kinds: { hooks: 'Hooks', mcp: 'MCP servers', permissions: 'Permissions', config: 'Configuration', rules: 'Rules', unreadable: 'Could not read' },
    unreadable: 'Some settings could not be read. Review them yourself before trusting this folder.',
    codexTrust: 'Starting Codex may also mark this folder as trusted in your Codex settings, including outside Masthead.',
    new: 'New',
    changed: 'Changed',
    blocked: 'Masthead could not check all of these settings. Fix the unreadable items before starting.',
    cancel: "Don't start",
    trust: 'Start',
    confirmTitle: 'Confirm folder trust',
    confirmText: 'Trust these folder settings and allow the programs to use them?',
    confirm: 'Start',
    back: 'Back',
  },
  app: {
    name: 'Masthead',
  },

  signIn: {
    open: 'Run `masthead open` (`masthead.cmd open` in Windows PowerShell) or use the Masthead launcher to sign this browser in.',
    refused: "Masthead did not accept this browser's key. Run `masthead open` (`masthead.cmd open` in Windows PowerShell) to sign in again.",
    tryAgain: 'Try again',
  },

  firstRun: {
    title: 'Masthead needs Claude Code to work',
    body: 'Masthead runs the Claude Code already installed on this computer, signed in with your own account. It could not find it.',
    install: 'Install Claude Code, sign in once by running `claude` in a terminal, then restart Masthead.',
    detail: 'What Masthead saw',
    reload: 'Reload this page',
  },

  shell: {
    showChats: 'Show chats',
    hideChats: 'Hide chats',
    newChat: 'New chat',
    newChatTitle: 'New chat',
    chats: 'Chats',
    noChats: 'Your chats appear here.',
    deleteChat: 'Delete chat',
    confirmDelete: 'Delete?',
    rename: 'Rename',
    working: 'Working',
    needsAnswer: 'Needs your answer',
    disconnected: 'Not connected',
    reconnecting: 'Lost the connection to Masthead. Reconnecting…',
    team: (working: number) => (working > 0 ? `Team · ${working} working` : 'Team'),
    teamShort: (working: number) => (working > 0 ? `Team · ${working}` : 'Team'),
    skip: 'Skip to the message box',
    replied: (name: string) => `${name} replied.`,
    closePanel: 'Close the panel',
    teamTitle: 'Show the team',
    breadcrumb: 'Helper',
    backTo: (name: string) => `Back to ${name}`,
  },

  banner: {
    /** `plan`: whose limit, from the notice's program (`planName`). */
    limitReached: (plan: string) => `You've reached your ${plan} usage limit.`,
    limitNear: (plan: string) => `You are close to your ${plan} usage limit.`,
    resets: (when: string) => `It resets ${when}.`,
    dismiss: 'Dismiss',
  },

  // Chat search and filters, copying an answer, exporting a chat, and keyboard shortcuts (web/src/lib/find).
  find: {
    search: 'Search chats',
    clearSearch: 'Clear search',
    showOnly: 'Show only',
    needsYou: 'Needs you',
    working: 'Working',
    noMatch: 'No chats match.',
    showAll: 'Show all chats',
    shown: (n: number) => (n === 0 ? 'No chats match.' : `${plural(n, 'chat', 'chats')} shown`),
    alsoInMessages: (n: number) => `${plural(n, 'more', 'more')} found in messages`,
    inMessages: 'In messages',
    searching: 'Searching messages…',
    mayBeMore: 'There may be more. Add a word to narrow the search.',
    copy: 'Copy',
    copyAnswer: 'Copy this answer',
    copied: 'Copied',
    copyFailedShort: "Couldn't copy",
    copyFailed: "Couldn't copy. Select the text and copy it instead.",
    chatMenu: 'Chat options',
    rename: 'Rename',
    export: 'Export as Markdown',
    exporting: 'Preparing…',
    exported: (file: string) => `Saved ${file}`,
    opened: (title: string) => `Opened ${title}`,
    untitled: 'Chat',
    fileFallback: 'chat',
    mdFolder: 'Folder',
    mdStarted: 'Started',
    mdExported: 'Exported',
    mdHelper: "Helper's chat",
    mdIncomplete: 'Earlier messages could not be loaded, so this file starts later in the chat.',
    mdYou: 'You',
    mdYourAnswer: 'Your answer',
    mdProblem: 'Problem:',
    mdPictures: (n: number) => `(${plural(n, 'picture', 'pictures')}, not included)`,
    shortcuts: 'Keyboard shortcuts',
    showShortcuts: 'Show keyboard shortcuts',
    closeShortcuts: 'Close keyboard shortcuts',
    singleKeys: 'Use single-key shortcuts',
    singleKeysHelp: 'Turn this off if the keys get in the way, for example of a screen reader.',
    shortcutsNote: 'Single keys work when you are not typing. Esc never stops work.',
    keys: [
      { key: '?', what: 'Show this list' },
      { key: '/', what: 'Search chats' },
      { key: 'j', what: 'Next chat' },
      { key: 'k', what: 'Previous chat' },
      { key: 'm', what: 'Go to the message box' },
      { key: '↑', spoken: 'Up arrow', what: 'In an empty message box: bring back your last message' },
      { key: 'Esc', what: 'Leave the message box, or close a list, menu or panel' },
      { key: '1–9', what: 'On a question card: choose that answer' },
    ],
  },

  empty: {
    heading: 'What are we working on?',
    intro: 'Ask in your own words. Masthead brings in helpers when needed.',
    examplesLabel: 'Examples',
    examples: [
      { label: 'Explore this folder', prompt: 'Look through this folder and tell me what this project does.' },
      { label: 'Fix failing tests', prompt: 'Find and fix the failing tests, then explain what was wrong.' },
      { label: 'Draft a README', prompt: 'Write a short README for this project.' },
    ],
    nothingYet: 'Nothing here yet.',
  },

  composer: {
    label: 'Message',
    labelTo: (name: string) => `Message to ${name}`,
    askAnything: 'Ask for anything',
    reply: (lead: string) => `Reply to ${lead}`,
    addTo: (lead: string) => `Add to what ${lead} is doing`,
    direct: (name: string, lead: string) => `Message ${name} directly, not ${lead}`,
    to: 'To',
    send: 'Send',
    sendTitle: 'Send (Enter)',
    stop: 'Stop',
    stopTitle: 'Stop this reply',
    stopAll: 'Stop all',
    attach: 'Attach pictures',
    removeImage: 'Remove picture',
    folder: 'Folder',
    folderTitle: 'The folder the agents work in',
    folderFirst: 'Agents can read and change files in this folder.',
    waiting: (name: string, from: string) => `${name} is waiting for an answer from ${from}. What you send here answers it.`,
    starting: 'Starting…',
    notImage: (name: string) => `Only pictures can be attached (PNG, JPEG, GIF, WebP). For ${name}, put it in the folder and mention it.`,
    tooBig: (name: string) => `${name} is still larger than 5 MB after shrinking it. Try a smaller picture.`,
    tooBigToShrink: (name: string) => `${name} is too large (over 40 MB).`,
    tooMuch: (name: string) => `${name} would take this message over 30 MB of pictures. Send it in another message.`,
    tooMany: (max: number) => `At most ${max} pictures per message.`,
    unreadable: (name: string) => `${name} could not be read.`,
    thatFile: 'that file',
    thatImage: 'That picture',
  },

  transcript: {
    jump: 'Jump to latest',
    earlierMore: 'Show earlier',
    earlier: (n: number) => `Show earlier (${plural(n, 'more item', 'more items')})`,
    askedBy: 'Asked by',
    finished: (name: string) => `${name} finished`,
    says: (name: string) => `${name} says`,
    show: 'Show',
    hide: 'Hide',
    showReport: 'Show the report',
    thought: 'Thought',
    thinking: 'Thinking…',
    working: 'Working…',
    waitingTurn: 'Waiting its turn…',
    waitingOn: (n: number) => `Waiting for ${plural(n, 'helper', 'helpers')}`,
    images: (n: number) => `${plural(n, 'picture', 'pictures')} attached`,
    input: 'Input',
    result: 'Result',
    empty: '(empty)',
    failed: 'failed',
  },

  status: {
    queued: 'Waiting its turn',
    running: 'Working',
    waiting: 'Waiting',
    idle: 'Idle',
    done: 'Done',
    failed: 'Failed',
    stopped: 'Stopped',
    waitingFor: (name: string) => `Waiting for an answer from ${name}`,
    paused: (time: string) => `Paused until ${time} · usage limit`,
    failedWith: (reason: string) => `Failed: ${reason}`,
    stoppedWith: (reason: string) => `Stopped · ${reason}`,
    /** Inside the wait tool (0.3.0): it waits on purpose until about `time`. */
    waitUntil: (time: string) => `Waiting · until ${time}`,
    waitHelpersUntil: (n: number, time: string) => `Waiting for ${plural(n, 'helper', 'helpers')} · until ${time}`,
    /** A waiting helper that gave its working place to the next one in line (0.3.0). */
    parked: 'place freed',
  },
  /** The Team panel's queue (0.3.0): helpers waiting for one of their level's places, shared by all chats. */
  queue: {
    title: 'Waiting for a place',
    help: 'Each level lets only so many helpers work at once, across all chats. The others start as places free up.',
    working: (n: number, limit: number) => `${n} of ${limit} working across all chats`,
    workingAll: (n: number) => `${n} working across all chats`,
    /** Before the server says how many work in other chats: only this chat's own count is known. */
    workingHere: (n: number, limit: number) => `${n} working in this chat, ${limit} at a time across all chats`,
    list: (n: number, level: string) => `${plural(n, `${level} helper`, `${level} helpers`)} waiting in this chat`,
    waited: (span: string) => `waiting ${span}`,
    others: (n: number) => (n === 1 ? '1 more waiting in another chat' : `${n} more waiting in other chats`),
    limit: 'Helpers at a time (all chats)',
    fewer: (level: string) => `Fewer ${level} helpers at a time, in all chats`,
    more: (level: string) => `More ${level} helpers at a time, in all chats`,
    gone: 'This chat’s team was removed in Settings, so its limits cannot be changed here.',
  },

  team: {
    usesTeam: (name: string) => `This chat uses the team “${name}”.`,
    title: 'Team',
    close: 'Close the team',
    hideFinished: 'Hide finished',
    resize: 'Width of the team panel',
    collapse: (name: string) => `Hide the helpers under ${name}`,
    expand: (name: string) => `Show the helpers under ${name}`,
    finishedGroup: (n: number, names: string) => `${n} finished: ${names}`,
    mainAssistant: 'Main assistant',
    memory: (pct: number) => `Memory used: ${pct}%`,
    outputEstimate: 'Older output counts may be too high.',
    cost: (value: string) => `Reported cost ${value}`,
    costHelp: 'An estimate from the agent program. Subscription usage does not incur this charge.',
    costUncertain: 'Older cost may be too high.',
    costPartial: 'An interrupted turn may be missing cost.',
    noCost: 'No cost reported.',
    codexCost: 'Codex does not report cost.',
    memoryDetail: (used: string, max: string, out: string) => `${used} of ${max} tokens. All agents have written ${out}.`,
    folder: 'Folder',
    stop: (name: string) => `Stop ${name}`,
    stopTitle: (name: string) => `Stop ${name} and its helpers`,
    stopWord: 'Stop',
    levels: 'Levels',
    levelsHelp: 'Each level can start helpers on the level below it.',
    levelsGone: 'This chat’s team was removed in Settings. The chat keeps working with these levels, but they can no longer be changed.',
    startedBy: (name: string) => `Started by ${name}`,
    theOne: 'The one you talk to',
    atATime: 'How many can work at once',
    working: (n: number) => `${n} working`,
    queued: (n: number) => `${n} waiting`,
    off: 'Off',
    fewer: (model: string) => `Fewer ${model} helpers`,
    more: (model: string) => `More ${model} helpers`,
    thinking: 'Thinking time',
    thinkingUpTo: 'Longest thinking time',
    /** Under a level of a team whose levels run on different programs. */
    runsOn: (program: string) => `Runs on ${program}`,
    /** An agent's model and program, read out in the team outline of a chat whose agents use more than one program. */
    modelOn: (model: string, program: string) => `${model} on ${program}`,
    task: 'Task',
    loading: 'Loading…',
    nothingYet: 'Nothing yet.',
    you: 'You',
  },

  usage: {
    title: 'Usage',
    none: 'No usage reported yet; it appears once an agent has run.',
    /** The closed line when nothing has been reported. */
    notReported: 'not reported yet',
    used: (pct: number) => `${pct}% used`,
    /** The closed line when more than one program has reported: whose window it is. */
    of: (program: string, what: string) => `${program}: ${what}`,
    reached: 'limit reached',
    resets: (when: string) => `Resets ${when}`,
    names: {
      five_hour: 'This session (5 hours)',
      seven_day: 'This week, all models',
      seven_day_opus: 'This week, Opus',
      seven_day_sonnet: 'This week, Sonnet',
      seven_day_overage_included: 'This week, with extra usage',
      overage: 'Extra usage',
    } as Record<string, string>,
    other: 'Usage limit',
    /** A Codex window (`<limit>:<minutes>m`) by its length. */
    span: (minutes: number) => {
      if (minutes === 10080) return 'This week';
      const r = (x: number) => Math.round(x * 10) / 10;
      if (minutes >= 1440) return plural(r(minutes / 1440), 'day', 'days');
      if (minutes >= 60) return plural(r(minutes / 60), 'hour', 'hours');
      return plural(minutes, 'minute', 'minutes');
    },
    /** A Codex window of a limit other than the main one. */
    spanOf: (span: string, limit: string) => `${span} (${limit})`,
  },

  settings: {
    title: 'Settings',
    close: 'Close settings',
    general: 'General',
    about: 'About',
    themeLabel: 'Colours',
    keepAwake: 'Keep this computer awake while helpers are working',
    keepAwakeHelp: 'Stops the computer going to sleep on its own while agents work. Closing the lid or choosing Sleep still works.',
    // Shown only when each agent's programs run in a group of their own (state.agentGroups).
    keepAgentProcesses: 'Keep agents’ programs running when Masthead restarts',
    keepAgentProcessesHelp: 'Browsers, servers and other programs a helper left running are kept through a restart or update, until that helper finishes, its chat is deleted, or after 6 hours if it is not woken again. Off: a restart stops them.',
    memoryLimit: 'Memory limit per agent',
    memoryLimitHelp: 'If one agent’s programs use more memory than this, that agent alone is stopped and you are told why. Counts memory only, not swap. Codex agents share one program, so for them the limit is not applied.',
    memoryOff: 'Off',
    memorySize: (mb: number) => (mb % 1024 === 0 ? `${mb / 1024} GB` : `${mb} MB`),
    theme: 'Appearance',
    themeSystem: 'Same as this device',
    themeLight: 'Light',
    themeDark: 'Dark',
    advanced: 'Show team controls',
    advancedHelp: 'Levels, how many helpers can work at once and thinking time in the team panel. Off keeps things simple.',
    ask: 'When to ask you',
    /** `inherit` is named after the programs the teams use: see askWords(). */
    askChoices: {
      default: 'Always ask',
      acceptEdits: 'Ask, except for file edits',
      auto: 'Decide automatically',
      bypassPermissions: 'Never ask (risky)',
    } as Record<string, string>,
    askShort: {
      default: 'Always ask',
      acceptEdits: 'Ask except edits',
      auto: 'Automatic',
      bypassPermissions: 'Never ask',
    } as Record<string, string>,
    askInherit: (program: string) => `As set in ${program}`,
    askInheritShort: (program: string) => `${program} settings`,
    askInheritEach: 'As set in each program',
    askInheritEachShort: 'Each program’s settings',
    bypassWarning: 'Every agent can run any command and change any file without asking.',
    autoEffort: 'Let them decide how long to think',
    autoEffortHelp: 'Everyone starts with short thinking time; the main assistant raises its own, helpers ask the one above them.',
    fold: 'Show helper reports as one line',
    foldHelp: 'Reports from helpers stay folded in a chat until you open them.',
    runLimit: 'Longest a helper may work',
    runLimitHelp: 'A helper still working after this long is stopped, and the one that started it is told.',
    noLimit: 'No limit',
    minutes: (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`),
    /** Advanced (0.3.0): messages between agents, a helper waiting on its background command, parking. */
    messageRate: 'Most messages between agents in a minute, in one chat',
    messageLoop: 'Most messages between two agents in 10 minutes',
    backgroundWait: 'Longest wait on a background command',
    backgroundWaitHelp: 'A helper that has finished its work but still waits on a command it started is stopped after this long.',
    parkWhileWaiting: 'Waiting helpers give their place to others',
    parkWhileWaitingHelp: 'Off: a helper waiting for its own helpers keeps its place. Choose off on a computer short on memory: on can mean up to twice as many programs open.',
    claude: (v: string) => `Claude Code ${v}`,
    claudeMissing: 'Claude Code not found',
  },

  /** The one-time notice about teams whose helpers leave out connected services (LeanNotice). */
  leanNotice: {
    label: 'Connected services for helpers',
    /** `teams`: the names already listed (leanNoticeBody). */
    body: (teams: string, many: boolean) =>
      `In the ${many ? 'teams' : 'team'} ${teams}, the first level of helpers cannot use your connected services, such as a mail account. Since version 0.2.1 new teams let them.`,
    and: (first: string, last: string) => `${first} and ${last}`,
    allow: 'Let them use connected services',
    keep: 'Keep as it is',
    /** Read out (politely) once answered, when the notice has gone. */
    allowed: 'Those helpers can now use connected services.',
    kept: 'Kept as it is.',
  },

  effort: {
    low: 'Short',
    medium: 'Medium',
    high: 'Long',
    xhigh: 'Longest',
  } as Record<string, string>,

  images: {
    viewer: 'Picture',
    code: (digits: string) => `Code ${digits.split('').join(' ')}`,
    of: (i: number, n: number) => `${i} of ${n}`,
    openTab: 'Open in a new tab',
    close: 'Close the picture',
    prev: 'Previous picture',
    next: 'Next picture',
    open: (alt: string) => `Open ${alt}`,
    sent: 'Picture you sent',
    fromTool: 'Picture from a tool',
    uploading: 'Uploading…',
    failed: 'Upload failed',
  },

  card: {
    question: (name: string) => `Question from ${name}`,
    permission: (name: string) => `Permission request from ${name}`,
    asks: 'asks',
    other: 'Something else…',
    answer: 'Answer',
    skip: "Don't answer",
    /** On the main assistant's own question card (ask_person): what not answering does. */
    skipAskTitle: (name: string) => `Close it without answering. ${name} is not woken; it hears of it with its next message.`,
    /** Under a question card, on a computer: the number keys pick options. */
    keys: (n: number) => (n > 1 ? `Keys 1–${n} choose` : 'Key 1 chooses'),
    /** Announced when a question arrives, also when focus stays where it was. */
    asksAnnounce: (name: string, question: string) => `${name} asks: ${question}`,
    /** In the chat: the main assistant's question card, as asked. */
    asked: (name: string) => `${name} asked you`,
    /** In the chat: the person's message that answered a question card. */
    yourAnswer: 'Your answer',
    several: 'choose any',
    deny: 'Deny',
    allow: 'Allow',
    /** From an older server that does not say what "always" covers. */
    always: 'Allow for this session',
    alwaysTitle: 'Allow, and stop asking for this in this session',
    showDetails: 'Show details',
    hideDetails: 'Hide details',
    cancel: 'Cancel',
    /** Opens the note field under an approval card. */
    denyNote: 'Deny with a note…',
    noteLabel: (name: string) => `Tell ${name} what to do instead (optional)`,
    noteKeys: 'Enter denies; Shift+Enter starts a new line.',
    noteCount: (n: number, max: number) => `${n} of ${max} characters`,
    noteSend: 'Deny and send note',
    /** Opens what "don't ask again" would cover. */
    dontAsk: 'Don’t ask again…',
    dontAskHead: 'Allow, and don’t ask again for:',
    whereKeep: 'Where to keep it',
    allowStanding: 'Allow and don’t ask again',
  },

  /** What a "don't ask again" rule covers and where it is kept (the approval card). */
  standing: {
    command: 'This exact command:',
    prefix: 'Any command starting with:',
    tool: 'Every use of:',
    site: 'Fetching pages from:',
    read: 'Reading files in:',
    edit: 'Changing files in:',
    file: 'Changes to:',
    where: {
      session: (name: string) => `For ${name} only, until it stops or restarts.`,
      thread: (name: string) => `For ${name} only, until Codex or Masthead restarts.`,
      codexRules: (_name: string) => 'Saved in your Codex rules: every Codex session on this computer, from now on, also outside Masthead.',
    },
  },

  device: {
    title: 'This device',
    staysSignedIn: 'This browser stays signed in to Masthead until you forget it here, or the computer removes it.',
    forget: 'Forget this device',
    forgetHelp: 'Signs this browser out and removes it from the computer’s list. Use it on a phone or computer that is not yours.',
    roleRead: 'This device is read only: it cannot send messages, answer requests or stop work.',
    roleApprove: 'This device can answer requests and stop work. It cannot send messages, add pictures or change settings.',
    /** Under the role line: how to get more. */
    askMore: 'To do more, change what this device may do on the computer, in Settings → Remote access.',
    /** On a request card a read-only device sees. */
    cannotAnswer: 'This device is read only, so it cannot answer. Answer on the computer.',
    /** On the tidy-up card a read-only device sees. */
    cannotTidy: 'This device is read only, so it cannot choose. Choose on the computer.',
    /** On the held-back messages card a read-only device sees. */
    cannotAllow: 'This device is read only, so it cannot allow more. Allow more on the computer.',
    /** The reply stop control for a device that may stop but not send. */
    stopReply: 'Stop reply',
  },

  /** Remote access (web/src/lib/remote). */
  remote: {
  signIn: {
    title: 'Open Masthead on this device',
    checking: 'Checking this device…',
    withdrawn: 'This computer withdrew access for this device.',
    intro: (device: string) => `Masthead runs on another computer. To use it from ${device}, ask that computer to allow this device.`,
    ask: 'Ask for access',
    askAgain: 'Ask again',
    codeLead: 'Check that the same code shows on the computer, then allow this device there:',
    waiting: 'Waiting for approval…',
    notAllowed: 'This device was not allowed, or the request ran out.',
    tooMany: 'Too many requests from this device. Wait a minute, then ask again.',
    refused: (reason: string) => `This computer does not accept this device: ${reason}.`,
    offline: 'Could not reach the computer. Check that it is on and connected to Tailscale.',
  },
  request: {
    label: (device: string) => `${device} asks to use Masthead`,
    heading: (device: string) => `${device} wants to use Masthead`,
    from: (os: string, user: string | undefined, address: string) => [os, user, address].filter(Boolean).join(' · '),
    codeLead: 'Allow it only if this code shows on that device:',
    warning: 'Everything lets this device do anything you can do here, including running commands. Choose it only for your own device.',
    role: 'What it may do',
    /** One plain line under each choice. */
    roleHelp: {
      read: 'See conversations. It cannot send, answer or stop anything.',
      approve: 'See conversations, answer approval requests and stop work. It cannot send messages.',
      full: 'Do anything you can do here, including running commands.',
    } satisfies Record<RemoteRole, string>,
    allow: (role: RemoteRole) => ({ read: 'Allow, read only', approve: 'Allow approvals and stop', full: 'Allow everything' })[role],
    deny: 'Deny',
  },
  role: {
    read: 'Read only',
    approve: 'Answer approvals and stop work',
    full: 'Everything',
  } satisfies Record<RemoteRole, string>,
  section: {
    title: 'Remote access',
    intro: 'Use Masthead from your other devices on your own Tailscale network. Nothing is opened to the internet.',
    switch: 'Allow my other devices to connect',
    noTailscale: 'Tailscale is not available on this computer.',
    on: (url: string) => `On. Open this address on your other device: ${url}`,
    off: 'Off.',
    pending: 'Turning on…',
    command: 'Run this once in a terminal:',
    copy: 'Copy',
    copied: 'Copied',
    port: 'Port',
    portLocked: 'Switch remote access off to change the port.',
    otherTailnets: 'Allow devices shared from other Tailscale networks',
    tagged: 'Allow devices without a user (tagged devices)',
    devices: 'Allowed devices',
    noDevices: 'No device is allowed yet.',
    device: (name: string) => `Device ${name}`,
    deviceRole: (name: string) => `What ${name} may do`,
    revoke: 'Remove',
    revokeLabel: (name: string) => `Remove ${name}`,
    seen: (ts: number) => `Last used ${when(ts)}`,
    expires: (ts: number) => `Allowed until ${when(ts)}, renewed when used`,
    audit: 'Recent activity',
    loadAudit: 'Show recent activity',
    noAudit: 'Nothing yet.',
  },
  event: (e: { event: string; nodeName?: string; detail?: string }) => {
    const who = e.nodeName ?? 'A device';
    switch (e.event) {
      case 'request':
        return `${who} asked for access`;
      case 'allow':
        return `${who} was allowed${e.detail ? ` (${roleWord(e.detail)})` : ''}`;
      case 'deny':
        return `${who} was turned down`;
      case 'collect':
        return `${who} received its access`;
      case 'connect':
        return `${who} connected`;
      case 'revoke':
        return `${who} was removed`;
      case 'expire':
        return `${who}'s access ran out`;
      case 'role':
        return `${who} may now: ${roleWord(e.detail ?? '')}`;
      case 'refuse':
        return `${who} was refused${e.detail ? `: ${e.detail}` : ''}`;
      case 'switch':
        return e.detail ? e.detail.charAt(0).toUpperCase() + e.detail.slice(1) : 'Remote access changed';
      case 'forget':
        return `${who} signed itself out`;
      default:
        return `${who}: access changed`;
    }
  },
  when,
},

  /** Teams and agent programs in the settings (web/src/lib/settings). */
  teams: {
  backends: {
    heading: 'Agents on this computer',
    intro: 'The AI coding programs Masthead can run your team on.',
    checkAgain: 'Check again',
    checking: 'Checking…',
    found: 'Ready',
    notFound: 'Not found',
    notReady: 'Not ready',
    version: (v: string) => `Version ${v}`,
    models: (n: number) => (n === 1 ? '1 model' : `${n} models`),
    install: (label: string) => `Install ${label}, then press “Check again”.`,
    signIn: (label: string) => `Sign in to ${label} in a terminal, then press “Check again”.`,
    tooOld: (label: string, min: string) => `This ${label} is too old. Update it to version ${min} or later, then press “Check again”.`,
    note: 'Note',
    none: 'No agent program was found on this computer yet.',
  },
  teams: {
    heading: 'Teams',
    intro: 'A team is the main assistant and the helpers it may bring in, one level each.',
    forNewChats: 'Team for new chats',
    moreInAdvanced: 'To change, copy or remove a team, turn on “Show team controls” above.',
    edit: (name: string) => `Edit ${name}`,
    close: 'Done',
    duplicate: 'Make a copy',
    remove: 'Remove team',
    removeConfirm: (name: string) => `Remove the team “${name}”? Chats that used it keep their history.`,
    kept: (name: string, chats: number) => `Kept “${name}”: ${chats === 1 ? '1 chat uses it' : `${chats} chats use it`}.`,
    reset: 'Reset to the built-in team',
    builtIn: 'Built in',
    copyOf: (name: string) => `${name} (copy)`,
    proposalTitle: 'A team for Codex is ready',
    proposalBody: 'Masthead put it together from the models your Codex offers. Use it as it is, or change it first.',
    useIt: 'Use it for new chats',
    changeFirst: 'Change it first',
    unusable: (backend: string) => `Needs ${backend}, which is not ready on this computer.`,
    levelNotReady: (n: number, backend: string) => `Level ${n} needs ${backend}, which is not ready on this computer; the rest of the team works.`,
    inUseConfirm: (name: string, chats: number) =>
      `${chats === 1 ? '1 chat uses' : `${chats} chats use`} the team “${name}”. Remove it anyway? Those chats keep working with the levels they have now.`,
    save: 'Save team',
    saved: 'Team saved.',
    cancel: 'Cancel',
    teamName: 'Team name',
  },
  level: {
    title: (n: number, model: string) => (n === 1 ? `Main assistant: ${model}` : `Level ${n} helper: ${model}`),
    /** In the team list, for a team whose levels run on different programs. */
    titleOn: (n: number, model: string, program: string) => `${n === 1 ? `Main assistant: ${model}` : `Level ${n} helper: ${model}`} (${program})`,
    name: 'Name',
    program: 'Runs on',
    perLevel: 'Choose a program for each level',
    programChanged: 'Chats already started keep the program they run on; new chats use the new one.',
    notReady: (program: string) => `${program} is not ready on this computer, so helpers on this level cannot start. The rest of the team works.`,
    model: 'Model',
    /** With automatic thinking on, the level's thinking time is the most it may use. */
    thinking: 'Longest thinking time',
    thinkingFixed: 'Thinking time',
    helpers: 'How many can work at once',
    helpersNone: 'There is always one main assistant.',
    light: 'Leave out connected services',
    lightHint: 'Agents on this level cannot use the services and tools you connected (such as a mail account), so they start faster and use less.',
    colour: 'Colour',
    add: 'Add a helper level',
    removeLevel: 'Remove this level',
    moveUp: 'Move up',
    moveDown: 'Move down',
    thinkingLevel: { low: 'Short', medium: 'Medium', high: 'Long', xhigh: 'Longest' } as Record<string, string>,
    colourName: { amber: 'Amber', violet: 'Violet', blue: 'Blue', teal: 'Teal', rose: 'Rose', green: 'Green', slate: 'Slate', orange: 'Orange' } as Record<string, string>,
  },
  problems: {
    noName: 'Give the team a name.',
    nameTaken: 'Another team already has this name.',
    noLevels: 'A team needs at least the main assistant.',
    tooMany: (max: number) => `A team can have at most ${max} levels.`,
    noModel: (n: number) => `Choose a model for level ${n}.`,
    modelGone: (n: number, model: string) => `Level ${n} uses ${model}, which this program no longer offers. Choose another model.`,
    thinkingNotOffered: (n: number) => `The model of level ${n} does not offer that thinking time. Choose a shorter one.`,
    helpersRange: (n: number, max: number) => `On level ${n}, from 0 to ${max} can work at once.`,
    helpersZero: (n: number) => `On level ${n}, none can work at once, so the levels after it would never start. Remove them or allow at least 1.`,
    programNotReady: (label: string) => `${label} is not ready on this computer, so this team cannot start yet.`,
  },
  chip: {
    // Read by people who have never heard of teams: say which AI does the work.
    label: (name: string) => `Uses ${name}`,
    menu: 'Choose which AI works on this chat',
  },
},

  folder: {
    dialog: 'Choose a folder',
    path: 'Folder path',
    empty: 'No folders inside.',
    cancel: 'Cancel',
    use: 'Use this folder',
    up: (where: string) => `‹ Up to ${where}`,
    drives: 'Drives',
  },

  wants: {
    Bash: 'wants to run a command',
    shell: 'wants to run a command',
    Write: 'wants to write a file',
    Edit: 'wants to edit a file',
    NotebookEdit: 'wants to edit a notebook',
    apply_patch: 'wants to change files',
    Read: 'wants to read a file',
    WebFetch: 'wants to fetch a web page',
    WebSearch: 'wants to search the web',
    other: (tool: string) => `wants to use ${tool}`,
  } as { [tool: string]: string | ((tool: string) => string); other: (tool: string) => string },

  /** File changes drawn as diffs (tool lines and approval cards), and shell commands. */
  diff: {
    /** Before a file's path: finished, happening now, and asked for (an approval card, or a failed call). */
    verb: {
      edit: ['Edited', 'Editing', 'Edit'],
      write: ['Wrote', 'Writing', 'Write'],
      create: ['Created', 'Creating', 'Create'],
      delete: ['Deleted', 'Deleting', 'Delete'],
      move: ['Moved', 'Moving', 'Move'],
      cell: ['Edited', 'Editing', 'Edit'],
    } as Record<string, readonly [string, string, string]>,
    /** Between a moved file's old and new path, for screen readers (an arrow is shown). */
    to: 'to',
    counts: (added: number, removed: number) => `+${added} −${removed}`,
    countsSaid: (added: number, removed: number) => `${plural(added, 'line', 'lines')} added, ${removed} removed`,
    lines: (n: number) => plural(n, 'line', 'lines'),
    /** Read out before each added or removed line (the page shows + and −). */
    added: 'Added:',
    removed: 'Removed:',
    fromLine: (n: number) => `Line ${n}`,
    skipped: 'Lines skipped',
    showAll: (n: number) => `Show all ${n} lines`,
    /** Some lines are past what the page keeps: the button says how many it can show of how many. */
    showFirst: (shown: number, total: number) => `Show the first ${shown} of ${total} lines`,
    notShown: (n: number) => `${plural(n, 'more line is', 'more lines are')} not shown here.`,
    binary: 'This file is not text, so it is not shown here.',
    empty: 'Empty file.',
    everyMatch: 'Applies to every match in the file.',
    /** On the closed tool line, after the counts. */
    everyMatchShort: 'every match',
    /** On the closed tool line: files left out of the counts. */
    notCounted: (n: number) => `${plural(n, 'non-text file', 'non-text files')} not counted`,
    /** Marks the part of a long line that is not drawn, before or after what is. */
    leftOut: (n: number) => `…${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'} left out…`,
    movedOnly: 'Moved, with no other change.',
    /** An edit none of whose lines change. */
    only: {
      endings: 'Only line endings change.',
      addsBreak: 'Adds a line break at the end.',
      removesBreak: 'Removes the line break at the end.',
      nothing: 'No change.',
    },
    lineEnding: { crlf: 'CRLF', none: 'No line break' },
    spaces: 'Some lines differ only in spaces or tabs. In those lines · is a space and → is a tab.',
    /** A failed or denied change on its closed line: what it would have done (several files). */
    changeFiles: (n: number) => `Change ${n} files`,
    hiddenChange: 'This change contains hidden characters, shown as ⟨U+…⟩.',
    hiddenCommand: 'This command contains hidden characters, shown as ⟨U+…⟩.',
    /** Above the card's buttons (and in the opened tool line) when a line is shortened or lines are left out. */
    partial: 'Not all of this change is shown here. Show details has all of it.',
    replacesWhole: 'Replaces the whole file if it already exists.',
    cell: {
      replace: (id?: string) => (id ? `New text for cell ${id}` : 'New text for a cell'),
      insert: (id?: string) => (id ? `New cell after cell ${id}` : 'New cell at the top'),
      delete: (id?: string) => (id ? `Delete cell ${id}` : 'Delete a cell'),
    },
    grantRoot: (root: string) => `Also asks to write anywhere in ${root} for the rest of this session.`,
    region: 'Changes',
    command: 'Command',
    inFolder: (cwd: string) => `In ${cwd}`,
  },

  /** How long a helper has been on what it is doing (team outline, the chat's "waiting for" line); the lead's open question. */
  progress: {
    underMinute: 'under 1 min',
    minutes: (m: number) => `${m} min`,
    hours: (h: number, m: number) => (m > 0 ? `${h} h ${m} min` : `${h} h`),
    /** Only a lower bound is known (the page opened while it was already at it). */
    over: (span: string) => `over ${span}`,
    /** Appended to what an agent is doing. */
    sep: ' · ',
    quietFor: (span: string) => `Nothing new for ${span}`,
    waitingNames: (count: string, names: string) => `${count}: ${names}`,
    showHelpers: 'Show what each helper is doing',
    hideHelpers: 'Hide what each helper is doing',
    openChat: (name: string) => `Open ${name}'s chat`,
    awaitingAnswer: 'Waiting for your answer',
    awaitingTitle: (name: string) => `${name} asked you a question. Show it`,
  },

  /** The team outline's preview of an agent's latest lines. */
  preview: {
    reportFrom: (name: string) => `Report from ${name}`,
    messageFrom: (name: string) => `Message from ${name}`,
    thinking: 'Thinking…',
  },

  compact: {
    setting: 'Tidy the team automatically',
    chatSetting: 'Tidy this chat’s team automatically',
    settingHelp: 'When many helpers have finished, Masthead archives the ones no longer needed and frees up memory, then tells you what it did. Archived helpers can still be read and brought back. Turn this off to be asked first.',
    cardTitle: 'Tidy the team?',
    cardIntro: (keep: number, archive: number) => `Keep ${keep}, archive ${archive}. Archived helpers leave the team list; you can still read them and bring them back.`,
    forced: 'Stays: still working, or needed by a helper that stays',
    why: (why: string) => `Why: ${why}`,
    noteFrom: (name: string) => `${name} says:`,
    confirm: 'Tidy up',
    cancel: 'Not now',
    working: 'Tidying the team…',
    progress: (done: number, total: number) => `Tidying the team… ${done} of ${total}`,
    asking: 'Tidying the team: deciding who to keep…',
    archiving: 'Tidying the team: archiving finished helpers…',
    stop: 'Cancel',
    failed: (names: string) => `Could not tidy: ${names}`,
    archivedRow: (n: number) => `Archived helpers (${n})`,
    archivedWhen: (when: string) => `archived ${when}`,
    archivedLabel: 'Archived',
    archivedNote: 'This helper was archived when the team was tidied. You can read its chat; to give it work again, restore it.',
    restore: 'Restore',
    restoreTitle: 'Bring this helper back into the team',
    slashCompact: '/compact',
    slashCompactHelp: 'Tidy the team now: archive finished helpers and free up memory',
    /** The memory size setting (Settings.compactTokens), shown below "Tidy the team automatically". */
    tokens: 'Tidy an assistant’s memory when it reaches',
    tokensChoice: (amount: string) => `${amount} tokens`,
    tokensDefault: (amount: string) => `${amount} tokens (default)`,
    tokensHelp: 'With automatic tidying on, Masthead checks the main assistant at the end of a reply and helpers between jobs. With it off, this size helps the main assistant decide when to suggest /compact.',
    /** The tidying history in the team panel (store.compactHistory). */
    historyLast: (when: string, what: string) => `Last tidied ${when}: ${what}`,
    historyArchived: (n: number) => `archived ${n}`,
    historyCompacted: (n: number) => `compacted ${n}`,
    historyFailedCount: (n: number) => `${n} could not be compacted`,
    historyNothing: 'nothing to do',
    historyCancelled: 'cancelled',
    historyList: 'Earlier tidying',
    historyArchivedNames: (names: string) => `Archived: ${names}`,
    historyCompactedNames: (names: string) => `Compacted: ${names}`,
    historyFailedOne: (name: string, why: string) => `${name} could not be compacted: ${why}`,
    historyTook: (ms: number) => {
      const s = Math.max(0, Math.round(ms / 1000));
      return `took ${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`}`;
    },
    /** What set a run off (CompactTrigger). */
    triggers: {
      person: 'Someone sent /compact',
      'turn-end': 'The main assistant finished a reply',
      report: 'A helper’s report reached the main assistant',
      finished: 'A helper finished its work',
      timer: 'A regular check while the team worked',
      'helper-memory': 'A helper’s memory was full',
    } as Record<string, string>,
  },

  /** The card when Masthead holds back messages between agents (0.3.0, meta.messageGuard). */
  guard: {
    title: 'Messages between agents held back',
    loop: (a: string, b: string, n: number) => `${a} and ${b} sent each other ${n} messages in 10 minutes, which looks like a loop, so Masthead stopped passing them on.`,
    rate: (limit: number) => `Agents in this chat sent more than ${limit} messages in a minute, so Masthead is holding some back.`,
    more: (pairs: number, held: number) => `${plural(pairs, 'more pair', 'more pairs')} stopped for the same reason (${held} held back).`,
    held: (n: number, time: string) => `${plural(n, 'message', 'messages')} held back, the last at ${time}.`,
    help: 'Allow more lets them carry on and doubles the limit for this chat.',
    allow: 'Allow more',
  },

  /** The message box's menus: `/` for commands, `@` for files. */
  menus: {
    commands: 'Commands',
    files: 'Files in this chat’s folder',
    looking: 'Looking…',
    lookingCommands: 'Looking for more commands…',
    commandsUnavailable: 'The command list is temporarily unavailable.',
    noFiles: 'No matching files',
    fileError: (reason: string) => `Could not search files: ${reason}`,
    announcement: (status: string) => `Suggestions: ${status}`,
    more: 'More files match: keep typing to narrow it down',
    found: (n: number) => (n === 1 ? '1 suggestion' : `${n} suggestions`),
  },

  errors: {
    notConnected: "Masthead isn't answering. Check that it is running, then try again.",
  },
} as const;

/**
 * Server messages rewritten into plain words with one next action. Anything not listed is shown as
 * the server wrote it.
 */
export function friendlyError(message: string): string {
  const known: [RegExp, string][] = [
    [/^The message is too long\.?$/, 'That message is too long to send (over 400,000 characters). Put the text in a file in the folder and mention its name.'],
    [/^That conversation no longer exists\.?$/, 'This chat was deleted in another window. Pick another chat or start a new one.'],
    [/^The message is empty\.?$/, 'Type a message first.'],
    [/^Unsupported image\.?$/, 'That picture could not be used. Only PNG, JPEG, GIF and WebP pictures can be attached.'],
    [/is not a folder\.?$/, `${message.replace(/\.$/, '')}. Choose another folder under the message box.`],
  ];
  for (const [re, text] of known) if (re.test(message)) return text;
  return message;
}

/**
 * A program's name for people, when the server's list does not have it (not installed): never the id.
 */
export function programName(id: string, label?: string): string {
  if (label) return label;
  const known: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', fake: 'the test program' };
  return known[id] ?? id.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Whose usage limit a notice is about: its program as `noticeProgram` finds it (the rule the usage meter
 * and the server use), "Claude" for Claude Code, else the program's name (`label` gives its label).
 */
export function planName(n: Pick<RateLimitNotice, 'backend' | 'type'>, label?: (id: string) => string | undefined): string {
  const id = noticeProgram(n);
  return id === 'claude-code' ? 'Claude' : programName(id, label?.(id));
}

/**
 * A "When to ask you" choice in words; `short` for the line under the message box. `inherit` follows
 * the programs' own settings, so it names the programs the teams run on (`programs`, by name): one
 * program by its name, more than one as "each program", none as Claude Code (the default team).
 */
export function askWords(mode: string, programs: readonly string[], short = false): string {
  if (mode === 'inherit') {
    if (programs.length > 1) return short ? T.settings.askInheritEachShort : T.settings.askInheritEach;
    const name = programs[0] ?? programName('claude-code');
    return short ? T.settings.askInheritShort(name) : T.settings.askInherit(name);
  }
  return (short ? T.settings.askShort : T.settings.askChoices)[mode] ?? mode;
}

/** The connected-services notice for these teams (their names): “A”, “B” and “C”. */
export function leanNoticeBody(teams: readonly string[]): string {
  const names = teams.map((t) => `“${t}”`);
  const list = names.length > 1 ? T.leanNotice.and(names.slice(0, -1).join(', '), names.at(-1)!) : (names[0] ?? '');
  return T.leanNotice.body(list, names.length > 1);
}
