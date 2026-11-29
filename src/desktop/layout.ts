export type Bounds = { x: number; y: number; width: number; height: number };

export type DisplayInfo = {
  id: number;
  internal: boolean;
  bounds: Bounds;
};

export type WindowPlacement = {
  displayId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fullscreen: boolean;
  frame: boolean;
  kiosk: false;
};

export type MenuAction = 'move-tv' | 'toggle-tv-fullscreen';

export type SecurityAction = 'pin-set' | 'pin-reset' | 'tunnel-setup';

export type MenuEntry = {
  label: string;
  enabled: boolean;
  action: MenuAction;
};

const GAP = 16;

export function pickHdmiDisplay(displays: readonly DisplayInfo[], primaryId: number): DisplayInfo | null {
  const others = displays.filter((display) => display.id !== primaryId);
  if (others.length === 0) return null;
  const external = others.filter((display) => display.internal === false);
  return external[0] ?? others[0] ?? null;
}

export function layoutWindows(displays: readonly DisplayInfo[], primaryId: number): {
  controller: WindowPlacement;
  tv: WindowPlacement;
  moveToHdmi: boolean;
} {
  const primary = displays.find((display) => display.id === primaryId) ?? displays[0];
  if (!primary) throw new Error('No display');
  const hdmi = pickHdmiDisplay(displays, primary.id);
  if (hdmi) {
    return {
      controller: placeController(primary),
      tv: hdmiPlacement(hdmi),
      moveToHdmi: true,
    };
  }
  return { ...placePair(primary), moveToHdmi: false };
}

export function hdmiPlacement(display: DisplayInfo): WindowPlacement {
  return {
    displayId: display.id,
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    fullscreen: true,
    frame: false,
    kiosk: false,
  };
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export class ShellModel {
  private displays: DisplayInfo[];
  private primaryId: number;

  constructor(displays: readonly DisplayInfo[], primaryId: number) {
    this.displays = displays.map(cloneDisplay);
    this.primaryId = primaryId;
  }

  canMoveToHdmi(): boolean {
    return pickHdmiDisplay(this.displays, this.primaryId) !== null;
  }

  menu(): MenuEntry[] {
    return [
      { label: 'Open/Move TV Display', enabled: this.canMoveToHdmi(), action: 'move-tv' },
      { label: 'Toggle TV Fullscreen', enabled: true, action: 'toggle-tv-fullscreen' },
    ];
  }

  layout() {
    return layoutWindows(this.displays, this.primaryId);
  }

  onDisplayAdded(display: DisplayInfo): void {
    this.displays = this.displays.filter((item) => item.id !== display.id);
    this.displays.push(cloneDisplay(display));
  }

  onDisplayRemoved(id: number): void {
    this.displays = this.displays.filter((item) => item.id !== id);
  }

  moveToHdmi(): WindowPlacement | null {
    const hdmi = pickHdmiDisplay(this.displays, this.primaryId);
    return hdmi ? hdmiPlacement(hdmi) : null;
  }
}

export function securityMenu(): Array<{ label: string; enabled: boolean; action: SecurityAction }> {
  return [
    { label: 'Set / Change Staff PIN', enabled: true, action: 'pin-set' },
    { label: 'Reset Write Lock', enabled: true, action: 'pin-reset' },
    { label: 'Tunnel Setup', enabled: true, action: 'tunnel-setup' },
  ];
}

export function toggleFullscreen(current: boolean): boolean {
  return !current;
}

function placeController(primary: DisplayInfo): WindowPlacement {
  const bounds = primary.bounds;
  const width = Math.min(1100, Math.max(640, bounds.width - GAP * 2));
  const height = Math.min(800, Math.max(480, bounds.height - GAP * 2));
  return {
    displayId: primary.id,
    x: bounds.x + GAP,
    y: bounds.y + GAP,
    width: Math.min(width, bounds.width - GAP * 2),
    height: Math.min(height, bounds.height - GAP * 2),
    fullscreen: false,
    frame: true,
    kiosk: false,
  };
}

function placePair(primary: DisplayInfo): { controller: WindowPlacement; tv: WindowPlacement } {
  const bounds = primary.bounds;
  const innerWidth = Math.max(2, bounds.width - GAP * 3);
  const left = Math.max(1, Math.floor(innerWidth * 0.56));
  const right = Math.max(1, innerWidth - left);
  const height = Math.max(1, bounds.height - GAP * 2);
  const controller: WindowPlacement = {
    displayId: primary.id,
    x: bounds.x + GAP,
    y: bounds.y + GAP,
    width: left,
    height,
    fullscreen: false,
    frame: true,
    kiosk: false,
  };
  const tv: WindowPlacement = {
    displayId: primary.id,
    x: controller.x + left + GAP,
    y: bounds.y + GAP,
    width: right,
    height,
    fullscreen: false,
    frame: true,
    kiosk: false,
  };
  return { controller, tv };
}

function cloneDisplay(display: DisplayInfo): DisplayInfo {
  return { id: display.id, internal: display.internal, bounds: { ...display.bounds } };
}
