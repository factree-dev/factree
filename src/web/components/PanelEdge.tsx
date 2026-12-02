import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Panel } from '../panelLimits.ts';
import { resetPanelSize, setPanelSize, usePanelSize } from '../panelSize.ts';
import styles from './PanelEdge.module.css';

const KEY_STEP = 16;
const PRIMARY_BUTTON = 1; // its bit in `buttons`

interface Edge {
  label: string;
  orientation: 'vertical' | 'horizontal';
  /** Where the pointer is along the axis the edge moves on, counted in the direction that grows the panel. */
  along: (event: PointerEvent) => number;
  /** The arrow keys of that axis, and how far each moves the edge. */
  arrows: Record<string, number>;
}

const EDGES: Record<Panel, Edge> = {
  sidebar: {
    label: 'Resize the sidebar',
    orientation: 'vertical',
    along: (event) => event.clientX,
    arrows: { ArrowRight: KEY_STEP, ArrowLeft: -KEY_STEP },
  },
  dock: {
    label: 'Resize the session',
    orientation: 'horizontal',
    along: (event) => -event.clientY,
    arrows: { ArrowUp: KEY_STEP, ArrowDown: -KEY_STEP },
  },
};

/**
 * The edge of a panel that the person can move: drag it, or focus it and press an arrow key; a double click or
 * Enter puts the panel back to its default size. Drawn only while the panel is expanded or open, in a
 * positioned parent that does not clip it, and never inside a button.
 */
export function PanelEdge({ panel }: { panel: Panel }) {
  const { size, limits } = usePanelSize(panel);
  const { label, orientation, along, arrows } = EDGES[panel];
  const drag = useRef<{ pointerId: number; from: number; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    // Captured, the edge also hears a release outside the window, and the click that follows stays on it.
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, from: along(event), size };
    setDragging(true);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if ((event.buttons & PRIMARY_BUTTON) === 0) end(event);
    else setPanelSize(panel, drag.current.size + along(event) - drag.current.from);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const step = arrows[event.key];
    if (step === undefined && event.key !== 'Enter') return;
    // The page neither scrolls nor takes the key as one of its own.
    event.preventDefault();
    event.stopPropagation();
    if (step === undefined) resetPanelSize(panel);
    else setPanelSize(panel, size + step);
  };

  return (
    <div
      className={styles.edge}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(size)}
      aria-valuemin={Math.round(limits.min)}
      aria-valuemax={Math.round(limits.max)}
      data-panel={panel}
      data-dragging={dragging}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onMouseDown={(event) => event.preventDefault()} // no text is selected, and the focus stays where it was
      onDoubleClick={() => resetPanelSize(panel)}
      onKeyDown={onKeyDown}
    />
  );
}
