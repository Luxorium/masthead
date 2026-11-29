// Protocol state for the terminal. Transport, input and rendering live elsewhere.
import type { AgentInfo, ConversationMeta, Draft, FolderCheckRequest, Item, PermissionRequest, TeamProfile } from '../../shared/protocol.js';
import type { BackendStatusV2, ClientMsgV2, ServerMsgV2 } from '../../shared/protocol-v2.js';

export type TerminalPending =
  | { kind: 'permission' | 'question'; request: PermissionRequest }
  | { kind: 'folder'; check: FolderCheckRequest };

export interface TerminalState {
  ready: boolean;
  conversations: ConversationMeta[];
  profiles: TeamProfile[];
  defaultProfile: string | null;
  backends: BackendStatusV2[];
  convId: string | null;
  agentId: string | null;
  agents: AgentInfo[];
  items: Item[];
  draft: Draft | null;
  page: { cursor: number | null; more: boolean; loading: boolean };
  pending: TerminalPending[];
  error: string | null;
  status: string | null;
  failedSend: { ref: string; text: string; convId: string | null; agentId: string | null } | null;
}

type Page = { items: Item[]; cursor: number | null; more: boolean; loading: boolean; loaded: boolean };
type SendOptions = { cwd?: string; profile?: string };
type DecisionOptions = { answers?: Record<string, string>; message?: string; standing?: string };
const PAGE_SIZE = 50;

export class TerminalSession {
  readonly state: TerminalState = { ready: false, conversations: [], profiles: [], defaultProfile: null, backends: [], convId: null, agentId: null, agents: [], items: [], draft: null, page: { cursor: null, more: false, loading: false }, pending: [], error: null, status: null, failedSend: null };
  private epoch: string | null = null;
  private seq = 0;
  private syncing = false;
  private drafts = new Map<string, { draft: Draft; dseq: number }>();
  private draftSync = new Set<string>();
  private pages = new Map<string, Page>();
  private requests: PermissionRequest[] = [];
  private folders: FolderCheckRequest[] = [];
  private counter = 0;
  private creating: string | null = null;
  private sendRefs = new Map<string, { text: string; convId: string | null; agentId: string | null }>();

  constructor(private readonly send: (msg: ClientMsgV2) => void) {}

  start(): void {
    this.state.ready = false;
    this.state.status = 'Connecting';
    this.send({ t: 'hello', protocol: 2, caps: ['drafts-delta', 'items-paging', 'resync', 'folder-check'] });
  }

  selectConversation(id: string): void {
    if (this.creating) { this.fail('Finish or cancel the pending new conversation first.'); return; }
    if (!this.state.conversations.some(c => c.id === id)) { this.fail('That conversation is no longer available.'); return; }
    if (this.state.convId === id) return;
    if (this.state.convId) this.send({ t: 'unsubscribe', convId: this.state.convId });
    this.state.convId = id;
    this.sendRefs.clear();
    this.state.agentId = null;
    this.state.agents = [];
    this.requests = [];
    this.resetTranscript();
    this.refresh();
    this.send({ t: 'subscribe', convId: id });
  }

  selectAgent(id: string): void {
    if (!this.state.convId || !this.state.agents.some(a => a.id === id)) { this.fail('That agent is no longer available.'); return; }
    this.state.agentId = id;
    this.refresh();
    this.load(id);
  }

  newConversation(): boolean {
    if (this.creating) { this.fail('Finish or cancel the pending new conversation first.'); return false; }
    if (this.state.convId) this.send({ t: 'unsubscribe', convId: this.state.convId });
    this.state.convId = null;
    this.sendRefs.clear();
    this.state.agentId = null;
    this.state.agents = [];
    this.requests = [];
    this.resetTranscript();
    this.state.error = null;
    this.refresh();
    return true;
  }

