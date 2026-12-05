// HTTP surface: a small JSON API, the SSE stream, and the static UI.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Parent } from '../conversation/parent.ts';
import type { EventLog } from '../eventlog/store.ts';
import type { Landing } from '../lanes/landing.ts';
import { LaneError, type LaneService } from '../lanes/service.ts';
import type { Flow } from '../specs/flow.ts';
import type { SpecBuilds } from '../specs/builds.ts';
import type { SpecDeleter } from '../specs/deleter.ts';
import type { SpecWriter } from '../specs/writer.ts';
import type { Verifier } from '../verify/verifier.ts';
import { streamEvents } from './sse.ts';
import { serveStatic } from './static.ts';

export interface Meta {
  /** The name of the folder served. */
  repo: string;
  root: string;
  /** The repos below it, or null when it is one repo itself. */
  repos: string[] | null;
  runtime: string;
  permissionMode: string;
  maxLanes: number;
}

export interface HttpOptions {
  log: EventLog;
  lanes: LaneService;
  landing: Landing;
  builds: SpecBuilds;
  flow: Flow;
  parent: Parent;
  deleter: SpecDeleter;
  /** Who approves when the page does not say: the repo's git user. */
  approver: string;
  writer: SpecWriter;
  verifier: Verifier;
  /** The model of a build agent started from a bare prompt. Absent: the person's Claude Code default. */
  buildModel?: string;
  /** Worked out per request: a repo may have come or gone. */
  meta: () => Promise<Meta>;
  webRoot: string;
  /** Extra origin allowed to call the API (the Vite dev server). */
  devOrigin?: string;
}

const BODY_LIMIT = 256 * 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createHttpServer(options: HttpOptions): Server {
  return createServer((request, response) => {
    handle(options, request, response).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : error instanceof LaneError ? 409 : 500;
      if (status === 500) console.error(error);
      if (response.headersSent) return response.end();
      json(response, status, { error: error instanceof Error ? error.message : 'Something went wrong.' });
    });
  });
}

