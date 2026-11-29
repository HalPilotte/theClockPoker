export const KEEP_AWAKE_WARNING =
  'The TV window is open, but the display may still sleep. Keep-awake could not start.';

export type PowerBlocker = {
  start(type: 'prevent-display-sleep'): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
};

export class TvKeepAwake {
  private id: number | null = null;

  constructor(
    private readonly blocker: PowerBlocker,
    private readonly warn: (message: string) => void,
  ) {}

  onTvOpened(): void {
    try {
      this.id = this.blocker.start('prevent-display-sleep');
    } catch {
      this.id = null;
      this.warn(KEEP_AWAKE_WARNING);
    }
  }

  onTvClosed(): void {
    this.stopIfStarted();
  }

  onBeforeQuit(): void {
    this.stopIfStarted();
  }

  private stopIfStarted(): void {
    if (this.id === null) return;
    const id = this.id;
    this.id = null;
    if (this.blocker.isStarted(id)) this.blocker.stop(id);
  }
}

export function openTvWithKeepAwake(openWindow: () => void, keepAwake: TvKeepAwake): void {
  openWindow();
  keepAwake.onTvOpened();
}
