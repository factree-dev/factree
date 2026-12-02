// One short, human line for a tool call: what the lane's log shows while it runs.

import path from 'node:path';

const MAX = 120;

export function describeTool(tool: string, input: unknown, cwd: string): string {
  const arg = (key: string): string | undefined => {
    const value = (input as Record<string, unknown> | null)?.[key];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const file = (key = 'file_path'): string => {
    const value = arg(key);
    if (!value) return '';
    const relative = path.relative(cwd, value);
    return relative.startsWith('..') ? value : relative || '.';
  };

  switch (tool) {
    case 'Read':
      return clip(`reading ${file()}`);
    case 'Edit':
    case 'MultiEdit':
      return clip(`editing ${file()}`);
    case 'Write':
      return clip(`writing ${file()}`);
    case 'NotebookEdit':
      return clip(`editing ${file('notebook_path')}`);
    case 'Bash':
      return clip(`$ ${(arg('command') ?? '').split('\n', 1)[0]}`);
    case 'Grep':
      return clip(`searching for "${arg('pattern') ?? ''}"`);
    case 'Glob':
      return clip(`finding ${arg('pattern') ?? 'files'}`);
    case 'Agent':
    case 'Task':
      return clip(`delegating · ${arg('description') ?? 'subagent'}`);
    case 'WebFetch':
      return clip(`fetching ${arg('url') ?? ''}`);
    case 'WebSearch':
      return clip(`searching the web · ${arg('query') ?? ''}`);
    case 'SandboxNetworkAccess':
      return clip(`network access · ${Object.values((input ?? {}) as Record<string, unknown>).filter((value) => typeof value === 'string').join(' ')}`);
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'planning';
    default:
      // mcp__server__some_tool -> "some tool"
      return clip(tool.startsWith('mcp__') ? (tool.split('__').at(-1) ?? tool).replaceAll('_', ' ') : tool);
  }
}

const clip = (text: string): string => (text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text.trimEnd());

const INPUT_MAX = 3000;
const OUTPUT_MAX = 4000;

/** What a tool was asked to do, for a person to read: the command, the edit, the file. */
export function toolInput(tool: string, input: unknown, cwd = ''): string | undefined {
  const fields = { ...((input ?? {}) as Record<string, unknown>) };
  // Paths inside the session's own directory read better without it.
  for (const key of ['file_path', 'path', 'notebook_path']) {
    const value = fields[key];
    if (cwd && typeof value === 'string' && value.startsWith(cwd + path.sep)) fields[key] = value.slice(cwd.length + 1);
  }
  const text = (key: string) => (typeof fields[key] === 'string' ? (fields[key] as string) : '');
  switch (tool) {
    case 'Bash':
      return cut(text('command'), INPUT_MAX);
    case 'Edit':
      return cut(`${text('file_path')}\n${prefix(text('old_string'), '- ')}\n${prefix(text('new_string'), '+ ')}`, INPUT_MAX);
    case 'Write':
      return cut(`${text('file_path')}\n${text('content')}`, INPUT_MAX);
    case 'Read':
    case 'TodoWrite':
      return undefined; // the one-line summary says it all
    default: {
      if (Object.keys(fields).length === 0) return undefined;
      const lines = Object.entries(fields).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
      return cut(lines.join('\n'), INPUT_MAX);
    }
  }
}

/** What a tool returned, as text. Tools answer in many shapes; take the readable part. */
export function toolOutput(response: unknown): string | undefined {
  const text = readable(response).trim();
  return text === '' ? undefined : cut(text, OUTPUT_MAX);
}

function readable(response: unknown): string {
  if (typeof response === 'string') return response;
  if (Array.isArray(response)) return response.map(readable).filter(Boolean).join('\n');
  if (response === null || typeof response !== 'object') return response === undefined || response === null ? '' : String(response);
  const fields = response as Record<string, unknown>;
  if (typeof fields.text === 'string') return fields.text;
  if (typeof fields.stdout === 'string' || typeof fields.stderr === 'string') return [fields.stdout, fields.stderr].filter((part) => typeof part === 'string' && part !== '').join('\n');
  if (fields.content !== undefined) return readable(fields.content);
  if (fields.file !== undefined) return readable(fields.file);
  if (typeof fields.filePath === 'string' && Object.keys(fields).length <= 6 && fields.structuredPatch !== undefined) return `changed ${fields.filePath}`;
  return JSON.stringify(response, null, 2);
}

const prefix = (text: string, mark: string): string => text.split('\n').map((line) => mark + line).join('\n');
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n… ${text.length - max} more characters` : text);
