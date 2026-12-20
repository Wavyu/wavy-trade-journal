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
  manualDownloadUrl?: string;
}

export interface DesktopWindowMeta {
  isDevInstance: boolean;
  isPortable?: boolean;
  platform: string;
}

export interface PortableAutoBackupSummary {
  trades: number;
  uploadsCopied: number;
  uploadsTotal: number;
  snapshotFile: string | null;
  snapshotCount: number;
  durationMs: number;
}

export interface PortableBackupStatus {
  isPortable: boolean;
  mode: 'portable' | 'installed' | 'override';
  dataDir: string;
  portableRoot: string | null;
  autoBackup: {
    enabled: boolean;
    backupDir: string;
    defaultBackupDir: string;
    maxSnapshots: number;
    snapshotCount: number;
    lastBackupAt: string | null;
    lastBackupStatus: 'ok' | 'skipped' | 'error' | null;
    lastBackupMessage: string | null;
    lastBackupSummary: PortableAutoBackupSummary | null;
  };
}

export interface UsbExportResult {
  ok: boolean;
  targetRootDir: string;
  targetDataDir: string;
  vaultId: string;
  tradesCount: number;
  uploadsCount: number;
  migratedIbkr: boolean;
  hasAppFolder: boolean;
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
  getPortableStatus?: () => Promise<PortableBackupStatus>;
  updatePortableBackupConfig?: (updates: {
    enabled?: boolean;
    backupDir?: string;
    maxSnapshots?: number;
  }) => Promise<PortableBackupStatus>;
  chooseBackupFolder?: () => Promise<{ canceled: boolean; path: string | null }>;
  openBackupFolder?: () => Promise<{ ok: boolean; path: string; error: string | null }>;
  runPcBackupNow?: () => Promise<{
    result: { status: string; message?: string; error?: string; trades?: number; snapshotFile?: string | null };
    status: PortableBackupStatus;
  }>;
  chooseUsbExportFolder?: () => Promise<{
    canceled: boolean;
    path: string | null;
    hasAppFolder: boolean;
    hasExistingData: boolean;
  }>;
  exportToPortableUsb?: (payload: {
    targetDir: string;
    passphrase?: string;
  }) => Promise<UsbExportResult>;
}

declare global {
  interface Window {
    apexDesktop?: ApexDesktopBridge;
  }
}