  sendMessage(text: string, options: SendOptions = {}): string | null {
    if (!text.trim()) { this.fail('The message is empty.'); return null; }
    if (!this.state.ready) { this.fail('Not connected.'); return null; }
    if (!this.state.convId && this.creating) { this.fail('A new conversation is already starting.'); return null; }
    const ref = `terminal-${++this.counter}`;
    const convId = this.state.convId;
    const agentId = this.state.agentId;
    this.sendRefs.set(ref, { text, convId, agentId });
    while (this.sendRefs.size > 32) this.sendRefs.delete(this.sendRefs.keys().next().value!);
    if (!convId) this.creating = ref;
    this.state.error = null;
    this.state.failedSend = null;
    this.state.status = convId ? 'Sending' : 'Starting conversation';
    this.send({ t: 'send', convId, text, ref, ...(convId && agentId ? { agentId } : {}), ...(!convId && options.cwd ? { cwd: options.cwd } : {}), ...(!convId && options.profile ? { profile: options.profile } : {}) });
    return ref;
  }

  older(): void {
    const id = this.state.agentId;
    const page = id && this.pages.get(id);
    if (!id || !page || page.loading || !page.more || page.cursor === null || !this.state.convId) return;
    page.loading = true;
    this.refresh();
    this.send({ t: 'items', convId: this.state.convId, agentId: id, before: page.cursor, limit: PAGE_SIZE });
  }

  stop(): void {
    if (!this.state.convId) { this.fail('No conversation selected.'); return; }
    this.send({ t: 'stop_all', convId: this.state.convId });
  }

  decide(id: string, decision: 'allow' | 'always' | 'deny', options: DecisionOptions = {}): void {
    if (!this.requests.some(r => r.id === id && r.convId === this.state.convId)) { this.fail('That request is no longer open in this conversation.'); return; }
    this.send({ t: 'permission', requestId: id, decision, ...options });
  }

  answerFolder(id: string, decision: 'trust' | 'cancel'): void {
    if (!this.state.pending.some(p => p.kind === 'folder' && p.check.id === id)) { this.fail('That folder check is no longer open.'); return; }
    this.send({ t: 'folder_check_answer', id, decision });
  }

