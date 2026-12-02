// Doing what the person asked, and the one line that says when it could not be done.
import { useCallback, useState } from 'react';
import { setDockOpen } from './dockOpen.ts';

/** Never rejects; says whether it worked. */
export type Attempt = (action: Promise<unknown>) => Promise<boolean>;

/** A fetch that got no answer rejects with a TypeError, whose own words differ per browser. */
export const failureWords = (failure: unknown): string =>
  failure instanceof TypeError ? 'That did not work: the server did not answer.' : failure instanceof Error && failure.message ? failure.message : 'That did not work.';

/** The line is in the session dock, so a failure opens it. The next attempt clears the line. */
export function useAttempt(): { attempt: Attempt; notice: string | null; clear: () => void } {
  const [notice, setNotice] = useState<string | null>(null);
  const clear = useCallback(() => setNotice(null), []);
  const attempt = useCallback<Attempt>(async (action) => {
    setNotice(null);
    try {
      await action;
      return true;
    } catch (failure) {
      setNotice(failureWords(failure));
      setDockOpen(true);
      return false;
    }
  }, []);
  return { attempt, notice, clear };
}
