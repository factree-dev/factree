// The messages to one running session: pushed by the page or offered by the parent, read in order by
// the runtime.

interface Message {
  text: string;
  /** For an offered message: say whether the runtime took it. */
  settle?: (taken: boolean) => void;
}

export class Inbox implements AsyncIterable<string> {
  private readonly waiting: Message[] = [];
  /** Offered messages nothing has been said about yet. */
  private readonly offered = new Set<Message>();
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string): void {
    this.add({ text });
  }

  /**
   * Push a message and report whether the runtime took it: read it and came back for the next one. A reader that
   * is handed a message and never returns has not passed it on. False once `giveUp` aborts, which withdraws a
   * message still unread, or when the inbox closes first.
   */
  offer(text: string, giveUp?: AbortSignal): Promise<boolean> {
    if (this.closed || giveUp?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const message: Message = { text };
      const withdraw = () => message.settle?.(false);
      message.settle = (taken) => {
        if (!this.offered.delete(message)) return;
        giveUp?.removeEventListener('abort', withdraw);
        const unread = this.waiting.indexOf(message);
        if (unread >= 0) this.waiting.splice(unread, 1);
        resolve(taken);
      };
      this.offered.add(message);
      giveUp?.addEventListener('abort', withdraw);
      this.add(message);
    });
  }

  /** No more messages: the session is over. Ends anyone iterating, and no offered message arrives any more. */
  close(): void {
    this.closed = true;
    for (const message of [...this.offered]) message.settle?.(false);
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    for (;;) {
      const next = this.waiting.shift();
      if (next !== undefined) {
        yield next.text;
        next.settle?.(true);
      } else if (this.closed) return;
      else {
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = null;
      }
    }
  }

  private add(message: Message): void {
    if (this.closed) return;
    this.waiting.push(message);
    this.wake?.();
  }
}
