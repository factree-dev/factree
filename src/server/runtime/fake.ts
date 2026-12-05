// A scripted session: no model, no spend. For tests, and for working on the UI
// (`FACTREE_RUNTIME=fake`). It really writes a file so the diff is real too, and every
// fake lane writes the same file, so two of them at once show the collision radar.
//
// It plays every role. As a spec's parent it relays "tell <agent> to …", stops on "stop <agent>" or "stop all", says
// it does not merge, tells where the agents stand, and answers a question from a message "no <word>…" of the person's
// whose word the question holds. As a planner it writes one task per requirement, or copies the plan in the
// folder named by FACTREE_FAKE_PLAN (design.md, tasks.md; questions.md with one `question | recommended`
// per line to ask first; a file called `fail` to fail). As a task's build agent it writes the files
// its task touches; a task named "[fail]" fails until it is retried, and one named "[clash]" also
// rewrites factree-clash.txt, so two of those do not combine. As the branch namer it reports the rule that a line
// like "Name branches `feature/<description>`" states, or what FACTREE_FAKE_NAMING says (the report as JSON, or `fail`).
// Every role reports the model it was given, or `fake-model` when it was given none.

import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SPECS_DIR, specFile, specFolder } from '../../shared/home.ts';
import type { Runtime, SessionRequest, SessionResult } from './runtime.ts';

export const FAKE_FILE = 'factree-fake.txt';
export const CLASH_FILE = 'factree-clash.txt';

/** The repos of a session's folder, as folders below it. A folder that is a repo itself, or holds none, counts as the only one, ''. */
async function reposIn(cwd: string): Promise<string[]> {
  if (existsSync(path.join(cwd, '.git'))) return [''];
  const names = (await readdir(cwd).catch(() => [])).filter((name) => existsSync(path.join(cwd, name, '.git'))).sort();
  return names.length > 0 ? names : [''];
}

export class FakeRuntime implements Runtime {
  readonly name = 'fake';

  /** What each session was first briefed with, by where it runs: a resumed session still knows its brief. */
  private readonly briefs = new Map<string, string>();

  /** `stepMs` is the pause between steps: 0 in tests, slower to watch it in the UI. */
  constructor(private readonly stepMs = 0) {}

