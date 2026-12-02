// Puts spec files on The Line: looks for .factree/specs/<id>/spec.md in the repo and logs each
// new or changed one. Any editor may write them (the UI later, Claude Code, you).

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SPEC_FORMAT, specSubject } from '../../shared/events.ts';
import { SPECS_DIR, specFile } from '../../shared/home.ts';
import { projectSpecs } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { parseSpec } from './parse.ts';
import { approvalBlocker, validateSpec } from './validate.ts';

const POLL_MS = 1500;
const TEXT_MAX = 200_000;

export class SpecWatcher {
  private readonly seen = new Map<string, string>();
  /** Specs being deleted: whatever is still in their folder is not read. */
  private readonly held = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly log: EventLog,
    private readonly repoRoot: string,
  ) {
    // Specs logged in an older shape are read again, so every view has every field.
    for (const spec of projectSpecs(log.since(0)).specs) if (spec.format === SPEC_FORMAT) this.seen.set(spec.id, spec.hash);
  }

  /** Scan once now, then keep looking. */
  async start(): Promise<void> {
    await this.scan();
    this.timer = setInterval(() => void this.scan(), POLL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** A delete of this spec has begun: read nothing from its folder until `forget`. */
  hold(specId: string): void {
    this.held.add(specId);
  }

  /** The spec is deleted and its folder gone: a `spec.md` that appears there again, even the same text, is a new spec. */
  forget(specId: string): void {
    this.held.delete(specId);
    this.seen.delete(specId);
  }

  async scan(): Promise<void> {
    const entries = await readdir(path.join(this.repoRoot, SPECS_DIR), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.repoRoot, specFile(entry.name));
      const text = await readFile(file, 'utf8').catch(() => null);
      if (text === null || text.length > TEXT_MAX) continue;
      const hash = digest(text);
      // Checked after the read, with nothing awaited before the append: a delete that began meanwhile wins.
      if (this.held.has(entry.name) || this.seen.get(entry.name) === hash) continue;
      this.seen.set(entry.name, hash);
      const parsed = parseSpec(text);
      const problems = validateSpec(parsed, entry.name);
      const title = typeof parsed.frontMatter.title === 'string' ? parsed.frontMatter.title : parsed.title;
      this.log.append(specSubject(entry.name), {
        type: 'spec.loaded',
        data: {
          specId: entry.name,
          title: title ?? entry.name,
          path: specFile(entry.name),
          hash,
          format: SPEC_FORMAT,
          text,
          purpose: (parsed.sections.purpose ?? '').trim(),
          scope: (parsed.sections.scope ?? '').trim(),
          behaviour: parsed.behaviour,
          behaviourHash: digest(parsed.behaviour),
          requirements: parsed.requirements,
          scenarios: parsed.scenarios,
          questions: parsed.questions,
          flow: parsed.flow,
          problems,
          blocker: approvalBlocker(parsed, problems),
        },
      });
    }
  }
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