  receive(msg: ServerMsgV2): void {
    if (msg.t === 'state') {
      if (!('protocol' in msg) || msg.protocol !== 2) return;
      const wasReady = this.state.ready;
      const changedEpoch = this.epoch !== null && this.epoch !== msg.epoch;
      this.epoch = msg.epoch;
      this.state.ready = true;
      this.state.status = null;
      this.state.conversations = Array.isArray(msg.state.conversations) ? msg.state.conversations as ConversationMeta[] : [];
      const settings = msg.state.settings as { profiles?: TeamProfile[]; defaultProfile?: string } | undefined;
      this.state.profiles = Array.isArray(settings?.profiles) ? settings.profiles : [];
      this.state.defaultProfile = typeof settings?.defaultProfile === 'string' ? settings.defaultProfile : null;
      this.state.backends = Array.isArray(msg.state.backends) ? msg.state.backends : [];
      this.folders = Array.isArray(msg.state.folderChecks) ? msg.state.folderChecks as FolderCheckRequest[] : [];
      if (this.state.convId && !this.state.conversations.some(c => c.id === this.state.convId)) this.newConversation();
      if (this.state.convId && wasReady === false) {
        if (changedEpoch) { this.resetTranscript(); this.send({ t: 'subscribe', convId: this.state.convId }); }
        else this.send({ t: 'subscribe', convId: this.state.convId, since: this.seq, epoch: msg.epoch });
      }
      this.refresh();
      return;
    }
    if (msg.t === 'conversations') {
      this.state.conversations = msg.conversations;
      this.refresh();
      return;
    }
    if (msg.t === 'settings') {
      this.state.profiles = msg.settings.profiles;
      this.state.defaultProfile = msg.settings.defaultProfile;
      return;
    }
    if (msg.t === 'backends') { this.state.backends = msg.backends; return; }
    if (msg.t === 'created') {
      if (msg.ref) this.sendRefs.delete(msg.ref);
      if (msg.ref && msg.ref === this.creating) {
        this.creating = null;
        this.state.status = null;
        // `created` precedes the conversations broadcast; subscribe even before that list arrives.
        if (this.state.convId) this.send({ t: 'unsubscribe', convId: this.state.convId });
        this.state.convId = msg.convId;
        this.state.agentId = null;
        this.state.agents = [];
        this.requests = [];
        this.resetTranscript();
        this.refresh();
        this.send({ t: 'subscribe', convId: msg.convId });
      }
      return;
    }
    if (msg.t === 'error') {
      if (msg.ref) {
        if (this.creating === msg.ref) this.creating = null;
        const failed = this.sendRefs.get(msg.ref);
        if (failed) this.state.failedSend = { ref: msg.ref, ...failed };
        this.sendRefs.delete(msg.ref);
      }
      for (const page of this.pages.values()) page.loading = false;
      this.fail(msg.message);
      this.refresh();
      return;
    }
    if (msg.t === 'folder_check') {
      this.folders = [...this.folders.filter(c => c.id !== msg.check.id), msg.check];
      this.refresh(); return;
    }
    if (msg.t === 'folder_check_resolved') {
      this.folders = this.folders.filter(c => c.id !== msg.id);
      this.refresh(); return;
    }
    if (msg.t === 'permission_resolved') {
      this.requests = this.requests.filter(r => r.id !== msg.requestId);
      this.refresh(); return;
    }
    if (msg.t === 'deleted') {
      this.state.conversations = this.state.conversations.filter(c => c.id !== msg.convId);
      if (this.state.convId === msg.convId) this.newConversation();
      return;
    }
    if (msg.t === 'resync') {
      if (msg.convId === this.state.convId) { this.resetTranscript(); this.sendRefs.clear(); this.state.status = 'Refreshing conversation'; }
      return;
    }
    if (msg.t === 'conversation') {
      if (msg.conv.id !== this.state.convId || !('seq' in msg)) return;
      this.seq = msg.seq;
      this.syncing = false;
      this.state.agents = msg.agents;
      this.requests = msg.pending;
      this.drafts.clear();
      this.draftSync.clear();
      for (const [id, d] of Object.entries(msg.drafts)) this.drafts.set(id, { draft: { kind: d.kind, text: d.text }, dseq: d.dseq });
      const i = this.state.conversations.findIndex(c => c.id === msg.conv.id);
      if (i < 0) this.state.conversations = [msg.conv, ...this.state.conversations];
      else this.state.conversations = this.state.conversations.map(c => c.id === msg.conv.id ? msg.conv : c);
      if (!this.state.agentId || !msg.agents.some(a => a.id === this.state.agentId)) this.state.agentId = msg.conv.leadId;
      this.state.status = null;
      this.refresh();
      this.load(this.state.agentId);
      return;
    }
    if (msg.t === 'items') {
      if (msg.convId !== this.state.convId) return;
      const page = this.pages.get(msg.agentId);
      if (!page || !page.loading) return;
      const existing = new Map(page.items.map(i => [i.id, i]));
      const incoming = msg.items.filter(i => !existing.has(i.id));
      page.items = [...incoming, ...page.items];
      page.cursor = msg.cursor ?? null; page.more = !!msg.more; page.loading = false; page.loaded = true;
      this.refresh(); return;
    }
    if (msg.t === 'item_full') {
      if (msg.convId !== this.state.convId) return;
      const page = this.pages.get(msg.agentId);
      const i = page?.items.findIndex(item => item.id === msg.item.id) ?? -1;
      if (page && i >= 0) page.items[i] = msg.item;
      this.refresh(); return;
    }
    // A draft_sync response carries the current ring seq, even when it is not a new event.
    const isSync = (msg.t === 'draft' || msg.t === 'draft_end') && this.draftSync.has(msg.agentId) && ('text' in msg || msg.t === 'draft_end');
    if ('seq' in msg && typeof msg.seq === 'number') {
      const conv = msg.t === 'agent' ? msg.agent.convId : msg.t === 'permission_request' ? msg.request.convId : 'convId' in msg ? msg.convId : null;
      if (conv !== this.state.convId) return;
      if (!isSync && msg.seq <= this.seq) return;
      if (!isSync && msg.seq > this.seq + 1) {
        if (!this.syncing && this.state.convId) {
          this.syncing = true;
          this.send({ t: 'subscribe', convId: this.state.convId, since: this.seq, ...(this.epoch ? { epoch: this.epoch } : {}) });
        }
        return;
      }
      if (!isSync) { this.seq = msg.seq; this.syncing = false; }
    }
    switch (msg.t) {
      case 'agent':
        if (msg.agent.convId === this.state.convId) {
          const i = this.state.agents.findIndex(a => a.id === msg.agent.id);
          if (i < 0) this.state.agents = [...this.state.agents, msg.agent];
          else this.state.agents = this.state.agents.map(a => a.id === msg.agent.id ? msg.agent : a);
        }
        break;
      case 'item': {
        if (msg.convId !== this.state.convId) break;
        const page = this.pages.get(msg.agentId);
        if (page) {
          const i = page.items.findIndex(item => item.id === msg.item.id);
          if (i < 0) page.items.push(msg.item); else page.items[i] = msg.item;
        }
        if ('truncated' in msg && msg.truncated) this.send({ t: 'item_full', convId: msg.convId, agentId: msg.agentId, itemId: msg.item.id });
        if (msg.item.kind === 'notice' && msg.item.level === 'error') this.fail(msg.item.text);
        if (msg.item.kind === 'user') {
          for (const [ref, sent] of this.sendRefs) if (sent.convId === msg.convId && sent.agentId === msg.agentId && sent.text === msg.item.text) { this.sendRefs.delete(ref); this.state.status = null; break; }
        }
        break;
      }
      case 'draft': {
        if (msg.convId !== this.state.convId) break;
        if (!('dseq' in msg)) { if (msg.draft) this.drafts.set(msg.agentId, { draft: msg.draft, dseq: 0 }); else this.drafts.delete(msg.agentId); break; }
        const prev = this.drafts.get(msg.agentId);
        if (typeof msg.text === 'string') { this.drafts.set(msg.agentId, { draft: { kind: msg.kind, text: msg.text }, dseq: msg.dseq }); this.draftSync.delete(msg.agentId); }
        else if (msg.dseq === 1) this.drafts.set(msg.agentId, { draft: { kind: msg.kind, text: msg.append ?? '' }, dseq: 1 });
        else if (prev && msg.dseq === prev.dseq + 1) this.drafts.set(msg.agentId, { draft: { kind: msg.kind, text: prev.draft.text + (msg.append ?? '') }, dseq: msg.dseq });
        else if (!this.draftSync.has(msg.agentId)) { this.draftSync.add(msg.agentId); this.send({ t: 'draft_sync', convId: msg.convId, agentId: msg.agentId }); }
        break;
      }
      case 'draft_end':
        if (msg.convId === this.state.convId) { this.drafts.delete(msg.agentId); this.draftSync.delete(msg.agentId); }
        break;
      case 'permission_request':
        if (msg.request.convId === this.state.convId) this.requests = [...this.requests.filter(r => r.id !== msg.request.id), msg.request];
        break;
    }
    this.refresh();
  }

