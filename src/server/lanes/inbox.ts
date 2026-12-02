// The human's messages to one running session: pushed by the page, read in order by the runtime.

export class Inbox implements AsyncIterable<string> {
  private readonly waiting: string[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string): void {
    if (this.closed) return;
    this.waiting.push(text);
    this.wake?.();
  }

  /** No more messages: the session is over. Ends anyone iterating. */
  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    for (;;) {
      const next = this.waiting.shift();
      if (next !== undefined) yield next;
      else if (this.closed) return;
      else {
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = null;
      }
    }
  }
}
