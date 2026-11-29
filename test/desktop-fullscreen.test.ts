import assert from 'node:assert/strict';
import test from 'node:test';
import { TvKeepAwake, type PowerBlocker } from '../src/desktop/keep-awake.js';
import type { WindowPlacement } from '../src/desktop/layout.js';
import { framedFrom, planTvFullscreenToggle, TvPresenter, type TvWindow } from '../src/desktop/tv-window.js';

test('fullscreen planning does not use the inverted isFullScreen flag', () => {
  assert.deepEqual(
    planTvFullscreenToggle({
      presentedFullscreen: true,
      isFullScreen: false,
      isSimpleFullScreen: false,
      frame: false,
      platform: 'darwin',
    }),
    { action: 'leave', mode: 'recreate-framed' },
  );
  assert.deepEqual(
    planTvFullscreenToggle({
      presentedFullscreen: false,
      isFullScreen: false,
      isSimpleFullScreen: false,
      frame: false,
      platform: 'darwin',
    }),
    { action: 'enter', mode: 'simple' },
  );
  assert.deepEqual(
    planTvFullscreenToggle({
      presentedFullscreen: true,
      isFullScreen: false,
      isSimpleFullScreen: false,
      frame: true,
      platform: 'darwin',
    }),
    { action: 'leave', mode: 'native' },
  );
  assert.deepEqual(
    planTvFullscreenToggle({
      presentedFullscreen: false,
      isFullScreen: false,
      isSimpleFullScreen: false,
      frame: true,
      platform: 'win32',
    }),
    { action: 'enter', mode: 'native' },
  );
});

test('a frameless macOS TV window leaves fullscreen when isFullScreen() is still false', () => {
  const opened: Array<{ win: FakeWindow; placement: WindowPlacement }> = [];
  const presenter = presenterFor(opened);
  presenter.present(hdmi);
  assert.equal(opened[0]?.win.isFullScreen(), false);
  assert.equal(presenter.keepingAwake, true);
  presenter.toggleFullscreen('darwin');
  assert.equal(opened[0]?.win.calls.includes('setFullScreen:true'), false);
  assert.equal(opened[1]?.placement.frame, true);
  assert.equal(opened[1]?.placement.fullscreen, false);
  assert.equal(opened[1]?.placement.kiosk, false);
  assert.equal(opened[1]?.placement.displayId, hdmi.displayId);
  assert.ok((opened[1]?.placement.width ?? 0) < hdmi.width);
  assert.equal(opened[1]?.placement.x, framedFrom(hdmi).x);
  assert.equal(presenter.keepingAwake, true);
  assert.equal(presenter.window, opened[1]?.win);
});

test('a framed window toggles native fullscreen and restores its bounds when isFullScreen lags', () => {
  const opened: Array<{ win: FakeWindow; placement: WindowPlacement }> = [];
  const presenter = presenterFor(opened);
  presenter.present(windowed);
  const win = opened[0]?.win;
  assert.ok(win);
  win.fullscreenable = false;
  win.resizable = false;
  presenter.toggleFullscreen('win32');
  assert.equal(presenter.window, win);
  const entered = win.calls.indexOf('setFullScreen:true');
  assert.ok(entered > win.calls.indexOf('setFullScreenable:true'));
  assert.ok(entered > win.calls.indexOf('setResizable:true'));
  assert.equal(win.calls.filter((call) => call === 'setFullScreen:true').length, 1);
  win.lie = true;
  assert.equal(win.isFullScreen(), false);
  presenter.toggleFullscreen('win32');
  assert.equal(win.calls.filter((call) => call === 'setFullScreen:true').length, 1);
  assert.equal(win.isFullScreen(), false);
  assert.equal(win.bounds?.x, windowed.x);
  assert.equal(win.bounds?.y, windowed.y);
  assert.equal(win.bounds?.width, windowed.width);
  assert.equal(win.bounds?.height, windowed.height);
});

test('a frameless macOS window enters simple fullscreen instead of native fullscreen', () => {
  const opened: Array<{ win: FakeWindow; placement: WindowPlacement }> = [];
  const presenter = presenterFor(opened);
  presenter.present({ ...windowed, frame: false, fullscreen: false });
  const win = opened.at(-1)?.win;
  assert.ok(win);
  presenter.toggleFullscreen('darwin');
  assert.equal(win.calls.includes('setSimpleFullScreen:true'), true);
  assert.equal(win.calls.includes('setFullScreen:true'), false);
  assert.equal(presenter.window, win);
});

test('a framed macOS window uses native fullscreen', () => {
  const opened: Array<{ win: FakeWindow; placement: WindowPlacement }> = [];
  const presenter = presenterFor(opened);
  presenter.present(windowed);
  const win = opened[0]?.win;
  assert.ok(win);
  presenter.toggleFullscreen('darwin');
  assert.equal(win.calls.includes('setFullScreen:true'), true);
  assert.equal(win.calls.includes('setSimpleFullScreen:true'), false);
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

function presenterFor(opened: Array<{ win: FakeWindow; placement: WindowPlacement }>): TvPresenter<FakeWindow> {
  const blocker: PowerBlocker = {
    start() {
      return 1;
    },
    stop() {},
    isStarted() {
      return true;
    },
  };
  return new TvPresenter(new TvKeepAwake(blocker, () => {}), (placement) => {
    const win = new FakeWindow();
    opened.push({ win, placement });
    return win;
  });
}

class FakeWindow implements TvWindow {
  fullscreen = false;
  lie = false;
  simple = false;
  fullscreenable = true;
  resizable = true;
  calls: string[] = [];
  bounds: { x: number; y: number; width: number; height: number } | null = null;
  private handlers: Array<() => void> = [];

  isDestroyed(): boolean {
    return false;
  }

  close(): void {
    for (const handler of this.handlers) handler();
  }

  on(event: 'closed', listener: () => void): void {
    if (event === 'closed') this.handlers.push(listener);
  }

  setKiosk(): void {
    this.calls.push('setKiosk:false');
  }

  isFullScreen(): boolean {
    return this.lie ? false : this.fullscreen;
  }

  setFullScreen(flag: boolean): void {
    this.calls.push(`setFullScreen:${flag}`);
    this.fullscreen = flag;
    this.lie = false;
  }

  isSimpleFullScreen(): boolean {
    return this.simple;
  }

  setSimpleFullScreen(flag: boolean): void {
    this.calls.push(`setSimpleFullScreen:${flag}`);
    this.simple = flag;
  }

  isFullScreenable(): boolean {
    return this.fullscreenable;
  }

  setFullScreenable(flag: boolean): void {
    this.calls.push(`setFullScreenable:${flag}`);
    this.fullscreenable = flag;
  }

  isResizable(): boolean {
    return this.resizable;
  }

  setResizable(flag: boolean): void {
    this.calls.push(`setResizable:${flag}`);
    this.resizable = flag;
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
  }
}
