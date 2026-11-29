import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FolderCheckEntry, FolderCheckProgram, FolderCheckRequest, Settings } from '../../shared/protocol.js';
import { canReviewFolder } from '../remote/authorise.js';
import { codexConfigEntries, scanFolder } from '../settings/folder-check.js';
import { ClientError, type Client } from './clients.js';

type Snapshot = ReturnType<typeof scanFolder>;
export type FolderChecksState = Record<string, Record<string, string>>;

export const FOLDER_NOT_REVIEWED = 'Review this folder’s startup settings in a current Masthead page with permission to do everything.';

export function folderProgram(id: string): FolderCheckProgram | undefined {
  return id === 'claude-code' || id === 'codex' ? id : undefined;
}

function folderKey(cwd: string, program: FolderCheckProgram): string {
  return JSON.stringify([cwd, program]);
}

function read(cwd: string, program: FolderCheckProgram): Snapshot {
  try {
    return scanFolder(cwd, [program]);
  } catch {
    throw new ClientError('refused', 'Masthead could not check the startup settings for this folder. Make sure the folder is available and try again.');
  }
}

function hashesOf(entries: Snapshot['entries']): Record<string, string> {
  return Object.fromEntries(entries.map((entry) => [entry.key, entry.fingerprint]));
}

/** The first upgrade accepts each saved folder's current contents for the programs its chat uses. */
export function grandfatherFolders(targets: Iterable<{ cwd: string; program: FolderCheckProgram }>): FolderChecksState {
  const accepted: FolderChecksState = {};
  for (const { cwd, program } of targets) {
    if (Object.hasOwn(accepted, folderKey(cwd, program))) continue;
    try {
      const snapshot = read(cwd, program);
      accepted[folderKey(snapshot.cwd, program)] = hashesOf(snapshot.entries.filter((entry) => entry.kind !== 'unreadable'));
    } catch {
      // A moved or unreadable folder stays unchecked and will need review when available again.
    }
  }
  return accepted;
}

interface Review {
  request: FolderCheckRequest;
  source: string;
  program: FolderCheckProgram;
  signature: string;
  owner?: Client;
  waiting: Set<(trust: boolean) => void>;
}

interface FolderChecksHost {
  accepted(): FolderChecksState;
  save(accepted: FolderChecksState): void;
  mode(): Settings['permissionMode'];
  projectConfig(cwd: string): Promise<Map<string, Record<string, unknown>>> | undefined;
  show(request: FolderCheckRequest, owner?: Client): void;
  close(request: FolderCheckRequest, trusted: boolean, owner?: Client): void;
}

/** In-memory reviews hold work until an authorised person answers. Only exact content hashes are saved. */
export class FolderChecks {
  private reviews = new Map<string, Review>();
  private codexLayers = new Map<string, {
    fingerprint: string;
    entries?: Map<string, Snapshot['entries']>;
    pending?: Promise<void>;
  }>();

  constructor(private host: FolderChecksHost) {}

  visible(client: Client): FolderCheckRequest[] {
    return [...this.reviews.values()].filter((review) => !review.owner || review.owner === client).map((review) => review.request);
  }

  private prepare(snapshot: Snapshot): Promise<void> | undefined {
    if (!snapshot.entries.some((entry) => entry.needsConfig)) return;
    if (snapshot.entries.some((entry) => entry.kind === 'unreadable')) return;
    const current = this.codexLayers.get(snapshot.cwd);
    if (current?.fingerprint === snapshot.fingerprint) return current.pending;
    const next: NonNullable<typeof current> = { fingerprint: snapshot.fingerprint };
    const lookup = this.host.projectConfig(snapshot.cwd);
    if (lookup) {
      next.pending = lookup.then((layers) => {
        next.entries = new Map(snapshot.entries.filter((entry) => entry.needsConfig).map((entry) =>
          [entry.path, codexConfigEntries(entry, layers.get(dirname(entry.path)))]));
      }).catch(() => {}).finally(() => { delete next.pending; });
    }
    this.codexLayers.set(snapshot.cwd, next);
    if (this.codexLayers.size > 64) this.codexLayers.delete(this.codexLayers.keys().next().value!);
    return next.pending;
  }

