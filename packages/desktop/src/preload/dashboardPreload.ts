import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type DesktopActionResult,
  type DesktopDialogResult,
  type DesktopImportDialogResult,
  type DesktopRendererAction,
  type DesktopStateSnapshot,
  type KickDesktopApi,
} from '../shared/ipc.js';

const kickDesktopApi: KickDesktopApi = {
  getSnapshot(): Promise<DesktopStateSnapshot> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_SNAPSHOT) as Promise<DesktopStateSnapshot>;
  },

  subscribeSnapshot(listener: (snapshot: DesktopStateSnapshot) => void): () => void {
    const handler = (_event: IpcRendererEvent, snapshot: DesktopStateSnapshot): void => {
      listener(snapshot);
    };
    ipcRenderer.on(IPC_CHANNELS.SNAPSHOT_UPDATED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.SNAPSHOT_UPDATED, handler);
    };
  },

  dispatchAction(action: DesktopRendererAction): Promise<DesktopActionResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.DISPATCH_ACTION,
      action,
    ) as Promise<DesktopActionResult>;
  },

  exportJsonDialog(): Promise<DesktopDialogResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.EXPORT_JSON_DIALOG,
    ) as Promise<DesktopDialogResult>;
  },

  importJsonDialog(mode: 'replace' | 'merge'): Promise<DesktopImportDialogResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.IMPORT_JSON_DIALOG,
      mode,
    ) as Promise<DesktopImportDialogResult>;
  },

  exportCsvDialog(kind: 'rewards' | 'channels'): Promise<DesktopDialogResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.EXPORT_CSV_DIALOG,
      kind,
    ) as Promise<DesktopDialogResult>;
  },
};

contextBridge.exposeInMainWorld('kickDesktop', kickDesktopApi);