  async run(request: SessionRequest): Promise<SessionResult> {
    const { emit, signal, cwd } = request;
    let toolSeq = 0;
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, this.stepMs));
    const tool = async (name: string, summary: string, work?: () => Promise<void>): Promise<boolean> => {
      if (signal.aborted) return false;
      const toolUseId = `fake-${++toolSeq}`;
      emit({ type: 'tool.started', data: { toolUseId, tool: name, summary, input: name === 'Bash' ? summary.replace(/^\$ /, '') : undefined } });
      await pause();
      await work?.();
      emit({ type: 'tool.finished', data: { toolUseId, tool: name, ok: true, output: name === 'Bash' ? '14 passing' : undefined } });
      return !signal.aborted;
    };

    emit({ type: 'session.started', data: { sessionId: 'fake-session', model: request.model ?? 'fake-model' } });
    // Whatever the human says is acknowledged, as a real agent would fold it in.
    if (request.human) {
      const { messages } = request.human;
      request.human.onInterrupt(async () => void emit({ type: 'agent.said', data: { text: 'Stopped what I was doing. What next?' } }));
      void (async () => {
        for await (const text of messages) emit({ type: 'agent.said', data: { text: `Noted: ${text}` } });
      })();
    }

    // Lent a relay, it plays a spec's parent.
    if (request.tools?.some((lent) => lent.name === 'relay_message')) {
      await pause();
      if (signal.aborted) return { ok: false };
      const reply = await asParent(request);
      if (reply) emit({ type: 'agent.said', data: { text: reply } });
      return { ok: true, costUsd: 0, turns: 1 };
    }

    // Lent a plan check, it plays the planner.
    const check = request.tools?.find((lent) => lent.name === 'check_plan');
    if (check) {
      const session = `${cwd}\n${request.env.FACTREE_LANE ?? ''}`;
      if (!request.resume) this.briefs.set(session, request.prompt);
      const brief = this.briefs.get(session) ?? request.prompt;
      const folder = /write (\S+)\/design\.md/.exec(brief)?.[1] ?? specFolder('spec');
      const scripted = process.env.FACTREE_FAKE_PLAN;
      const script = (name: string): Promise<string | null> => (scripted ? readFile(path.join(scripted, name), 'utf8').catch(() => null) : Promise.resolve(null));
      if (!(await tool('Read', 'reading the code'))) return { ok: false };
      if (scripted && existsSync(path.join(scripted, 'fail'))) return { ok: false, error: 'the fake planner was told to fail' };

      const confirmed: string[] = [];
      const asker = request.tools?.find((lent) => lent.name === 'ask_user');
      for (const line of ((await script('questions.md')) ?? '').split('\n').filter((candidate) => candidate.trim() !== '')) {
        const [question, recommended] = line.split('|').map((part) => part.trim());
        const reply = (await asker?.handle({ question, recommended: recommended || 'Yes' })) ?? '';
        if (signal.aborted) return { ok: false };
        const told = /^(.*) answered: (.*)$/m.exec(reply);
        if (told) confirmed.push(`- ${question} ${told[2]}, because the person decided it, confirmed by ${told[1]}.`);
        else emit({ type: 'agent.said', data: { text: reply } });
      }

      // One task per requirement, read from the spec in the brief; with three or more, the last builds on the first.
      const requirements: { name: string; scenarios: string[] }[] = [];
      let fenced = false;
      for (const line of brief.split('\n')) {
        if (line.startsWith('```')) fenced = !fenced;
        if (fenced) continue;
        const requirement = /^### Requirement: (R\d+) (.*)$/.exec(line);
        const scenario = /^#### Scenario: (S\d+)/.exec(line);
        if (requirement) requirements.push({ name: `${requirement[1]} ${requirement[2]}`, scenarios: [] });
        else if (scenario && requirements.length > 0) requirements.at(-1)!.scenarios.push(`${requirements.at(-1)!.name.split(' ', 1)[0]}.${scenario[1]}`);
      }
      // With several repos, the tasks take them in turn.
      const repos = await reposIn(cwd);
      const tasks =
        (await script('tasks.md')) ??
        requirements
          .map(({ name, scenarios }, index) =>
            [`## T${index + 1} · ${name.replace(/^R\d+ /, '')}`, `covers: ${scenarios.join(', ')}`, `touches: ${path.posix.join(repos[index % repos.length]!, 'fake', `${name.split(' ', 1)[0]}.txt`)}`, `depends_on: ${index >= 2 && index === requirements.length - 1 ? 'T1' : ''}`, ''].join('\n'),
          )
          .join('\n');
      const design =
        (await script('design.md')) ??
        ['## Approach', 'One task per requirement, each in a file of its own.', '', '## Patterns followed', `- Each capability keeps its files in one folder, as ${folder}/spec.md does.`, '', '## Decisions', '- One task per requirement, because each can be built and checked on its own.', ''].join('\n');
      const decided = confirmed.length === 0 ? design : `${design.trimEnd()}\n${/^## Decisions\s*$/m.test(design) ? '' : '\n## Decisions\n'}${confirmed.join('\n')}\n`;

      for (const [name, text] of [['design.md', decided], ['tasks.md', tasks]] as const) {
        const file = path.join(cwd, folder, name);
        const verdict = await request.beforeEdit(file);
        if (!verdict.proceed) return { ok: false, error: verdict.reason };
        if (!(await tool('Write', `writing ${folder}/${name}`, () => writeFile(file, text)))) return { ok: false };
      }
      if ((await request.beforeEdit(path.join(cwd, folder, 'spec.md'))).proceed) return { ok: false, error: 'the planner must not be able to change the spec' };
      emit({ type: 'agent.said', data: { text: await check.handle({}) } });
      return { ok: true, costUsd: 0, turns: 2 };
    }

    // Lent an ask tool, it plays the spec writer: one question, then a small valid spec.
    const ask = request.tools?.find((lent) => lent.name === 'ask_user');
    if (ask) {
      const wanted = /^(?:Write a spec for|Change the spec "[^"]*" \([^)]*\)): (.*)$/m.exec(request.prompt)?.[1] ?? 'something';
      const id = /^Change the spec "([^"]*)"/.exec(request.prompt)?.[1] ?? (wanted.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'spec');
      if (!(await tool('Read', 'reading README.md'))) return { ok: false };
      const answer = await ask.handle({ question: 'What should happen when it fails?', recommended: 'show an error and change nothing', options: 'retry once | fail silently' });
      if (signal.aborted) return { ok: false };
      const file = path.join(cwd, specFile(id));
      const outside = await request.beforeEdit(path.join(cwd, 'README.md'));
      const inside = await request.beforeEdit(file);
      if (outside.proceed || !inside.proceed) return { ok: false, error: `the spec writer must be able to write under ${SPECS_DIR}/ and nowhere else` };
      const spec = [
        '---', `id: ${id}`, `title: ${wanted}`, 'owner: you', 'sources:', '  - conversation', 'retired: []', '---', `# ${wanted}`, '',
        '## Purpose', `${wanted}.`, '', '## Scope', '**In:** this. **Out:** everything else.', '**Anti-goals:** a failure nobody notices.', '',
        '## Requirements', '', '### Requirement: R1 It works', `The software SHALL do this: ${wanted}.`, 'Source: conversation', '',
        '#### Scenario: S1 It works', '- **GIVEN** a fresh checkout', '- **WHEN** someone does it', '- **THEN** it is done', '',
        '#### Scenario: S2 It fails', '- **GIVEN** a broken dependency', '- **WHEN** someone does it', `- **THEN** ${answer.replace(/^The person answered: /, '')}`, '',
        '## Code', 'Not built yet.', '', '## Decisions', 'None yet.', '', '## Open questions', 'None yet.', '',
      ].join('\n');
      if (!(await tool('Write', `writing ${specFile(id)}`, async () => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, spec); }))) return { ok: false };
      emit({ type: 'agent.said', data: { text: await request.tools!.find((lent) => lent.name === 'check_spec')!.handle({ id }) } });
      await request.tools!.find((lent) => lent.name === 'report_spec')!.handle({ id });
      return { ok: true, costUsd: 0, turns: 2 };
    }

    // Lent a naming report, it plays the branch namer.
    const naming = request.tools?.find((lent) => lent.name === 'report_naming');
    if (naming) {
      await pause();
      if (signal.aborted) return { ok: false };
      const scripted = process.env.FACTREE_FAKE_NAMING;
      if (scripted === 'fail') return { ok: false, error: 'the fake branch namer was told to fail' };
      emit({ type: 'agent.said', data: { text: await naming.handle(scripted ? (JSON.parse(scripted) as Record<string, string>) : namingIn(request.prompt)) } });
      return { ok: true, costUsd: 0, turns: 1 };
    }

    // Lent a report tool, it plays the verifier: every scenario passes, except ones named
    // "[red]", which fail until a "Fix R…" lane has been through this worktree's file.
    const report = request.tools?.find((lent) => lent.name === 'report_scenario');
    if (report) {
      const written = await Promise.all((await reposIn(cwd)).map((repo) => readFile(path.join(cwd, repo, FAKE_FILE), 'utf8').catch(() => '')));
      const fixed = written.some((text) => text.includes('Fix R'));
      for (const [, scenario, name] of request.prompt.matchAll(/^- ([\w.]+) · (.+)$/gm)) {
        if (signal.aborted) return { ok: false };
        await report.handle({ scenario, status: 'checking' });
        await pause();
        const fails = name!.includes('[red]') && !fixed;
        await report.handle(
          fails
            ? { scenario, status: 'fail', method: 'fake · 3/3 failed', detail: '1  did the thing\n2  saw the wrong thing', expected: 'the right thing', got: 'the wrong thing' }
            : { scenario, status: 'pass', method: 'fake · 0.1s', detail: '1  did the thing\n2  saw the right thing' },
        );
      }
      return { ok: true, costUsd: 0, turns: 1 };
    }
    // Briefed with one task of a plan, it plays that task's build agent.
    const task = /^Build (T\d+) · (.*)$/.exec(request.prompt.split('\n', 1)[0] ?? '');
    if (task) {
      const [, id, name] = task as unknown as [string, string, string];
      const again = request.prompt.includes('An earlier agent for this task');
      const listed = (/^touches: (.*)$/m.exec(request.prompt)?.[1] ?? '').split(',').map((file) => file.trim()).filter((file) => file !== '' && file !== 'none');
      const files = listed.length > 0 ? listed : [`fake/${id}.txt`];
      emit({ type: 'plan.updated', data: { done: 0, total: files.length } });
      if (!(await tool('Read', 'reading the design'))) return { ok: false };
      if (name.includes('[fail]') && !again) return { ok: false, error: 'the fake task was told to fail' };
      for (const [index, relative] of files.entries()) {
        const file = path.join(cwd, relative);
        const verdict = await request.beforeEdit(file);
        if (signal.aborted) return { ok: false };
        if (!verdict.proceed && !(await request.beforeEdit(file)).proceed) return { ok: false, error: verdict.reason };
        const write = async () => {
          await mkdir(path.dirname(file), { recursive: true });
          await appendFile(file, `${id} · ${name}\n`);
        };
        if (!(await tool('Write', `writing ${relative}`, write))) return { ok: false };
        emit({ type: 'plan.updated', data: { done: index + 1, total: files.length } });
      }
      // Written the way a shell command would: the radar never hears of it, so two of these collide only when combined.
      if (name.includes('[clash]') && !again && !(await tool('Bash', `$ echo ${id} > ${CLASH_FILE}`, () => writeFile(path.join(cwd, CLASH_FILE), `${id}\n`)))) return { ok: false };
      return { ok: true, costUsd: 0, turns: 2 };
    }

    emit({ type: 'plan.updated', data: { done: 0, total: 3 } });
    if (!(await tool('Read', 'reading README.md'))) return { ok: false };
    emit({ type: 'plan.updated', data: { done: 1, total: 3 } });
    emit({ type: 'agent.said', data: { text: `On it: ${request.prompt.split('\n', 1)[0]}` } });

    // Like a real agent: when told the file moved under it, look again and retry.
    const file = path.join(cwd, (await reposIn(cwd))[0]!, FAKE_FILE);
    for (let attempt = 0; ; attempt++) {
      const verdict = await request.beforeEdit(file);
      if (signal.aborted) return { ok: false };
      if (verdict.proceed) break;
      if (attempt === 2) return { ok: false, error: verdict.reason };
      emit({ type: 'agent.said', data: { text: verdict.reason } });
      if (!(await tool('Read', `reading ${FAKE_FILE}`))) return { ok: false };
    }
    if (!(await tool('Write', `writing ${FAKE_FILE}`, () => appendFile(file, `${request.prompt.split('\n', 1)[0]}\ntwo\nthree\n`)))) {
      return { ok: false };
    }
    emit({ type: 'plan.updated', data: { done: 2, total: 3 } });

    if (!(await request.askPermission('Bash', 'Run npm test'))) {
      return signal.aborted ? { ok: false } : { ok: false, error: 'npm test was declined' };
    }
    if (!(await tool('Bash', '$ npm test'))) return { ok: false };
    emit({ type: 'plan.updated', data: { done: 3, total: 3 } });
    return { ok: true, costUsd: 0, turns: 3 };
  }
}

