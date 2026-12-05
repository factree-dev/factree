// The server's JSON API, from the browser.

export interface Meta {
  repo: string;
  root: string;
  /** The repos of a multi-repo workspace by name, or null when one repo is served. */
  repos: string[] | null;
  runtime: string;
  permissionMode: string;
  maxLanes: number;
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
  return payload;
}

export const getMeta = () => call<Meta>('GET', '/api/meta');
export const startLane = (prompt: string) => call<{ laneId: string }>('POST', '/api/lanes', { prompt });
export const stopLane = (laneId: string) => call<object>('POST', `/api/lanes/${laneId}/stop`, {});
export const answerAsk = (laneId: string, requestId: string, allow: boolean) =>
  call<object>('POST', `/api/lanes/${laneId}/permissions/${requestId}`, { allow });
export const pairLanes = (laneId: string, collisionId: string) => call<object>('POST', `/api/lanes/${laneId}/collisions/${collisionId}/pair`, {});
export const discardLane = (laneId: string) => call<object>('POST', `/api/lanes/${laneId}/discard`, {});
export const verifyLane = (laneId: string) => call<{ laneId: string }>('POST', `/api/lanes/${laneId}/verify`, {});
/** Build a spec: `planning` says a planner was started first, because it has no plan for the spec as it now reads. */
export const buildSpec = (specId: string) => call<{ planning: boolean }>('POST', `/api/specs/${encodeURIComponent(specId)}/build`, {});
export const retryTask = (specId: string, taskId: string) => call<{ laneId: string }>('POST', `/api/specs/${encodeURIComponent(specId)}/tasks/${taskId}/retry`, {});
export const sendBack = (specId: string, scenarioId: string) =>
  call<{ laneId: string }>('POST', `/api/specs/${encodeURIComponent(specId)}/scenarios/${scenarioId}/rebuild`, {});
export const writeSpec = (request: string, specId?: string) => call<{ laneId: string }>('POST', '/api/specs', { request, specId });
/** What the person types in a spec's conversation: its parent reads it and replies there. */
export const sayToSpec = (specId: string, text: string) => call<object>('POST', `/api/specs/${encodeURIComponent(specId)}/conversation`, { text });
export const answerQuestion = (laneId: string, questionId: string, answer: string) => call<object>('POST', `/api/lanes/${laneId}/questions/${questionId}`, { answer });
export const sayToLane = (laneId: string, text: string) => call<object>('POST', `/api/lanes/${laneId}/messages`, { text });
export const interruptLane = (laneId: string) => call<object>('POST', `/api/lanes/${laneId}/interrupt`, {});
export const resumeLane = (laneId: string, text?: string) => call<object>('POST', `/api/lanes/${laneId}/resume`, { text });
/** Delete a spec with everything Factree made for it. Refused with "No such spec." when it is already gone. */
export const deleteSpec = (specId: string) => call<object>('DELETE', `/api/specs/${encodeURIComponent(specId)}`);
