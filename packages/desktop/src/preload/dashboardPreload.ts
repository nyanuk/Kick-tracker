import type { ChannelInfo } from '../shared/channelInfo.js';
import type { ChannelPicture } from '../shared/channelPictures.js';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type DesktopActionResult,
  type DesktopDialogResult,
  type DesktopImportDialogResult,
  type DesktopRendererAction,
  type DesktopStateSnapshot,
  type DesktopUpdateCheckResult,
  type KickDesktopApi,
} from '../shared/ipc.js';
import type { ChatUpdate } from '../shared/chat.js';
import type { ChatModRequest, ChatModResult } from '../shared/chatMod.js';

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

  checkForUpdates(): Promise<DesktopUpdateCheckResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.CHECK_FOR_UPDATES,
    ) as Promise<DesktopUpdateCheckResult>;
  },

  installUpdate(downloadUrl: string): Promise<DesktopDialogResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.INSTALL_UPDATE,
      downloadUrl,
    ) as Promise<DesktopDialogResult>;
  },

  openReleasesPage(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_RELEASES_PAGE) as Promise<void>;
  },

  openChat(slug: string | null): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_CHAT, slug) as Promise<void>;
  },

  moderateChat(slug: string, request: ChatModRequest): Promise<ChatModResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.MODERATE_CHAT,
      slug,
      request,
    ) as Promise<ChatModResult>;
  },

  channelPictures(slugs: readonly string[]): Promise<Record<string, ChannelPicture>> {
    return ipcRenderer.invoke(IPC_CHANNELS.CHANNEL_PICTURES, slugs) as Promise<
      Record<string, ChannelPicture>
    >;
  },

  channelInfo(slug: string): Promise<ChannelInfo | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.CHANNEL_INFO, slug) as Promise<ChannelInfo | null>;
  },

  subscribeChat(listener: (update: ChatUpdate) => void): () => void {
    const handler = (_event: IpcRendererEvent, update: ChatUpdate): void => {
      listener(update);
    };
    ipcRenderer.on(IPC_CHANNELS.CHAT_UPDATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.CHAT_UPDATE, handler);
    };
  },
};

contextBridge.exposeInMainWorld('kickDesktop', kickDesktopApi);