/** What a parent would do with its brief, as far as a few regular expressions can tell. Returns its reply, if any. */
async function asParent({ prompt, tools }: SessionRequest): Promise<string> {
  const use = (name: string, input: Record<string, string>) => tools!.find((lent) => lent.name === name)!.handle(input);
  const nowAt = prompt.lastIndexOf('\n## Now\n');
  const now = prompt.slice(nowAt);

  const question = /^\n## Now\n.+ asks \(questionId ([^)]+)\):\n(.*)$/m.exec(now);
  if (question) {
    for (const [, seq, word] of prompt.slice(0, nowAt).matchAll(/^\[[^\]]+\] you \(message:(\d+)\): no ([a-z]{3,})\b/gim)) {
      if (question[2]!.toLowerCase().includes(word!.toLowerCase().replace(/(es|s)$/, ''))) {
        await use('answer_question', { questionId: question[1]!, answer: 'no', from: `message:${seq}` });
        break;
      }
    }
    return '';
  }

  const said = now.replace(/^\n## Now\nThe person said \(message:\d+\):\n/, '').trim();
  const tell = /^tell (?:the )?(spec writer|\S+?),? (?:that |to )?([\s\S]+)$/i.exec(said);
  if (tell) return use('relay_message', { to: tell[1]!, text: tell[2]! });
  const stop = /^stop (.+?)[.!]?$/i.exec(said);
  if (stop) return use('stop_agents', { who: stop[1]! });
  if (/\bmerge\b/i.test(said)) return 'Factree does not merge. The pull request is yours to merge.';
  if (/where are we|status/i.test(said)) {
    const agents = prompt.slice(prompt.lastIndexOf('\n## Agents under this spec\n'), nowAt);
    const standing = [...agents.matchAll(/^- (\S+) · ([^·\n]+)/gm)].map(([, name, state]) => `${name} ${state!.trim()}`);
    return standing.length > 0 ? `So far: ${standing.join(', ')}.` : 'No agent has started yet.';
  }
  return `Noted: ${said}`;
}

/** What a branch namer would report, as far as a few regular expressions can tell. */
function namingIn(prompt: string): Record<string, string> {
  const purpose = /^## Purpose\n+(.*)$/m.exec(prompt)?.[1] ?? '';
  const type = /\b(fix|bug)/i.test(purpose) ? 'fix' : 'feat';
  const report: Record<string, string> = { type };
  for (const [, field, text] of prompt.matchAll(/^<file name="[^"]*" field="(\w+)">\n([\s\S]*?)\n<\/file>$/gm)) {
    const forms = text!
      .split('\n')
      .filter((line) => /\bbranches\b/i.test(line))
      .flatMap((line) => [...line.matchAll(/`([^`\s]*<[^`\s]*)`/g)].map((match) => match[1]!));
    const form = forms.find((candidate) => type === 'fix' && /^(bug|hot)?fix/.test(candidate)) ?? forms[0];
    if (!form || report[field!]) continue;
    report[field!] = form.replace(/<(?:ticket|issue)>/gi, '{ticket}').replace(/<(?:user|login|name)>/gi, '{user}').replace(/<[^>]*>/g, '{id}');
  }
  return report;
}
