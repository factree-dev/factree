import { useState, type ReactNode } from 'react';
import { isLive, type LaneView } from '../../shared/lanes.ts';
import { byActivity, type SpecView } from '../../shared/specs.ts';
import { usePanelSize } from '../panelSize.ts';
import { nextMove, standing, whereItStands } from '../standing.ts';
import { PanelEdge } from './PanelEdge.tsx';
import styles from './Sidebar.module.css';

interface Props {
  specs: SpecView[];
  lanes: LaneView[];
  /** The spec that is open, if one is. */
  current: string | undefined;
  onHome: boolean;
  /** Collapsed, it is a narrow rail: each spec is just its four dots. */
  collapsed: boolean;
  onToggle: () => void;
}

/** The order specs appear in the sidebar, and are stepped through with the keyboard: latest activity first. */
export const sidebarOrder = (specs: SpecView[]): SpecView[] => byActivity(specs);

/** Every spec, always in reach: one list, the spec that last had something happen to it first, each with its four steps as dots. */
export function Sidebar({ specs, lanes, current, onHome, collapsed, onToggle }: Props) {
  // Specs still being written have no file yet, so they are listed by the sentence that started them.
  const writing = lanes.filter((lane) => lane.role === 'spec' && !lane.specId && isLive(lane));
  return (
    <SidebarFrame collapsed={collapsed}>
      <nav className={styles.sidebar} data-collapsed={collapsed} aria-label="Specs">
        <div className={styles.top}>
          <a href="#/" className={styles.new} aria-current={onHome ? 'page' : undefined} title="New spec (N)">
            <span aria-hidden="true">+</span>
            <span className={styles.wide}>New spec</span>
            <span className={`${styles.key} ${styles.wide}`}>N</span>
          </a>
          <button type="button" className={styles.toggle} onClick={onToggle} aria-expanded={!collapsed} title={collapsed ? 'Expand the list of specs (\\)' : 'Collapse the list of specs (\\)'}>
            {collapsed ? '»' : '«'}
          </button>
        </div>
        {writing.map((lane) => (
          <a key={lane.id} href="#/" className={styles.item} title={`Writing: ${lane.title}`}>
            <span className={`${styles.title} ${styles.wide}`}>{lane.title}</span>
            <span className={styles.dots} aria-hidden="true">
              <span className={styles.dot} style={{ background: lane.state === 'needs-you' ? 'var(--amber)' : 'var(--blue)' }} />
            </span>
          </a>
        ))}
        <div className={styles.group}>
          {sidebarOrder(specs).map((spec) => (
            <a
              key={spec.id}
              href={spec.id === current ? `#/spec/${encodeURIComponent(spec.id)}` : nextMove(spec, lanes).href}
              className={styles.item}
              aria-current={spec.id === current ? 'page' : undefined}
              title={spec.title}
            >
              <span className={`${styles.title} ${styles.wide}`}>{spec.title}</span>
              <span className={styles.row}>
                <span className={styles.dots} aria-hidden="true">
                  {standing(spec, lanes).map((station) => (
                    <span key={station.key} className={styles.dot} style={{ background: station.color }} />
                  ))}
                </span>
                <span className={`${styles.hint} ${styles.wide}`}>{whereItStands(spec, lanes)}</span>
              </span>
            </a>
          ))}
        </div>
        {specs.length === 0 && writing.length === 0 && !collapsed && <p className={styles.empty}>No specs yet. Start one with a sentence.</p>}
      </nav>
    </SidebarFrame>
  );
}

/**
 * Where the sidebar stands and how wide it is, with the edge that resizes it. A component of its own, so a drag
 * renders only this and not the list of specs. The edge is beside what scrolls, so it stays in place.
 */
function SidebarFrame({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  const { size } = usePanelSize('sidebar');
  // The width glides only between collapsed and expanded: a drag, a key or a resized window must not trail.
  const [settled, setSettled] = useState(collapsed);
  return (
    <div
      className={styles.frame}
      style={collapsed ? undefined : { width: size }}
      data-toggling={settled !== collapsed}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === 'width') setSettled(collapsed);
      }}
    >
      {children}
      {!collapsed && <PanelEdge panel="sidebar" />}
    </div>
  );
}
