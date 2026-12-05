import { useEffect, useReducer, useState } from 'react';
import { emptyConversations, reduceConversations, type ConversationsState } from '../shared/conversation.ts';
import type { FactoryEvent } from '../shared/events.ts';
import { emptyLine, reduceLine, type LineState } from '../shared/lanes.ts';
import { emptySpecs, reduceSpecs, type SpecsState } from '../shared/specs.ts';
import { getMeta, type Meta } from './api.ts';

export type Connection = 'connecting' | 'live' | 'reconnecting';

/** The Line, folded live from the server's event stream. EventSource resumes by Last-Event-ID. */
export interface Factory {
  line: LineState;
  specs: SpecsState;
  conversations: ConversationsState;
}

const emptyFactory: Factory = { line: emptyLine, specs: emptySpecs, conversations: emptyConversations };
const reduceFactory = (state: Factory, event: FactoryEvent): Factory => ({
  line: reduceLine(state.line, event),
  specs: reduceSpecs(state.specs, event),
  conversations: reduceConversations(state.conversations, event),
});

export function useFactory(): Factory & { connection: Connection } {
  const [factory, dispatch] = useReducer(reduceFactory, emptyFactory);
  const [connection, setConnection] = useState<Connection>('connecting');

  useEffect(() => {
    const source = new EventSource('/api/events');
    source.onmessage = (message) => dispatch(JSON.parse(message.data as string) as FactoryEvent);
    source.addEventListener('caught-up', () => setConnection('live'));
    source.onerror = () => setConnection('reconnecting');
    return () => source.close();
  }, []);

  return { ...factory, connection };
}

export function useMeta(): Meta | null {
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    getMeta().then(setMeta, () => setMeta(null));
  }, []);
  return meta;
}

/** The current time, ticking each second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export type KeyMap = Record<string, (event: KeyboardEvent) => void>;

/** Single-key shortcuts; silent while you type in a field or hold a modifier. */
export function useKeys(keys: KeyMap): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const handler = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
      if (handler) {
        event.preventDefault();
        handler(event);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
}

/**
 * The keys of an open dialog. While it is mounted these are the only keys that do anything: every other
 * shortcut on the page is silenced, so nothing starts behind it. A focused button still takes Enter and Space itself.
 */
export function useModalKeys(keys: KeyMap): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      event.stopImmediatePropagation();
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const onButton = (event.target as HTMLElement | null)?.tagName === 'BUTTON';
      if (onButton && (event.key === 'Enter' || event.key === ' ')) return;
      const handler = keys[event.key];
      if (handler) {
        event.preventDefault();
        handler(event);
      }
    };
    // Capture, on the window: it hears the key before any `useKeys` listener does.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
}

/** The part of the URL after `#/`, split on slashes. `#/verify/INV-42` -> ['verify', 'INV-42']. */
export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export const go = (...parts: string[]): void => {
  window.location.hash = `/${parts.map(encodeURIComponent).join('/')}`;
};