async function handle(options: HttpOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const method = request.method ?? 'GET';
  guardLocal(request, options.devOrigin);

  if (!url.pathname.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    return serveStatic(options.webRoot, url.pathname, response);
  }

  const route = `${method} ${url.pathname}`;
  if (route === 'GET /api/meta') return json(response, 200, await options.meta());
  if (route === 'GET /api/events') return streamEvents(options.log, request, response, url);
  if (route === 'POST /api/lanes') {
    const body = await readJson(request);
    if (typeof body.prompt !== 'string') throw new HttpError(400, 'Expected { prompt }.');
    return json(response, 201, { laneId: await options.lanes.start(body.prompt, { model: options.buildModel }) });
  }

  const stop = /^POST \/api\/lanes\/([\w-]+)\/stop$/.exec(route);
  if (stop) {
    options.lanes.stop(stop[1]!);
    return json(response, 202, {});
  }
  const laneAction = /^POST \/api\/lanes\/([\w-]+)\/(discard|verify)$/.exec(route);
  if (laneAction) {
    const [, laneId, action] = laneAction as unknown as [string, string, string];
    if (action === 'verify') return json(response, 201, { laneId: await options.verifier.verify(laneId) });
    await options.landing.discard(laneId);
    return json(response, 200, {});
  }
  const remove = /^DELETE \/api\/specs\/([\w.-]+)$/.exec(route);
  if (remove) {
    await options.deleter.delete(remove[1]!);
    return json(response, 200, {});
  }
  const conversation = /^POST \/api\/specs\/([\w.-]+)\/conversation$/.exec(route);
  if (conversation) {
    const body = await readJson(request);
    if (typeof body.text !== 'string') throw new HttpError(400, 'Expected { text }.');
    await options.parent.say(conversation[1]!, body.text);
    return json(response, 202, {});
  }
  const build = /^POST \/api\/specs\/([\w.-]+)\/build$/.exec(route);
  if (build) return json(response, 201, await options.builds.build(build[1]!));
  const retry = /^POST \/api\/specs\/([\w.-]+)\/tasks\/(\w+)\/retry$/.exec(route);
  if (retry) return json(response, 201, { laneId: await options.builds.retry(retry[1]!, retry[2]!) });
  const approve = /^POST \/api\/specs\/([\w.-]+)\/approve$/.exec(route);
  if (approve) {
    const body = await readJson(request);
    await options.flow.approve(approve[1]!, typeof body.by === 'string' && body.by.trim() !== '' ? body.by.trim().slice(0, 80) : options.approver);
    return json(response, 200, {});
  }
  const rebuild = /^POST \/api\/specs\/([\w.-]+)\/scenarios\/([\w.]+)\/rebuild$/.exec(route);
  if (rebuild) return json(response, 201, { laneId: await options.builds.sendBack(rebuild[1]!, rebuild[2]!) });
  const resume = /^POST \/api\/lanes\/([\w-]+)\/resume$/.exec(route);
  if (resume) {
    const body = await readJson(request);
    await options.builds.resume(resume[1]!, typeof body.text === 'string' ? body.text : undefined);
    return json(response, 202, {});
  }
  const message = /^POST \/api\/lanes\/([\w-]+)\/messages$/.exec(route);
  if (message) {
    const body = await readJson(request);
    if (typeof body.text !== 'string') throw new HttpError(400, 'Expected { text }.');
    options.lanes.say(message[1]!, body.text);
    return json(response, 202, {});
  }
  const interrupt = /^POST \/api\/lanes\/([\w-]+)\/interrupt$/.exec(route);
  if (interrupt) {
    await options.lanes.interrupt(interrupt[1]!);
    return json(response, 202, {});
  }
  const reply = /^POST \/api\/lanes\/([\w-]+)\/questions\/([\w-]+)$/.exec(route);
  if (reply) {
    const body = await readJson(request);
    if (typeof body.answer !== 'string') throw new HttpError(400, 'Expected { answer }.');
    options.lanes.reply(reply[1]!, reply[2]!, body.answer);
    return json(response, 202, {});
  }
  if (route === 'POST /api/specs') {
    const body = await readJson(request);
    if (typeof body.request !== 'string') throw new HttpError(400, 'Expected { request }.');
    return json(response, 201, { laneId: await options.writer.write(body.request, typeof body.specId === 'string' ? body.specId : undefined) });
  }
  const pair = /^POST \/api\/lanes\/([\w-]+)\/collisions\/([\w-]+)\/pair$/.exec(route);
  if (pair) {
    options.lanes.pair(pair[1]!, pair[2]!);
    return json(response, 202, {});
  }
  const answer = /^POST \/api\/lanes\/([\w-]+)\/permissions\/([\w-]+)$/.exec(route);
  if (answer) {
    const body = await readJson(request);
    if (typeof body.allow !== 'boolean') throw new HttpError(400, 'Expected { allow }.');
    options.lanes.answer(answer[1]!, answer[2]!, body.allow);
    return json(response, 202, {});
  }
  throw new HttpError(404, 'Not found.');
}

/**
 * This server can start agents on your machine, so only your own browser tab may talk to it:
 * the Host must be loopback (DNS rebinding) and writes must come from our own origin (CSRF).
 */
function guardLocal(request: IncomingMessage, devOrigin?: string): void {
  const host = request.headers.host ?? '';
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname ?? '')) throw new HttpError(403, 'Factree only answers on localhost.');

  if (request.method === 'GET' || request.method === 'HEAD') return;
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== `http://${host}` && origin !== devOrigin) throw new HttpError(403, 'Cross-origin request refused.');
  // A DELETE carries no body, and a browser never sends one across origins without asking first.
  if (request.method === 'DELETE') return;
  if (!(request.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Send application/json.');
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'Body must be a JSON object.');
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
