// Reads a Factree spec (plugins/factree/skills/spec-format): OpenSpec requirement and
// scenario blocks with stable ids, plus front matter, open questions and an optional flow.
// A plain OpenSpec file without ids reads too; its ids are then positions in the document.

import type { FlowStep, OpenQuestion, Requirement, Scenario } from '../../shared/events.ts';

export interface ParsedSpec {
  hasFrontMatter: boolean;
  frontMatter: Record<string, string | string[]>;
  title: string | null;
  /** Section bodies by lower-cased `## ` heading. */
  sections: Record<string, string>;
  requirements: Requirement[];
  scenarios: Scenario[];
  questions: OpenQuestion[];
  flow: FlowStep[];
  /** Lines of a flow block that are not `From -> To`. */
  badFlowLines: string[];
  /** What the software must do, and nothing about how it was or will be built: the verifier's brief. */
  behaviour: string;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BEHAVIOUR_SECTIONS = ['purpose', 'scope', 'requirements', 'sketch'];
const IDS = /\b[A-Z]\d+(?:\.S\d+)?\b/g;

export function parseSpec(markdown: string): ParsedSpec {
  const lines = markdown.split(/\r?\n/);
  const spec: ParsedSpec = {
    hasFrontMatter: false,
    frontMatter: {},
    title: null,
    sections: {},
    requirements: [],
    scenarios: [],
    questions: [],
    flow: [],
    badFlowLines: [],
    behaviour: '',
  };

  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      spec.hasFrontMatter = true;
      spec.frontMatter = parseFrontMatter(lines.slice(1, end));
      start = end + 1;
    }
  }

  let section = '';
  let requirement: Requirement | null = null;
  let scenario: Scenario | null = null;
  let fence: string | null = null; // the info string of the open code fence, if any

  for (const raw of lines.slice(start)) {
    const fenceMark = /^\s*(```|~~~)\s*(\S*)/.exec(raw);
    if (fenceMark) {
      fence = fence === null ? fenceMark[2]! : null;
      if (section) spec.sections[section] += `${raw}\n`;
      continue;
    }
    const heading = fence === null ? HEADING.exec(raw) : null;

    if (!heading) {
      const text = raw.trim();
      if (section) spec.sections[section] += `${raw}\n`;
      if (text === '' || text.startsWith('<!--')) continue;
      if (fence === 'flow' && section === 'sketch') readFlowLine(spec, text);
      else if (fence !== null) continue;
      else if (section === 'open questions') readQuestion(spec, text);
      else if (scenario) scenario.steps.push(text.replace(/^[-*]\s+/, ''));
      else if (requirement) readRequirementLine(requirement, text);
      continue;
    }

    const [, hashes, text] = heading as unknown as [string, string, string];
    const labelled = /^(Requirement|Scenario):\s*(.+)$/i.exec(text);
    const kind = labelled?.[1]?.toLowerCase();
    if (hashes.length === 1 && spec.title === null) {
      spec.title = text;
    } else if (hashes.length === 2) {
      section = text.toLowerCase();
      spec.sections[section] = '';
      requirement = scenario = null;
      continue;
    } else if (kind === 'requirement') {
      const named = /^(R\d+)\s+(.*)$/.exec(labelled![2]!);
      requirement = { id: named?.[1] ?? `R${spec.requirements.length + 1}`, name: named?.[2] ?? labelled![2]!, statement: '', blockedBy: [] };
      spec.requirements.push(requirement);
      scenario = null;
    } else if (kind === 'scenario') {
      const named = /^(S\d+)\s+(.*)$/.exec(labelled![2]!);
      const within = spec.scenarios.filter((other) => other.requirementId === (requirement?.id ?? '')).length;
      const local = named?.[1] ?? `S${within + 1}`;
      scenario = {
        id: requirement ? `${requirement.id}.${local}` : local,
        name: named?.[2] ?? labelled![2]!,
        requirement: requirement?.name ?? '',
        requirementId: requirement?.id ?? '',
        steps: [],
      };
      spec.scenarios.push(scenario);
    } else {
      scenario = null;
      if (hashes.length <= 3) requirement = null;
    }
    if (section) spec.sections[section] += `${raw}\n`;
  }

  spec.behaviour = BEHAVIOUR_SECTIONS.filter((name) => spec.sections[name]?.trim())
    .map((name) => `## ${name[0]!.toUpperCase()}${name.slice(1)}\n${withoutProvenance(spec.sections[name]!)}`)
    .join('\n')
    .trim();
  return spec;
}

/** `Source:` and `Blocked by:` say where a requirement came from, not what it is. The verifier needs neither. */
const withoutProvenance = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !/^\s*(Source|Blocked by):/i.test(line))
    .join('\n');

function readRequirementLine(requirement: Requirement, text: string): void {
  const blocked = /^Blocked by:\s*(.+)$/i.exec(text);
  if (blocked) requirement.blockedBy.push(...(blocked[1]!.match(IDS) ?? []));
  else if (/^Source:/i.test(text)) requirement.source = text.replace(/^Source:\s*/i, '');
  else if (requirement.statement === '') requirement.statement = text;
}

function readQuestion(spec: ParsedSpec, text: string): void {
  const question = /^[-*]\s+(Q\d+)\s+(.*)$/.exec(text);
  if (!question) return;
  const blocks = /Blocks:\s*([^.]*)/i.exec(question[2]!);
  spec.questions.push({ id: question[1]!, text: question[2]!.replace(/\s*(Owner|Blocks):.*$/i, '').trim(), blocks: blocks?.[1]?.match(IDS) ?? [] });
}

function readFlowLine(spec: ParsedSpec, text: string): void {
  const step = /^(.+?)\s*->\s*(.+?)(?:\s*:\s*(.*?))?\s*(?:\[([^\]]*)\])?$/.exec(text);
  if (!step) return void spec.badFlowLines.push(text);
  spec.flow.push({ from: step[1]!.trim(), to: step[2]!.trim(), action: (step[3] ?? '').trim(), scenarios: step[4]?.match(IDS) ?? [] });
}

/** The small YAML subset the template uses: `key: value`, `key: []`, and `key:` followed by `- item` lines. */
function parseFrontMatter(lines: string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, '');
    const item = /^\s+-\s+(.*)$/.exec(line);
    const pair = /^([\w-]+):\s*(.*)$/.exec(line);
    if (item && listKey) (out[listKey] as string[]).push(unquote(item[1]!));
    else if (pair) {
      const [, key, value] = pair as unknown as [string, string, string];
      const inline = /^\[(.*)\]$/.exec(value);
      if (inline) out[key] = inline[1]!.split(',').map((part) => unquote(part.trim())).filter(Boolean);
      else if (value === '') out[key] = [];
      else out[key] = unquote(value);
      listKey = value === '' ? key : null;
    }
  }
  return out;
}

const unquote = (value: string): string => value.replace(/^(['"])(.*)\1$/, '$2');

/** "INV-42-team-invites" -> "INV-42"; anything else is its own key. */
export const specKey = (specId: string): string => /^[A-Za-z]+-\d+/.exec(specId)?.[0] ?? specId;