  private inspect(snapshot: Snapshot, program: FolderCheckProgram, convId?: string) {
    const folder = folderKey(snapshot.cwd, program);
    const mode = this.host.mode();
    const codexTrust = program === 'codex' && mode !== 'inherit';
    const accepted = this.host.accepted()[folder];
    const layerCache = this.codexLayers.get(snapshot.cwd);
    const parsed = layerCache?.fingerprint === snapshot.fingerprint ? layerCache.entries : undefined;
    const entries = snapshot.entries.flatMap((entry) => {
      if (!entry.needsConfig) return [entry];
      const items = parsed?.get(entry.path) ?? codexConfigEntries(entry, undefined);
      // An upgrade baseline includes the raw file fingerprint. If those exact bytes are still in
      // place, the saved chat already accepted the parsed items, except for unreadable settings.
      if (accepted && Object.hasOwn(accepted, entry.key) && accepted[entry.key] === entry.fingerprint) {
        return items.filter((item) => item.kind === 'unreadable');
      }
      return items;
    }).filter((entry) =>
      (mode === 'inherit' || !entry.inheritOnly) && (mode !== 'bypassPermissions' || (entry.kind !== 'permissions' && entry.kind !== 'rules')));
    const changes: FolderCheckEntry[] = [];
    for (const { key, fingerprint, inheritOnly: _, needsConfig: _raw, ...entry } of entries) {
      const prior = accepted && Object.hasOwn(accepted, key) ? accepted[key] : undefined;
      if (entry.kind !== 'unreadable' && prior === fingerprint) continue;
      changes.push({ ...entry, change: prior ? 'changed' : 'new' });
    }
    const blocked = changes.some((entry) => entry.kind === 'unreadable');
    const request = { id: randomUUID(), cwd: snapshot.cwd, entries: changes, programs: [program], ...(convId ? { convId } : {}), ...(codexTrust ? { codexTrust: true as const } : {}), ...(blocked ? { blocked: true as const } : {}) };
    const signature = JSON.stringify([folder, codexTrust, snapshot.fingerprint, hashesOf(entries)]);
    return { folder, request, signature, entries };
  }

  /** A discovery probe may never start a program in a folder that is waiting for consent. */
  reviewedFolder(source: string, program: FolderCheckProgram): string | undefined {
    try {
      const { request } = this.inspect(read(source, program), program);
      return request.entries.length ? undefined : request.cwd;
    } catch {
      return undefined;
    }
  }

  /** Before a launch, return its exact cwd and an answer promise only if review is required. */
  check(source: string, program: FolderCheckProgram, options: { convId?: string; owner?: Client; signal?: AbortSignal; canReview?: boolean; client?: Client; ref?: string } = {}): { cwd: string; answer?: Promise<boolean> } {
    const { convId, owner, signal } = options;
    const snapshot = read(source, program);
    if (signal?.aborted) return { cwd: snapshot.cwd, answer: Promise.resolve(false) };
    const preparing = this.prepare(snapshot);
    if (preparing) {
      const answer = preparing.then(() => this.check(source, program, options).answer ?? true);
      return { cwd: snapshot.cwd, answer };
    }
    const { request, signature } = this.inspect(snapshot, program, convId);
    if (!request.entries.length) return { cwd: request.cwd };
    if (options.canReview === false) throw new ClientError('refused', FOLDER_NOT_REVIEWED);

    let review = [...this.reviews.values()].find((r) => r.source === source && r.program === program && r.request.convId === convId && r.owner === owner);
    if (!review) {
      review = { request, source, program, signature, owner, waiting: new Set() };
      this.reviews.set(request.id, review);
      this.host.show(request, owner);
    } else if (review.signature !== signature) {
      this.refresh(review, request, signature);
    }
    if (options.ref && options.client) options.client.send({ t: 'folder_check', check: review.request, ref: options.ref });
    const pending = review;
    const answer = new Promise<boolean>((resolve) => {
      const abort = () => {
        finish(false);
        pending.waiting.delete(finish);
        if (pending.waiting.size === 0) this.finish(pending, false);
      };
      const finish = (trust: boolean) => {
        signal?.removeEventListener('abort', abort);
        resolve(trust);
      };
      pending.waiting.add(finish);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
    return { cwd: request.cwd, answer };
  }

  answer(id: string, trust: boolean, client: Client): void | Promise<void> {
    if (!canReviewFolder(client.role)) throw new ClientError('refused', 'This device may not answer folder checks.');
    const review = this.reviews.get(id);
    if (!review || (review.owner && review.owner !== client)) throw new ClientError('not_found', 'This folder check is no longer open.');
    if (!trust) return this.finish(review, false);

    const snapshot = read(review.source, review.program);
    const preparing = this.prepare(snapshot);
    if (preparing) return preparing.then(() => this.answer(id, trust, client));
    const latest = this.inspect(snapshot, review.program, review.request.convId);
    if (latest.signature !== review.signature) {
      if (latest.request.cwd === review.request.cwd && !latest.request.entries.length) return this.finish(review, true);
      this.refresh(review, latest.request, latest.signature);
      throw new ClientError('refused', 'The folder’s startup settings changed. Review the current list.');
    }
    if (latest.request.blocked) throw new ClientError('refused', 'Masthead could not read all the startup settings. Fix the listed files before starting.');
    this.host.save({ ...this.host.accepted(), [latest.folder]: { ...this.host.accepted()[latest.folder], ...hashesOf(latest.entries) } });
    this.finish(review, true);
  }

  cancelConversation(id: string): void {
    for (const review of this.reviews.values()) if (review.request.convId === id) this.finish(review, false);
  }

  private refresh(review: Review, request: FolderCheckRequest, signature: string): void {
    const old = review.request;
    this.reviews.delete(old.id);
    review.request = request;
    review.signature = signature;
    this.reviews.set(request.id, review);
    this.host.show(request, review.owner);
    this.host.close(old, false, review.owner);
  }

  private finish(review: Review, trusted: boolean): void {
    if (!this.reviews.delete(review.request.id)) return;
    this.host.close(review.request, trusted, review.owner);
    for (const waiting of review.waiting) waiting(trusted);
    review.waiting.clear();
  }
}
