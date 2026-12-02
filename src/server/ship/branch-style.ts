// Branch patterns: the one that most merged branches share, and a pattern filled in for a spec. Pure: no git, no gh.
//
// A pattern is a branch name with placeholders: {id} (the spec's id), {id_} (the id with `_` for `-`),
// {ticket} and {user}. The type's word is already written in, as in `feature/{ticket}-{id}`.

export type ChangeType = 'feat' | 'fix' | 'docs' | 'refactor' | 'chore';

export interface MergedBranch {
  branch: string;
  /** The GitHub login of the pull request's author. */
  author: string;
}

type WordSeparator = '-' | '_';

const IGNORED_PREFIXES = ['factree/', 'dependabot/', 'renovate/'];
const FEWEST_COUNTED = 5;

/** Words that say what kind of change a branch is, with the type each stands for; null is a kind Factree never picks. */
const TYPE_WORDS = new Map<string, ChangeType | null>([
  ['feat', 'feat'], ['feature', 'feat'], ['features', 'feat'],
  ['fix', 'fix'], ['fixes', 'fix'], ['bug', 'fix'], ['bugfix', 'fix'], ['hotfix', 'fix'],
  ['doc', 'docs'], ['docs', 'docs'],
  ['refactor', 'refactor'], ['refactoring', 'refactor'],
  ['chore', 'chore'], ['chores', 'chore'],
  ['build', null], ['ci', null], ['perf', null], ['style', null], ['test', null], ['tests', null],
]);

/** Upper case only, so that `patch-1` is not a ticket. */
const TICKET = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?![A-Za-z0-9])/;

/** Stands for the type's word while styles are compared; it never reaches a finished pattern. */
const TYPE = '{type}';

interface ParsedBranch {
  /** The leading segments, with {user}, {type} and {ticket} for what differs from branch to branch. */
  leading: string[];
  /** The type's word as this branch writes it. */
  typeWord?: string;
  /** Whether the last segment holds a ticket. */
  ticket: boolean;
  /** How the ticket is joined to the description; unknown when there is nothing but the ticket. */
  join?: { ticketFirst: boolean; separator: string };
  /** The word separators this branch's description fits: both for a single word, none when it mixes them. */
  separators: WordSeparator[];
}

/** The pattern that more than half of the counted branches share, with the word for `type` written in. */
export function sharedPattern(merged: MergedBranch[], type: ChangeType): string | null {
  const counted = merged
    .filter(({ branch }) => !IGNORED_PREFIXES.some((prefix) => branch.startsWith(prefix)))
    .map(parseBranch);
  if (counted.length < FEWEST_COUNTED) return null;

  const groups = new Map<string, ParsedBranch[]>();
  for (const branch of counted) {
    const key = JSON.stringify([branch.leading, branch.ticket]);
    groups.set(key, [...(groups.get(key) ?? []), branch]);
  }
  for (const group of groups.values()) {
    const fitting = (separator: WordSeparator) => group.filter((branch) => branch.separators.includes(separator));
    const separator = fitting('_').length > fitting('-').length ? '_' : '-';
    const sharing = fitting(separator);
    if (sharing.length * 2 > counted.length) return patternOf(sharing, separator, typeWordFor(type, counted));
  }
  return null;
}

/** The branch name a pattern gives for these values, or null when the pattern cannot be filled in. */
export function fillPattern(pattern: string, values: { id: string; ticket?: string; user?: string }): string | null {
  const { id, ticket, user } = values;
  if (!/\{id_?\}/.test(pattern)) return null;
  if (pattern.includes('{user}') && !user) return null;
  if (/[{}\s]/.test(pattern.replace(/\{(?:id_?|ticket|user)\}/g, ''))) return null;

  const wanted = ticket && !startsWithTicket(id, ticket) ? pattern : withoutTicket(pattern);
  const filled: Record<string, string | undefined> = {
    '{id}': id,
    '{id_}': id.replaceAll('-', '_'),
    '{ticket}': ticket,
    '{user}': user,
  };
  return wanted.replace(/\{[a-z_]+\}/g, (placeholder) => filled[placeholder] ?? '');
}

