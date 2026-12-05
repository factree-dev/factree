import { useEffect, useMemo, useRef, useState } from 'react';
import { isLive, lanesOfSpec } from '../shared/lanes.ts';
import { DeleteSpec } from './components/DeleteSpec.tsx';
import { Header } from './components/Header.tsx';
import { Sidebar, sidebarOrder } from './components/Sidebar.tsx';
import styles from './App.module.css';
import { setDockOpen } from './dockOpen.ts';
import { go, useFactory, useKeys, useMeta, useRoute } from './hooks.ts';
import { SpecShell } from './pages/SpecShell.tsx';
import { SpecsPage } from './pages/SpecsPage.tsx';
import { stepOf } from './standing.ts';
import { money } from './tone.ts';
import { withoutConsidered } from './waiting.ts';

/**
 * The shell: one event stream, the header, and one of two places.
 *   #/                      every spec
 *   #/spec/<id>[/plan|/build|/verify]   one spec, at one of its four steps (or /scope, /questions, /flow, /raw: a tab of Spec)
 */
export function App() {
  const { line, specs, conversations, connection } = useFactory();
  const meta = useMeta();
  const [place, specId, part] = useRoute();

  // A question its spec's parent is looking at does not wait on the person: no card, no count, nothing amber.
  const lanes = useMemo(() => withoutConsidered(line.lanes, conversations.considering), [line.lanes, conversations.considering]);
  const live = lanes.filter(isLive).length;
  const waiting = lanes.filter((lane) => lane.state === 'needs-you');
  // Where the first thing waiting on a person can be answered: its spec's page, at the step it belongs to.
  const first = waiting[0];
  const waitingHref = !first?.specId ? '#/' : `#/spec/${encodeURIComponent(first.specId)}${stepOf(first)}`;
  // The answer is given in that page's dock, even one the person closed. Home's dock keeps its own rule.
  const followWaiting = () => {
    if (first?.specId) setDockOpen(true);
  };
  const spend = lanes.reduce((sum, lane) => sum + (lane.costUsd ?? 0), conversations.spendUsd);

  const onSpec = place === 'spec' && specId !== undefined;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = () =>
    setCollapsed((was) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, was ? '0' : '1');
      } catch {
        // Without storage the choice just lasts for this visit.
      }
      return !was;
    });
  /** Step through the specs in the order the sidebar lists them. */
  const hop = (delta: number) => {
    const order = sidebarOrder(specs.specs);
    if (order.length === 0) return;
    const index = order.findIndex((spec) => spec.id === specId);
    const next = order[index === -1 ? (delta > 0 ? 0 : order.length - 1) : (index + delta + order.length) % order.length]!;
    go('spec', next.id);
  };

  /** The spec whose delete is waiting to be confirmed, and what Home says once a delete is over. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const open = onSpec && specs.specs.some((spec) => spec.id === specId) ? specId : undefined;
  // A spec that was on this page and no longer exists was deleted, here or in another window: go Home and say so.
  // With the confirmation open the page stays, so the person's Enter gets its answer. An address that never
  // held a spec while live is left alone: it says there is no such spec.
  const wasOpen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (connection !== 'live') return;
    const gone = wasOpen.current !== undefined && wasOpen.current === specId && onSpec && open === undefined;
    if (gone && deleting === null) {
      setSaid(`Deleted ${specId}.`);
      go();
    }
    if (!gone) wasOpen.current = open;
  }, [connection, specId, onSpec, open, deleting]);
  useEffect(() => {
    if (place === 'spec') setSaid(null);
  }, [place, specId]);
  /** The confirmation is over: cancelled, or answered with what Home should say. */
  const closeDelete = (notice?: string) => {
    setDeleting(null);
    if (notice === undefined) return;
    // The answer is what Home says, not the "Deleted" this page would work out for itself.
    wasOpen.current = undefined;
    setSaid(notice);
    go();
  };

  useKeys({
    d: () => open !== undefined && setDeleting(open),
    '0': () => go(),
    // While one of the open spec's agents wants a permission, N denies it on its card: it must not also leave the page.
    n: () => !(open !== undefined && lanesOfSpec(lanes, open).some((lane) => lane.asks.length > 0)) && go(),
    '[': () => hop(-1),
    ']': () => hop(1),
    '\\': toggle,
    '1': () => onSpec && go('spec', specId),
    '2': () => onSpec && go('spec', specId, 'plan'),
    '3': () => onSpec && go('spec', specId, 'build'),
    '4': () => onSpec && go('spec', specId, 'verify'),
  });
  useEffect(() => {
    document.title = waiting.length > 0 ? '● needs you · factree' : live > 0 ? `${live} working · factree` : 'factree';
  }, [waiting.length, live]);

  return (
    <div className={styles.app}>
      <Sidebar specs={specs.specs} lanes={lanes} current={onSpec ? specId : undefined} onHome={place !== 'spec'} collapsed={collapsed} onToggle={toggle} />
      <div className={styles.content}>
        <Header repo={meta?.repo ?? '…'} repos={meta?.repos?.length} connection={connection} waiting={waiting.length} waitingHref={waitingHref} onFollowWaiting={followWaiting} spend={money(spend)} />
        {place === 'spec' ? (
          <SpecShell specs={specs.specs} lanes={lanes} conversations={conversations} specId={specId} part={part} connection={connection} onDelete={() => open !== undefined && setDeleting(open)} />
        ) : (
          <SpecsPage repo={meta?.repo ?? ''} specs={specs.specs} lanes={lanes} conversations={conversations} connection={connection} said={said} />
        )}
      </div>
      {deleting !== null && <DeleteSpec specId={deleting} specs={specs.specs} lanes={lanes} onCancel={() => closeDelete()} onDone={closeDelete} />}
    </div>
  );
}

const COLLAPSED_KEY = 'factree.sidebar.collapsed';

/** The sidebar is open unless the person collapsed it, or the window is too narrow to spare the width. */
function readCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(COLLAPSED_KEY);
    if (saved !== null) return saved === '1';
  } catch {
    // fall through to the width rule
  }
  return window.matchMedia('(max-width: 900px)').matches;
}
