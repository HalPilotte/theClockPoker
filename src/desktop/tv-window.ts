import type { TvKeepAwake } from './keep-awake.js';
import type { WindowPlacement } from './layout.js';

export type TvWindow = {
  isDestroyed(): boolean;
  close(): void;
  on(event: 'closed', listener: () => void): void;
  setKiosk(kiosk: boolean): void;
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  isSimpleFullScreen(): boolean;
  setSimpleFullScreen(flag: boolean): void;
  isFullScreenable(): boolean;
  setFullScreenable(flag: boolean): void;
  isResizable(): boolean;
  setResizable(flag: boolean): void;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
};

export type FullscreenTogglePlan = {
  action: 'enter' | 'leave';
  /**
   * `simple` is macOS frameless only. `recreate-framed` leaves a borderless
   * fullscreen window by opening a framed one, because the frame cannot change
   * on an existing BrowserWindow.
   */
  mode: 'native' | 'simple' | 'recreate-framed';
};

/**
 * macOS reports fullscreen asynchronously, and a frameless window's
 * isFullScreen() stays false, so setFullScreen(!isFullScreen()) never leaves
 * it. Track the state we asked for, and use simple fullscreen for frameless
 * macOS windows.
 */
export function planTvFullscreenToggle(input: {
  presentedFullscreen: boolean;
  isFullScreen: boolean;
  isSimpleFullScreen: boolean;
  frame: boolean;
  platform: NodeJS.Platform;
}): FullscreenTogglePlan {
  const active = input.presentedFullscreen || input.isFullScreen || input.isSimpleFullScreen;
  if (!active) {
    return { action: 'enter', mode: input.platform === 'darwin' && !input.frame ? 'simple' : 'native' };
  }
  if (!input.frame) return { action: 'leave', mode: 'recreate-framed' };
  return { action: 'leave', mode: 'native' };
}

export function framedFrom(placement: WindowPlacement): WindowPlacement {
  const inset = Math.min(48, Math.floor(placement.width / 10), Math.floor(placement.height / 10));
  return {
    displayId: placement.displayId,
    x: placement.x + inset,
    y: placement.y + inset,
    width: Math.max(320, placement.width - inset * 2),
    height: Math.max(240, placement.height - inset * 2),
    fullscreen: false,
    frame: true,
    kiosk: false,
  };
}

export class TvPresenter<T extends TvWindow> {
  window: T | null = null;
  private frame = true;
  private awake = false;
  private presentedFullscreen = false;
  private last: WindowPlacement | null = null;
  private restore: WindowPlacement | null = null;

  constructor(
    private readonly keepAwake: TvKeepAwake,
    private readonly open: (placement: WindowPlacement) => T,
  ) {}

  get keepingAwake(): boolean {
    return this.awake;
  }

  present(placement: WindowPlacement): void {
    this.last = clonePlacement(placement);
    const current = this.window;
    if (current && !current.isDestroyed() && this.frame === placement.frame) {
      current.setKiosk(false);
      if (!placement.fullscreen) {
        if (!current.isFullScreenable()) current.setFullScreenable(true);
        if (!current.isResizable()) current.setResizable(true);
        current.setFullScreen(false);
        current.setBounds(placement);
        this.presentedFullscreen = false;
        return;
      }
      if (!current.isFullScreenable()) current.setFullScreenable(true);
      if (!current.isResizable()) current.setResizable(true);
      current.setBounds(placement);
      current.setFullScreen(true);
      this.presentedFullscreen = true;
      return;
    }
    const previous = current && !current.isDestroyed() ? current : null;
    this.frame = placement.frame;
    this.presentedFullscreen = placement.fullscreen;
    const opened = this.open(placement);
    this.window = opened;
    opened.on('closed', () => {
      if (this.window !== opened) return;
      this.window = null;
      if (!this.awake) return;
      this.keepAwake.onTvClosed();
      this.awake = false;
    });
    if (!this.awake) {
      this.keepAwake.onTvOpened();
      this.awake = true;
    }
    previous?.close();
  }

  toggleFullscreen(platform: NodeJS.Platform): void {
    const current = this.window;
    if (!current || current.isDestroyed() || !this.last) return;
    const plan = planTvFullscreenToggle({
      presentedFullscreen: this.presentedFullscreen,
      isFullScreen: current.isFullScreen(),
      isSimpleFullScreen: platform === 'darwin' ? current.isSimpleFullScreen() : false,
      frame: this.frame,
      platform,
    });
    if (plan.action === 'leave') {
      const restore = this.frame
        ? (this.restore ?? { ...this.last, fullscreen: false, frame: true, kiosk: false as const })
        : framedFrom(this.last);
      this.restore = null;
      this.present(restore);
      return;
    }
    this.restore = { ...this.last, fullscreen: false, frame: this.frame, kiosk: false };
    this.enter(current, plan, platform);
  }

  private enter(win: T, plan: FullscreenTogglePlan, platform: NodeJS.Platform): void {
    win.setKiosk(false);
    if (!win.isFullScreenable()) win.setFullScreenable(true);
    if (!win.isResizable()) win.setResizable(true);
    if (plan.mode === 'simple') {
      if (win.isFullScreen()) win.setFullScreen(false);
      win.setSimpleFullScreen(true);
    } else {
      if (platform === 'darwin' && win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
      win.setFullScreen(true);
    }
    this.presentedFullscreen = true;
  }
}

function clonePlacement(placement: WindowPlacement): WindowPlacement {
  return { ...placement };
}
