import assert from 'node:assert/strict';
import test from 'node:test';
import { TvKeepAwake, type PowerBlocker } from '../src/desktop/keep-awake.js';
import type { WindowPlacement } from '../src/desktop/layout.js';
import { TvPresenter, type TvWindow } from '../src/desktop/tv-window.js';

test('a late closed event from the replaced TV window does not drop keep-awake', async () => {
  const calls: string[] = [];
  let started = false;
  const blocker: PowerBlocker = {
    start(type) {
      calls.push(`start:${type}`);
      started = true;
      return 7;
    },
    stop(id) {
      calls.push(`stop:${id}`);
      started = false;
    },
    isStarted() {
      return started;
    },
  };
  const keep = new TvKeepAwake(blocker, () => {});
  const windows: FakeWindow[] = [];
  const presenter = new TvPresenter(keep, () => {
    const win = new FakeWindow();
    windows.push(win);
    return win;
  });
  presenter.present(windowed);
  assert.equal(presenter.window, windows[0]);
  assert.equal(presenter.keepingAwake, true);
  presenter.present(hdmi);
  assert.equal(presenter.window, windows[1]);
  await windows[0]!.settled;
  assert.equal(presenter.window, windows[1]);
  assert.equal(presenter.keepingAwake, true);
  assert.equal(blocker.isStarted(7), true);
  assert.deepEqual(calls, ['start:prevent-display-sleep']);
  const current = presenter.window;
  assert.equal(current?.isDestroyed(), false);
  current?.setFullScreen(!current.isFullScreen());
  assert.equal(current?.isFullScreen(), true);
});

const windowed: WindowPlacement = {
  displayId: 1,
  x: 16,
  y: 16,
  width: 800,
  height: 600,
  fullscreen: false,
  frame: true,
  kiosk: false,
};

const hdmi: WindowPlacement = {
  displayId: 2,
  x: 1920,
  y: 0,
  width: 1920,
  height: 1080,
  fullscreen: true,
  frame: false,
  kiosk: false,
};

class FakeWindow implements TvWindow {
  private handlers: Array<() => void> = [];
  private fullscreen = false;
  readonly settled: Promise<void>;
  private finish!: () => void;

  constructor() {
    this.settled = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  isDestroyed(): boolean {
    return false;
  }

  close(): void {
    setTimeout(() => {
      for (const handler of this.handlers) handler();
      this.finish();
    }, 15);
  }

  on(event: 'closed', listener: () => void): void {
    if (event === 'closed') this.handlers.push(listener);
  }

  setKiosk(): void {}

  isFullScreen(): boolean {
    return this.fullscreen;
  }

  setFullScreen(flag: boolean): void {
    this.fullscreen = flag;
  }

  isSimpleFullScreen(): boolean {
    return false;
  }

  setSimpleFullScreen(): void {}

  isFullScreenable(): boolean {
    return true;
  }

  setFullScreenable(): void {}

  isResizable(): boolean {
    return true;
  }

  setResizable(): void {}

  setBounds(): void {}
}
