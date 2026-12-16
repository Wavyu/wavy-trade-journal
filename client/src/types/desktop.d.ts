export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'
  | 'disabled';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  version?: string;
  percent?: number;
  message?: string;
}

export interface DesktopWindowMeta {
  isDevInstance: boolean;
  platform: string;
}

export interface ApexDesktopBridge {
  isDesktop: boolean;
  platform?: string;
  getVersion: () => Promise<string>;
  getWindowMeta?: () => Promise<DesktopWindowMeta>;
  setTitleBarTheme?: (theme: 'dark' | 'light') => void;
  getUpdateState: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  installUpdate: () => Promise<void>;
  onUpdateState: (callback: (state: DesktopUpdateState) => void) => () => void;
}

declare global {
  interface Window {
    apexDesktop?: ApexDesktopBridge;
  }
}
