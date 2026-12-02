// Is this spec fit to build from? Errors block approval; warnings are shown and left to judgement.
// The rules are the checkable half of plugins/factree/skills/spec-format.

import type { SpecProblem } from '../../shared/events.ts';
import type { ParsedSpec } from './parse.ts';

/** Words that mean nothing to a test until someone says how much. */
const VAGUE = [
  'fast', 'quick', 'quickly', 'large', 'small', 'many', 'few', 'scalable', 'robust', 'secure', 'simple', 'intuitive',
  'user-friendly', 'gracefully', 'appropriate', 'appropriately', 'reasonable', 'soon', 'real-time', 'minimal', 'etc',
];
const VAGUE_PATTERN = new RegExp(`(?<![\\w-])(${VAGUE.join('|')})(?![\\w-])`, 'i');
const REQUIRED_SECTIONS = ['purpose', 'scope', 'requirements', 'decisions', 'open questions'];

export function validateSpec(spec: ParsedSpec, specId: string): SpecProblem[] {
  const problems: SpecProblem[] = [];
  const about = (message: string) => /^(?:Scenario )?([RQ]\d+(?:\.S\d+)?)\b/.exec(message)?.[1];
  const kindOf = (message: string): SpecProblem['kind'] => (/ says "/.test(message) ? 'vague' : /^Flow step .* has no scenario/.test(message) ? 'gap' : undefined);
  const error = (message: string) => problems.push({ level: 'error', message, at: about(message) });
  const warn = (message: string) => problems.push({ level: 'warning', message, at: about(message), kind: kindOf(message) });

  // Front matter and sections
  if (!spec.hasFrontMatter) warn('No front matter. Add id, title, owner and sources (see factree:spec-format).');
  else {
    const id = spec.frontMatter.id;
    if (typeof id !== 'string' || id === '') error('Front matter has no id.');
    else if (id !== specId) error(`Front matter id "${id}" does not match the folder name "${specId}".`);
    const sources = spec.frontMatter.sources;
    if (!Array.isArray(sources) || sources.length === 0) warn('Front matter lists no sources: where did this requirement come from?');
  }
  for (const section of REQUIRED_SECTIONS) {
    if (!(section in spec.sections)) (section === 'requirements' ? error : warn)(`Missing the "${title(section)}" section.`);
  }
  if ('scope' in spec.sections && !/\*\*Anti-goals:\*\*\s*\S/i.test(spec.sections.scope!)) {
    warn('Scope has no Anti-goals: what would make this a failure even if it technically works?');
  }

  // Requirements and scenarios
  if (spec.requirements.length === 0) error('No requirements. Add at least one "### Requirement: R1 <Name>".');
  const retired = Array.isArray(spec.frontMatter.retired) ? spec.frontMatter.retired : [];
  for (const id of duplicates([...spec.requirements.map((r) => r.id), ...spec.scenarios.map((s) => s.id), ...spec.questions.map((q) => q.id)])) {
    error(`${id} is used more than once. Ids are never reused.`);
  }
  for (const requirement of spec.requirements) {
    const scenarios = spec.scenarios.filter((scenario) => scenario.requirementId === requirement.id);
    if (retired.includes(requirement.id)) error(`${requirement.id} is listed as retired and must not be reused.`);
    if (requirement.statement === '') error(`${requirement.id} has no statement.`);
    else if (!/\b(SHALL|MUST)\b/.test(requirement.statement)) {
      (/\b(SHOULD|MAY)\b/.test(requirement.statement) ? warn : error)(
        `${requirement.id} does not say SHALL or MUST: state one behaviour the software must have.`,
      );
    }
    if (scenarios.length === 0) error(`${requirement.id} has no scenario, so nothing can prove it.`);
    const vague = VAGUE_PATTERN.exec(requirement.statement);
    if (vague) warn(`${requirement.id} says "${vague[1]}": say how much, so a test can tell.`);
    for (const question of requirement.blockedBy) {
      if (!spec.questions.some((open) => open.id === question)) error(`${requirement.id} is blocked by ${question}, which is not an open question.`);
    }
  }
  for (const scenario of spec.scenarios) {
    const has = (word: string) => scenario.steps.some((step) => new RegExp(`^\\*\\*${word}\\*\\*`, 'i').test(step));
    if (scenario.requirementId === '') error(`Scenario ${scenario.id} is not under a requirement.`);
    if (!has('WHEN') || !has('THEN')) error(`${scenario.id} needs a **WHEN** and a **THEN** step.`);
    const vague = scenario.steps.map((step) => VAGUE_PATTERN.exec(step)).find(Boolean);
    if (vague) warn(`${scenario.id} says "${vague[1]}": use a specific value.`);
  }

  // Open questions and flow
  for (const question of spec.questions) {
    for (const blocked of question.blocks) {
      const requirement = spec.requirements.find((candidate) => candidate.id === blocked);
      if (!requirement) error(`${question.id} blocks ${blocked}, which is not a requirement.`);
      else if (!requirement.blockedBy.includes(question.id)) warn(`${question.id} blocks ${blocked}, but ${blocked} has no "Blocked by: ${question.id}".`);
    }
  }
  for (const line of spec.badFlowLines) error(`Flow line "${line}" has no "->".`);
  for (const step of spec.flow) {
    for (const cited of step.scenarios) {
      if (!spec.scenarios.some((scenario) => scenario.id === cited)) error(`The flow cites ${cited}, which is not a scenario.`);
    }
    if (step.scenarios.length === 0) warn(`Flow step "${step.from} -> ${step.to}" has no scenario: nothing proves it.`);
  }
  return problems;
}

/** Why this spec cannot be approved yet, or null when it can. */
export function approvalBlocker(spec: ParsedSpec, problems: SpecProblem[]): string | null {
  const firstError = problems.find((problem) => problem.level === 'error');
  if (firstError) return firstError.message;
  const blocked = spec.requirements.find((requirement) => requirement.blockedBy.length > 0);
  if (blocked) return `${blocked.id} is blocked by open question ${blocked.blockedBy[0]}. Answer it first.`;
  return null;
}

const title = (section: string): string => section[0]!.toUpperCase() + section.slice(1);
const duplicates = (ids: string[]): string[] => [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
