/**
 * Masthead's own lines in a small file of its own (`<data folder>/masthead.log`), besides the journal or
 * terminal. In a busy journal, agents' programs can push Masthead's lines out within the hour; this file
 * holds only Masthead's. It is capped: past LOG_MAX_BYTES it moves to `masthead.log.1` (the one before is
 * dropped), so it never takes more than twice that. Writing never throws: a full disk costs only the log.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { format } from 'node:util';

export const LOG_MAX_BYTES = 1024 * 1024;

export class LogFile {
  private size: number | null = null;
  constructor(
    readonly path: string,
    private readonly maxBytes = LOG_MAX_BYTES,
    private readonly now: () => Date = () => new Date(),
  ) {}

  write(text: string): void {
    try {
      const line = text
        .split('\n')
        .map((l) => `${this.now().toISOString()} ${l}`)
        .join('\n') + '\n';
      if (this.size === null) {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        try {
          this.size = statSync(this.path).size;
        } catch {
          this.size = 0;
        }
      }
      const bytes = Buffer.byteLength(line);
      if (this.size > 0 && this.size + bytes > this.maxBytes) {
        renameSync(this.path, `${this.path}.1`);
        this.size = 0;
      }
      appendFileSync(this.path, line, { mode: 0o600 });
      this.size += bytes;
    } catch {
      // The log is a convenience: never let it stop the server.
    }
  }
}

/** Copies everything Masthead writes with console.log/info/warn/error into the file as well. */
export function teeConsole(log: LogFile, c: Pick<Console, 'log' | 'info' | 'warn' | 'error'> = console): void {
  for (const k of ['log', 'info', 'warn', 'error'] as const) {
    const orig = c[k].bind(c);
    c[k] = (...args: unknown[]) => {
      orig(...args);
      log.write(format(...args));
    };
  }
}
