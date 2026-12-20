const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('apexDesktop', {
  isDesktop: true,
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  getWindowMeta: () => ipcRenderer.invoke('app:get-window-meta'),
  setTitleBarTheme: (theme) => ipcRenderer.send('window:set-titlebar-theme', theme),
  getUpdateState: () => ipcRenderer.invoke('updater:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('updater:state', listener);
    return () => ipcRenderer.removeListener('updater:state', listener);
  },
  getPortableStatus: () => ipcRenderer.invoke('portable:get-status'),
  updatePortableBackupConfig: (updates) =>
    ipcRenderer.invoke('portable:update-backup-config', updates),
  chooseBackupFolder: () => ipcRenderer.invoke('portable:choose-backup-folder'),
  openBackupFolder: () => ipcRenderer.invoke('portable:open-backup-folder'),
  runPcBackupNow: () => ipcRenderer.invoke('portable:run-backup-now'),
  chooseUsbExportFolder: () => ipcRenderer.invoke('portable:choose-usb-folder'),
  exportToPortableUsb: (payload) => ipcRenderer.invoke('portable:export-to-usb', payload),
});