/** The first ticket key, like `ABC-123`, that the sources name, also inside a URL. */
export function ticketOf(sources: string[]): string | undefined {
  for (const source of sources) {
    const ticket = TICKET.exec(source)?.[0];
    if (ticket) return ticket;
  }
  return undefined;
}

function parseBranch({ branch, author }: MergedBranch): ParsedBranch {
  const segments = branch.split('/');
  const last = segments.pop() ?? '';
  let typeWord: string | undefined;
  const leading = segments.map((segment) => {
    if (segment.toLowerCase() === author.toLowerCase()) return '{user}';
    if (typeWord === undefined && TYPE_WORDS.has(segment.toLowerCase())) {
      typeWord = segment;
      return TYPE;
    }
    return TICKET.exec(segment)?.[0] === segment ? '{ticket}' : segment;
  });
  return { leading, typeWord, ...parseDescription(last) };
}

function parseDescription(text: string): Pick<ParsedBranch, 'ticket' | 'join' | 'separators'> {
  const found = TICKET.exec(text);
  if (!found) return { ticket: false, separators: separatorsOf(text) };
  const before = text.slice(0, found.index);
  const after = text.slice(found.index + found[0].length);
  const ticketFirst = after !== '';
  const separator = (ticketFirst ? /^[-_.]+/.exec(after) : /[-_.]+$/.exec(before))?.[0];
  // The separators that touch the ticket join it to the description; they say nothing about its words.
  const words = [before.replace(/[-_.]+$/, ''), after.replace(/^[-_.]+/, '')].filter((part) => part !== '');
  const fits = words.map(separatorsOf);
  return {
    ticket: true,
    join: separator ? { ticketFirst, separator } : undefined,
    separators: (['-', '_'] as const).filter((each) => fits.every((fit) => fit.includes(each))),
  };
}

function separatorsOf(description: string): WordSeparator[] {
  const dash = description.includes('-');
  const underscore = description.includes('_');
  if (dash && underscore) return [];
  if (dash) return ['-'];
  return underscore ? ['_'] : ['-', '_'];
}

function patternOf(sharing: ParsedBranch[], separator: WordSeparator, typeWord: string): string {
  const { leading, ticket } = sharing[0]!;
  const id = separator === '_' ? '{id_}' : '{id}';
  const joined = (join: ParsedBranch['join']) =>
    join && (join.ticketFirst ? `{ticket}${join.separator}${id}` : `${id}${join.separator}{ticket}`);
  const description = ticket
    ? (commonest(sharing.flatMap((branch) => joined(branch.join) ?? [])) ?? `{ticket}${separator}${id}`)
    : id;
  return [...leading.map((segment) => (segment === TYPE ? typeWord : segment)), description].join('/');
}

function typeWordFor(type: ChangeType, counted: ParsedBranch[]): string {
  const words = counted.flatMap((branch) => branch.typeWord ?? []);
  return commonest(words.filter((word) => TYPE_WORDS.get(word.toLowerCase()) === type)) ?? type;
}

/** The text that comes up most; the earliest of them on a tie. */
function commonest(texts: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0];
}

function startsWithTicket(id: string, ticket: string): boolean {
  return `${id}-`.toLowerCase().startsWith(`${ticket}-`.toLowerCase());
}

/** Drops {ticket} and the separator that joined it, keeping a `/` that still divides two segments. */
function withoutTicket(pattern: string): string {
  return pattern
    .replace(/[-_.]+\{ticket\}(?=\/|$)/g, '')
    .replace(/\{ticket\}(?:[-_.]+|\/)/g, '')
    .replace(/\/\{ticket\}$/, '')
    .replaceAll('{ticket}', '');
}
