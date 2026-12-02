// How many lanes may run at once. The rest wait in order.

export class Slots {
  private taken = 0;
  private readonly queue: Array<(granted: boolean) => void> = [];

  constructor(private readonly max: number) {}

  /** Take a slot now if one is free. */
  tryAcquire(): boolean {
    if (this.taken >= this.max) return false;
    this.taken += 1;
    return true;
  }

  /** Wait in line. Resolves true with a slot, or false if `signal` aborts first. */
  wait(signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const entry = (granted: boolean) => {
        signal.removeEventListener('abort', leave);
        resolve(granted);
      };
      const leave = () => {
        this.queue.splice(this.queue.indexOf(entry), 1);
        entry(false);
      };
      signal.addEventListener('abort', leave, { once: true });
      this.queue.push(entry);
    });
  }

  /** Give a slot back; the next lane in line takes it. */
  release(): void {
    const next = this.queue.shift();
    if (next) next(true);
    else this.taken -= 1;
  }
}
