// "Don't ask again" for Claude Code (docs/plans/0.3.0/approvals-and-folder-check.md). Claude Code sends
// suggestions with each approval (CanUseTool's `suggestions`). Masthead offers only what it can put in
// plain words, and only for this agent's session: never the folder's or the person's settings files.
import type { PermissionRuleValue, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { StandingCover, StandingOption } from '../../../shared/protocol.js';

/** What one suggested allow rule covers, or null when it cannot be said plainly (then it is not offered). */
export function describeRule(rule: PermissionRuleValue): StandingCover | null {
  const tool = rule.toolName;
  const content = typeof rule.ruleContent === 'string' ? rule.ruleContent : undefined;
  if (tool === 'Bash') {
    if (!content?.trim()) return null; // every command: too wide to call "don't ask again for this"
    const prefix = /^(.+):\*$/.exec(content)?.[1];
    if (prefix !== undefined) return prefix.includes('*') ? null : { kind: 'prefix', text: prefix };
    return content.includes('*') ? null : { kind: 'command', text: content };
  }
  if (tool === 'WebFetch') {
    const host = /^domain:([^\s*/]+)$/.exec(content ?? '')?.[1];
    return host ? { kind: 'site', text: host } : null;
  }
  if (tool === 'Read' || tool === 'Edit' || tool === 'Write') {
    // `//abs/path/**`: everything under the absolute folder /abs/path (Claude Code's rule syntax).
    const dir = /^\/\/([^*]+?)\/\*\*$/.exec(content ?? '')?.[1];
    return dir ? { kind: tool === 'Read' ? 'read' : 'edit', text: `/${dir}` } : null;
  }
  // Another tool as a whole (a connected service's tool, say); with any narrower content we cannot read it.
  return content === undefined && /^[\w.-]+$/.test(tool) ? { kind: 'tool', text: tool } : null;
}

/**
 * The one standing option for a Claude Code approval and the updates that make it, or null.
 * Keep only allow rules Masthead can describe. Claude Code sometimes suggests switching to accept-edits
 * mode or adding folders, both of which would grant unrelated permissions.
 * Each rule goes back with destination `session`, whatever Claude Code suggested.
 */
export function claudeStanding(suggestions: readonly PermissionUpdate[] | undefined): { option: StandingOption; updates: PermissionUpdate[] } | null {
  const rules: PermissionRuleValue[] = [];
  const covers: StandingCover[] = [];
  for (const s of suggestions ?? []) {
    if (s.type !== 'addRules' || s.behavior !== 'allow') continue;
    for (const r of s.rules ?? []) {
      const c = describeRule(r);
      if (!c || covers.some((x) => x.kind === c.kind && x.text === c.text)) continue;
      rules.push({ toolName: r.toolName, ...(r.ruleContent !== undefined ? { ruleContent: r.ruleContent } : {}) });
      covers.push(c);
    }
  }
  if (!rules.length) return null;
  return {
    option: { id: 'session', where: 'session', covers },
    updates: [{ type: 'addRules', rules, behavior: 'allow', destination: 'session' }],
  };
}