  private fail(message: string): void { this.state.error = message; this.state.status = null; }
  private resetTranscript(): void { this.seq = 0; this.syncing = false; this.pages.clear(); this.drafts.clear(); this.draftSync.clear(); }
  private load(agentId: string): void {
    if (!this.state.convId || !agentId) return;
    let page = this.pages.get(agentId);
    if (!page) { page = { items: [], cursor: null, more: false, loading: false, loaded: false }; this.pages.set(agentId, page); }
    if (page.loaded || page.loading) return;
    page.loading = true;
    this.refresh();
    this.send({ t: 'items', convId: this.state.convId, agentId, limit: PAGE_SIZE });
  }
  private refresh(): void {
    const id = this.state.agentId;
    const page = id ? this.pages.get(id) : undefined;
    this.state.items = page?.items ?? [];
    this.state.page = { cursor: page?.cursor ?? null, more: page?.more ?? false, loading: page?.loading ?? false };
    this.state.draft = id ? this.drafts.get(id)?.draft ?? null : null;
    this.state.pending = [
      ...this.requests.filter(r => r.convId === this.state.convId).map(request => ({ kind: request.kind, request } as TerminalPending)),
      ...this.folders.filter(c => c.convId ? c.convId === this.state.convId : this.state.convId === null).map(check => ({ kind: 'folder' as const, check })),
    ];
  }
}
