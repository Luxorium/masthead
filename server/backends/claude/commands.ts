/**
 * What Claude Code runs from a message that starts with `/name`: its own commands and bundled skills
 * (marked `builtin`), and the person's skills and custom, project and plugin commands. Asked of a
 * short-lived Claude Code started only for this: the Agent SDK's `supportedCommands()` answers from its
 * start-up handshake, before any message (seen with Claude Code 2.1.332 in about half a second), so
 * nothing is sent and nothing costs usage. The start runs no hooks (`disableAllHooks`), saves no
 * session (`persistSession: false`) and starts none of the person's MCP servers (`strictMcpConfig`),
 * so MCP prompts are not listed (they still run when typed).
 */
import { query as sdkQuery, type SDKUserMessage, type SlashCommand } from '@anthropic-ai/claude-agent-sdk';
import type { BackendCommand } from '../types.js';
import { agentEnv } from './env.js';

/** A list that has not come back by then is given up. */
export const LIST_TIMEOUT_MS = 10_000;

export function fromSdk(list: SlashCommand[]): BackendCommand[] {
  return list
    .filter((c) => c && typeof c.name === 'string' && c.name)
    .map((c) => ({
      name: c.name,
      description: typeof c.description === 'string' ? c.description : '',
      ...(typeof c.argumentHint === 'string' && c.argumentHint ? { hint: c.argumentHint } : {}),
      ...(Array.isArray(c.aliases) && c.aliases.length ? { aliases: c.aliases.filter((a) => typeof a === 'string') } : {}),
      builtin: c.builtin === true,
      prefix: '/' as const,
    }));
}

export async function claudeCommands(path: string | null, cwd: string, query: typeof sdkQuery = sdkQuery, timeoutMs = LIST_TIMEOUT_MS): Promise<BackendCommand[]> {
  if (!path) throw new Error('Claude Code was not found.');
  // An input stream that never yields: no message is ever sent.
  let release: () => void = () => {};
  const done = new Promise<void>((r) => (release = r));
  const input: AsyncIterable<SDKUserMessage> = {
    async *[Symbol.asyncIterator]() {
      await done;
    },
  };
  const q = query({
    prompt: input,
    options: {
      cwd,
      env: agentEnv(),
      pathToClaudeCodeExecutable: path,
      persistSession: false,
      strictMcpConfig: true,
      settings: { disableAllHooks: true },
      stderr: () => {},
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const list = await Promise.race([
      q.supportedCommands(),
      new Promise<never>((_, reject) => {
        // Discovery can stall without any other handle keeping the process alive.
        timer = setTimeout(() => reject(new Error('Claude Code did not list its commands in time.')), timeoutMs);
      }),
    ]);
    return fromSdk(Array.isArray(list) ? list : []);
  } finally {
    if (timer) clearTimeout(timer);
    release();
    try {
      q.close();
    } catch {
      // already gone
    }
  }
}
