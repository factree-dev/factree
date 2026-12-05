// `npm run verifier-trial -- <folder> [--keep]`: runs the verifier on the cases of a folder, for the checkout
// this is run in.

import path from 'node:path';
import { parseArgs } from 'node:util';
import { git } from '../../git/repo.ts';
import { ClaudeRuntime } from '../../runtime/claude.ts';
import { FakeRuntime } from '../../runtime/fake.ts';
import type { Runtime } from '../../runtime/runtime.ts';
import { runTrial } from './run.ts';

const USAGE = 'Usage: npm run verifier-trial -- <folder> [--keep]';

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ options: { keep: { type: 'boolean', default: false } }, allowPositionals: true });
  const [named, ...more] = positionals;
  if (named === undefined || more.length > 0) throw new Error(USAGE);

  const runtime: Runtime =
    process.env.FACTREE_RUNTIME === 'fake'
      ? new FakeRuntime(Number(process.env.FACTREE_FAKE_STEP_MS ?? 0))
      : new ClaudeRuntime('acceptEdits', false, path.resolve(import.meta.dirname, '../../../../plugins/factree'));

  return runTrial({
    // npm runs a script from the package root; INIT_CWD is where the person typed it.
    folder: path.resolve(process.env.INIT_CWD ?? process.cwd(), named),
    named,
    checkout: await git(process.cwd(), 'rev-parse', '--show-toplevel'),
    runtime,
    keep: values.keep,
    print: (line) => console.log(line),
  });
}

main()
  .catch((error: unknown) => {
    console.error(`verifier-trial: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  })
  // Once the output is out: a pipe may still hold it.
  .then((code) => process.stdout.write('', () => process.exit(code)));
