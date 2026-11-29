// Read-only inventory of project settings. Source files are never executed.
// This is a bounded snapshot, not a lock: callers must recheck at the point of use.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { FolderCheckEntry } from '../../shared/protocol.js';

type Program = FolderCheckEntry['program'];
type Kind = FolderCheckEntry['kind'];
export type ScannedFolderCheckEntry = FolderCheckEntry & { key: string; fingerprint: string; detail?: string; inheritOnly?: true; needsConfig?: true };
const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_NODES = 2048;
const MAX_DEPTH = 8;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function command(value: unknown): string | undefined {
  const entry = object(value);
  if (typeof entry?.command !== 'string') return;
  const args = Array.isArray(entry.args) ? entry.args.map((arg) => JSON.stringify(arg)).join(' ') : '';
  return args ? `${entry.command} ${args}` : entry.command;
}

function address(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.search) return value;
    url.username = '';
    url.password = '';
    url.search = '';
    return `${url.href} (credentials or query omitted)`;
  } catch {
    return value;
  }
}

function service(name: string, value: unknown): string {
  const endpoint = command(value) ?? address(object(value)?.url);
  return endpoint ? `${name} — ${endpoint}` : name;
}

/** Check project-local program settings without invoking either program or Git. */
export function scanFolder(cwd: string, programs: readonly string[]): { cwd: string; fingerprint: string; entries: ScannedFolderCheckEntry[] } {
  const root = realpathSync(cwd);
  if (!statSync(root).isDirectory()) throw new Error('Folder is not a directory');
  const selected: Program[] = (['claude-code', 'codex'] as const).filter((p) => programs.includes(p));
  type Finding = { kind: Kind; id: string; value?: unknown; detail?: string; inheritOnly?: true; needsConfig?: true };
  const entries: ScannedFolderCheckEntry[] = [];
  const records: string[] = [];
  let total = 0;
  let nodes = 0;
  const record = (...parts: string[]) => records.push(JSON.stringify(parts));
  const add = (program: Program, file: string, finding: Finding, digest: string) => {
    const key = JSON.stringify([program, file, finding.kind, finding.id]);
    const fingerprint = createHash('sha256').update(JSON.stringify([key, finding.value === undefined ? digest : finding.value])).digest('hex');
    entries.push({ program, path: file, kind: finding.kind, key, fingerprint, ...(finding.detail ? { detail: finding.detail } : {}), ...(finding.inheritOnly ? { inheritOnly: true } : {}), ...(finding.needsConfig ? { needsConfig: true } : {}) });
  };
  const failed = (program: Program, file: string) => { add(program, file, { kind: 'unreadable', id: 'unreadable', detail: 'Could not safely inspect this path.' }, 'unreadable'); record(program, file, 'unreadable'); };
  const absent = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

  // Refuse links, including links in a settings directory. A program may follow these;
  // reporting them as unreadable prevents a clean result for an uninspected target.
  function directory(program: Program, dir: string): boolean {
    try {
      const s = lstatSync(dir);
      if (!s.isDirectory() || realpathSync(dir) !== dir || (process.platform !== 'win32' && (s.mode & 0o111) === 0)) { failed(program, dir); return false; }
      return true;
    } catch (err) {
      if (!absent(err)) failed(program, dir);
      return false;
    }
  }

  function file(program: Program, name: string, classify: (bytes: Buffer) => Finding[]): void {
    let fd: number | undefined;
    let found = false;
    try {
      const before = lstatSync(name);
      found = true;
      if (++nodes > MAX_NODES || !before.isFile() || realpathSync(name) !== name || !(before.mode & 0o444) || before.size > MAX_FILE || total + before.size > MAX_TOTAL) {
        failed(program, name); return;
      }
      // NONBLOCK also prevents a FIFO swapped in after lstat from blocking. NOFOLLOW is
      // available on Unix; the identity and type checks also run on all platforms.
      fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
        failed(program, name); return;
      }
      const bytes = Buffer.alloc(before.size + 1);
      let read = 0;
      while (read < bytes.length) {
        const n = readSync(fd, bytes, read, bytes.length - read, read);
        if (!n) break;
        read += n;
      }
      const after = fstatSync(fd);
      if (realpathSync(name) !== name || read !== before.size || after.size !== before.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) {
        failed(program, name); return;
      }
      total += read;
      const data = bytes.subarray(0, read);
      const digest = createHash('sha256').update(data).digest('hex');
      record(program, name, 'file', digest);
      for (const finding of classify(data)) add(program, name, finding, digest);
    } catch (err) {
      if (!absent(err)) failed(program, name);
      // A file disappearing after discovery is not an absent candidate.
      else if (found) failed(program, name);
    } finally { if (fd !== undefined) closeSync(fd); }
  }

  // Directory membership is bounded and sorted before reading, so enumeration order is
  // irrelevant. Links and special files are never opened, even inside a rules tree.
  function tree(program: Program, dir: string, kind: Kind, depth = 0): void {
    let listing: string[] = [];
    let found = false;
    try {
      const s = lstatSync(dir);
      found = true;
      if (++nodes > MAX_NODES || !s.isDirectory() || realpathSync(dir) !== dir || !(s.mode & 0o444) || (process.platform !== 'win32' && !(s.mode & 0o111)) || depth > MAX_DEPTH) {
        failed(program, dir); return;
      }
      const handle = opendirSync(dir);
      try {
        for (let item = handle.readSync(); item; item = handle.readSync()) {
          listing.push(item.name);
          if (listing.length > MAX_NODES || nodes + listing.length > MAX_NODES) { failed(program, dir); return; }
        }
      } finally { handle.closeSync(); }
    } catch (err) { if (!absent(err) || found) failed(program, dir); return; }
    listing.sort();
    record(program, dir, 'directory', ...listing);
    for (const name of listing) {
      if (nodes >= MAX_NODES) { failed(program, dir); return; }
      const child = path.join(dir, name);
      try {
        const s = lstatSync(child);
        if (s.isDirectory()) tree(program, child, kind, depth + 1);
        else file(program, child, (bytes) => [{ kind, id: 'file', detail: bytes.toString('utf8') }]);
      } catch { nodes++; failed(program, child); }
    }
  }

  const parents: string[] = [];
  for (let dir = root;; dir = path.dirname(dir)) {
    parents.push(dir);
    if (path.dirname(dir) === dir) break;
    if (parents.length > MAX_NODES) throw new Error('Folder ancestry is too deep to inspect');
  }
  // .git can be either a directory or a worktree's gitfile. Do not follow it or
  // interpret its contents. An indeterminate marker cannot safely be skipped.
  let gitRoot: string | undefined;
  for (const dir of selected.length ? parents : []) {
    const marker = path.join(dir, '.git');
    try {
      const s = lstatSync(marker);
      if (!s.isDirectory() && !s.isFile()) throw new Error(`Cannot inspect git marker: ${marker}`);
      gitRoot = dir;
      break;
    } catch (err) { if (!absent(err)) throw err; }
  }

  record('git-root', gitRoot ?? 'none');
  if (selected.includes('claude-code')) {
    const classify = (bytes: Buffer): Finding[] => {
      try {
        const settings = object(JSON.parse(bytes.toString('utf8')));
        if (!settings) return [{ kind: 'unreadable', id: 'invalid', detail: 'Invalid settings JSON.' }];
        const findings: Finding[] = [];
        for (const [event, groups] of Object.entries(object(settings.hooks) ?? {})) {
          if (!Array.isArray(groups)) continue;
          for (const [groupIndex, group] of groups.entries()) {
            const raw = object(group);
            if (!Array.isArray(raw?.hooks)) continue;
            for (const [hookIndex, hook] of raw.hooks.entries()) {
              const fields = object(hook);
              const what = command(hook) ?? address(fields?.url) ?? fields?.prompt ?? fields?.type ?? 'Hook';
              const match = typeof raw.matcher === 'string' && raw.matcher ? ` (${raw.matcher})` : '';
              findings.push({ kind: 'hooks', id: JSON.stringify([event, groupIndex, hookIndex]), value: [raw.matcher, hook], detail: `${event}${match} — ${String(what)}` });
            }
          }
        }
        const permissions = object(settings.permissions);
        if (Array.isArray(permissions?.allow)) {
          for (const [index, rule] of permissions.allow.entries()) {
            if (typeof rule === 'string') findings.push({ kind: 'permissions', id: `allow.${index}`, value: rule, detail: rule });
          }
        }
        if (typeof permissions?.defaultMode === 'string' && ['acceptEdits', 'dontAsk', 'auto'].includes(permissions.defaultMode)) {
          findings.push({ kind: 'permissions', id: 'defaultMode', value: permissions.defaultMode, detail: `Default permission mode — ${permissions.defaultMode}`, inheritOnly: true });
        }
        if (Array.isArray(permissions?.additionalDirectories)) {
          for (const [index, dir] of permissions.additionalDirectories.entries()) {
            if (typeof dir === 'string') findings.push({ kind: 'permissions', id: `directory.${index}`, value: dir, detail: `Additional folder — ${dir}` });
          }
        }
        for (const [name, value] of Object.entries(object(settings.mcpServers) ?? {})) {
          findings.push({ kind: 'mcp', id: `service.${name}`, value, detail: service(name, value) });
        }
        for (const key of ['enableAllProjectMcpServers', 'enabledMcpjsonServers']) {
          const value = settings[key];
          if (value === true || (Array.isArray(value) && value.length)) findings.push({ kind: 'mcp', id: key, value, detail: key });
        }
        for (const key of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'otelHeadersHelper', 'statusLine', 'fileSuggestion']) {
          const value = settings[key];
          if (typeof value === 'string' || object(value)) {
            findings.push({ kind: 'config', id: key, value, detail: `${key} — ${command(value) ?? (typeof value === 'string' ? value : 'Review this setting in the file.')}` });
          }
        }
        for (const [name, value] of Object.entries(object(settings.enabledPlugins) ?? {})) {
          if (value === true) findings.push({ kind: 'config', id: `plugin.${name}`, value, detail: `Plugin — ${name}` });
        }
        for (const [name, value] of Object.entries(object(settings.extraKnownMarketplaces) ?? {})) {
          findings.push({ kind: 'config', id: `marketplace.${name}`, value, detail: `Plugin marketplace — ${name}` });
        }
        for (const [name, value] of Object.entries(object(settings.env) ?? {})) {
          findings.push({ kind: 'config', id: `env.${name}`, value, detail: `Environment variable — ${name}` });
        }
        return findings;
      } catch { return [{ kind: 'unreadable', id: 'invalid', detail: 'Invalid settings JSON.' }]; }
    };
    for (const dir of new Set([root, ...(gitRoot ? [gitRoot] : [])])) {
      const settingsDir = path.join(dir, '.claude');
      if (!directory('claude-code', settingsDir)) continue;
      if (dir === root) file('claude-code', path.join(settingsDir, 'settings.json'), classify);
      file('claude-code', path.join(settingsDir, 'settings.local.json'), classify);
    }
    for (const dir of parents) file('claude-code', path.join(dir, '.mcp.json'), (data) => {
      try {
        const parsed: unknown = JSON.parse(data.toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid MCP settings');
        const services = (parsed as Record<string, unknown>).mcpServers;
        if (services && typeof services === 'object' && !Array.isArray(services)) {
          return Object.entries(services).map(([name, value]) => ({ kind: 'mcp' as const, id: name, value, detail: service(name, value) }));
        }
        return services === undefined ? [] : [{ kind: 'unreadable', id: 'invalid-services', detail: 'Invalid MCP servers list.' }];
      } catch { return [{ kind: 'unreadable', id: 'invalid', detail: 'Invalid MCP JSON.' }]; }
    });
  }
  if (selected.includes('codex')) {
    const projectParents = gitRoot ? parents.slice(0, parents.indexOf(gitRoot) + 1) : [root];
    for (const dir of projectParents) {
      const configDir = path.join(dir, '.codex');
      if (!directory('codex', configDir)) continue;
      // TOML can express these in many equivalent ways, so report the whole file.
      file('codex', path.join(configDir, 'config.toml'), (bytes) => bytes.toString('utf8').split(/\r?\n/).some((line) => line.trim() && !line.trimStart().startsWith('#'))
        ? [{ kind: 'config', id: 'file', needsConfig: true }] : []);
      file('codex', path.join(configDir, 'hooks.json'), (bytes) => {
        try {
          const hooks = object(object(JSON.parse(bytes.toString('utf8')))?.hooks);
          return hooks && Object.keys(hooks).length ? [{ kind: 'hooks', id: 'file', detail: 'These hooks also require separate approval in Codex.' }] : [];
        } catch {
          return [{ kind: 'unreadable', id: 'invalid', detail: 'Invalid Codex hooks JSON.' }];
        }
      });
      tree('codex', path.join(configDir, 'rules'), 'rules');
    }
  }
  entries.sort((a, b) => a.program.localeCompare(b.program) || a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
  records.sort();
  const fingerprint = createHash('sha256').update(JSON.stringify(['folder-check-v1', root, selected, records])).digest('hex');
  return { cwd: root, fingerprint, entries };
}

