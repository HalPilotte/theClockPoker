const CLI_WINDOW_MS = 5 * 60 * 1000;
const DESKTOP_WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;
const WINDOW_LIMIT = 20;
const HARD_LIMIT = 100;
const DESKTOP_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 16000, 30000];

const CLI_ALERT =
  'ALERT: 100 failed PIN attempts since start. Writes are locked until you type reset in this terminal.';
const DESKTOP_ALERT =
  'ALERT writes locked after 100 PIN failures since start. Reset from this console.';

export type LockoutProfile = 'cli' | 'desktop';

export class PinLockout {
  private perIp = new Map<string, number>();
  private recent: number[] = [];
  private total = 0;
  private lockedUntil = 0;
  private hard = false;
  private alerted = false;

  constructor(
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly alert: (message: string) => void,
    private readonly profile: LockoutProfile = 'cli',
  ) {}

  isHard(): boolean {
    return this.hard;
  }

  isWindowLocked(now: number): boolean {
    this.expireWindow(now);
    return now < this.lockedUntil;
  }

  delayMs(ip: string): number {
    const prior = this.perIp.get(ip) ?? 0;
    if (this.profile === 'desktop') {
      return DESKTOP_DELAYS_MS[Math.min(prior, DESKTOP_DELAYS_MS.length - 1)] ?? 30000;
    }
    return Math.min(5000, 250 * (prior + 1));
  }

  async wait(ip: string): Promise<void> {
    const ms = this.delayMs(ip);
    if (ms > 0) await this.sleep(ms);
  }

  fail(ip: string, now: number): void {
    this.expireWindow(now);
    this.total += 1;
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    this.recent.push(now);
    const windowMs = this.profile === 'desktop' ? DESKTOP_WINDOW_MS : CLI_WINDOW_MS;
    this.recent = this.recent.filter((stamp) => now - stamp < windowMs);
    if (this.recent.length >= WINDOW_LIMIT) this.lockedUntil = now + LOCK_MS;
    if (this.total >= HARD_LIMIT && !this.hard) {
      this.hard = true;
      if (!this.alerted) {
        this.alerted = true;
        this.alert(this.profile === 'desktop' ? DESKTOP_ALERT : CLI_ALERT);
      }
    }
  }

  success(ip: string): void {
    this.perIp.delete(ip);
    if (this.profile === 'desktop') {
      this.recent = [];
      this.lockedUntil = 0;
    }
  }

  reset(): void {
    this.perIp.clear();
    this.recent = [];
    this.total = 0;
    this.lockedUntil = 0;
    this.hard = false;
    this.alerted = false;
  }

  /** Clears the 100-failure hard stop and the per-IP delay. The window lockout stays. */
  clearHardStop(): void {
    this.hard = false;
    this.alerted = false;
    this.total = 0;
    this.perIp.clear();
  }

  private expireWindow(now: number): void {
    if (this.profile !== 'desktop') return;
    if (this.lockedUntil !== 0 && now >= this.lockedUntil) {
      this.lockedUntil = 0;
      this.recent = [];
    }
  }
}
