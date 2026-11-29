export type DisplayState = {
  mode?: string;
  sessionName?: string | null;
  serverNow?: string | null;
  periodEnd?: string | null;
  countdown?: string | null;
  branding?: { 'top-left'?: string | null; 'top-right'?: string | null };
};

export type LogoImage = {
  alt: string;
  src: string;
  getAttribute(name: 'src'): string | null;
};

export type LogoHost = {
  ownerDocument: { createElement(tag: 'img'): LogoImage };
  replaceChildren(): void;
  append(node: LogoImage): void;
  querySelector(selector: 'img'): LogoImage | null;
};

export type DisplayFrame = {
  sessionName: { textContent: string };
  countdown: { textContent: string };
  logos: { 'top-left': LogoHost; 'top-right': LogoHost };
};

export function headerName(state: DisplayState | null | undefined): string;
export function countdownText(state: DisplayState | null | undefined): string;
export function logoSrc(slot: string, hash: unknown): string | null;
export function applyDisplayFrame(frame: DisplayFrame, state: DisplayState | null | undefined): void;