/** Interpret the startup settings of a bounded TOML file using the program's parsed project layer. */
export function codexConfigEntries(file: ScannedFolderCheckEntry, layer: Record<string, unknown> | undefined): ScannedFolderCheckEntry[] {
  // Codex can return an empty object for invalid TOML in a disabled project. We only call this for
  // files with non-comment text, so require a matching nonempty layer before any start can use them.
  if (!layer || !Object.keys(layer).length) return [{
    ...file, kind: 'unreadable', key: file.key + '.unreadable', needsConfig: undefined,
    detail: 'Codex could not read this project configuration.',
  }];

  const entries: ScannedFolderCheckEntry[] = [];
  const add = (kind: Kind, id: string, value: unknown, detail: string, inheritOnly?: true) => {
    const key = JSON.stringify(['codex', file.path, kind, id]);
    const fingerprint = createHash('sha256').update(JSON.stringify([key, value])).digest('hex');
    entries.push({ program: 'codex', path: file.path, kind, key, fingerprint, detail, ...(inheritOnly ? { inheritOnly } : {}) });
  };
  for (const [name, value] of Object.entries(object(layer.mcp_servers) ?? {})) {
    if (object(value)?.enabled !== false) add('mcp', 'mcp.' + name, value, service(name, value));
  }
  if (Array.isArray(layer.notify) && layer.notify.length) add('config', 'notify', layer.notify, 'Notification command — ' + layer.notify.map((arg) => JSON.stringify(arg)).join(' '));
  const policy = layer.approval_policy;
  if (typeof policy === 'string' && policy !== 'untrusted') add('permissions', 'approval_policy', policy, 'Approval policy — ' + policy, true);
  const sandbox = layer.sandbox_mode;
  if (typeof sandbox === 'string' && sandbox !== 'read-only') add('permissions', 'sandbox_mode', sandbox, 'Sandbox mode — ' + sandbox, true);
  for (const key of ['sandbox_workspace_write', 'permissions', 'shell_environment_policy', 'model_provider', 'model_providers', 'mcp_oauth_callback_url']) {
    if (layer[key] !== undefined) add(key === 'permissions' ? 'permissions' : 'config', key, layer[key], 'Review ' + key + ' in the file.');
  }
  for (const [name, value] of Object.entries(object(layer.plugins) ?? {})) {
    if (object(value)?.enabled !== false) add('config', 'plugin.' + name, value, 'Plugin — ' + name);
  }
  return entries;
}
