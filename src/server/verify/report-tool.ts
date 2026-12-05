// The tool a verifier reports through: what it may say about a scenario, checked and clipped. What becomes of
// a report is the caller's.

import type { SessionTool } from '../runtime/runtime.ts';
import { REPORT_TOOL } from './prompt.ts';

const TEXT_MAX = 4000;

export type ScenarioReport =
  | { scenarioId: string; status: 'checking' }
  | { scenarioId: string; status: 'pass' | 'fail'; method: string; detail: string; expected?: string; got?: string };

export function reportTool(ids: string[], record: (report: ScenarioReport) => void): SessionTool {
  return {
    name: REPORT_TOOL,
    description: 'Report on one scenario: "checking" when you start on it, then "pass" or "fail" with your evidence.',
    fields: {
      scenario: { description: 'The scenario id.', oneOf: ids },
      status: { description: 'Where this scenario stands.', oneOf: ['checking', 'pass', 'fail'] },
      method: { description: 'How you proved it, in a few words. Required with pass or fail.', optional: true },
      detail: { description: 'Short numbered lines: what you did and what you saw. Required with pass or fail.', optional: true },
      expected: { description: 'On a fail: what the spec says should happen.', optional: true },
      got: { description: 'On a fail: what actually happened.', optional: true },
    },
    handle: async ({ scenario, status, method, detail, expected, got }) => {
      if (!scenario || !ids.includes(scenario)) return `Unknown scenario. Use one of: ${ids.join(', ')}.`;
      if (status === 'checking') {
        record({ scenarioId: scenario, status });
        return `Noted: checking ${scenario}.`;
      }
      if (status !== 'pass' && status !== 'fail') return 'status must be checking, pass or fail.';
      if (!method || !detail) return 'A ruling needs `method` and `detail`. Report again with both.';
      record({ scenarioId: scenario, status, method: clip(method, 80), detail: clip(detail, TEXT_MAX), expected: expected && clip(expected, 400), got: got && clip(got, 400) });
      return `Recorded: ${scenario} ${status}.`;
    },
  };
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
