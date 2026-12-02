// The log over Server-Sent Events: replay everything after the client's last seq, then follow.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FactoryEvent } from '../../shared/events.ts';
import type { EventLog } from '../eventlog/store.ts';

const HEARTBEAT_MS = 20_000;

export function streamEvents(log: EventLog, request: IncomingMessage, response: ServerResponse, url: URL): void {
  const after = Number(request.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0;

  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (event: FactoryEvent) => response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);

  // Appends are synchronous, so nothing can land between the replay and the subscription.
  for (const event of log.since(after)) send(event);
  response.write('event: caught-up\ndata: {}\n\n');
  const unsubscribe = log.subscribe(send);
  const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), HEARTBEAT_MS);

  request.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}
