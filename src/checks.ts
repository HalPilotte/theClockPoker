export type DisplayCheck = {
  at: string;
  status: 'ok' | 'error';
  detail?: string;
};

/** In-memory ring, kept separate from sessions, hands, and history. */
export class CheckRing {
  private items: DisplayCheck[] = [];

  push(item: DisplayCheck): void {
    this.items.push(item);
    if (this.items.length > 50) this.items.shift();
  }

  list(): DisplayCheck[] {
    return this.items.slice();
  }
}
