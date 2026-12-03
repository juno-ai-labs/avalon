import { Directory, File, Paths } from 'expo-file-system';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Alert, Share } from 'react-native';
import type { WebView } from 'react-native-webview';
import { recordFailure } from './diagnostics';
import { artifactDownloadUrl, downloadFileName, startArtifactDownloadScript, type ArtifactDownloadMessage } from './artifact-download';

type Pending = { file: File | null; written: Promise<void> };


/**
 * The shell's half of saving a site's file on iOS (see `artifact-download.ts`):
 * start a page fetch for each download the WebView hands over, write the
 * chunks to the cache, and open the share sheet. Each view writes to its own
 * cache folder and removes only that one when it goes, so a saved file lives
 * only as long as the share sheet needs it and closing one view never takes a
 * file another view is still sharing.
 */
export function useArtifactDownloads(web: RefObject<WebView<unknown> | null>, canonicalUrl: string, shown: RefObject<boolean>) {
  const pending = useRef(new Map<string, Pending>());
  const [folderName] = useState(randomUUID);
  const downloads = useCallback(() => new Directory(Paths.cache, 'rally-downloads', folderName), [folderName]);
  useEffect(() => () => { try { if (downloads().exists) downloads().delete(); } catch { /* Best effort. */ } }, [downloads]);

  const onFileDownload = useCallback((downloadUrl: string) => {
    // A hidden view (a pin behind another tab) never opens a share sheet over
    // what the person is looking at: only a download they could have asked for.
    if (!shown.current) return;
    const url = artifactDownloadUrl(downloadUrl, canonicalUrl);
    if (!url) return;
    const id = randomUUID();
    pending.current.set(id, { file: null, written: Promise.resolve() });
    web.current?.injectJavaScript(startArtifactDownloadScript(url, id));
  }, [web, canonicalUrl, shown]);

  const onDownloadMessage = useCallback((message: ArtifactDownloadMessage) => {
    const entry = pending.current.get(message.id);
    if (!entry) return;
    const fail = (reason: string) => {
      pending.current.delete(message.id);
      recordFailure('artifact_download_failed', reason);
      Alert.alert('This file couldn’t download', 'Check your connection and try again.');
    };
    if (message.kind === 'error') { fail(`status_${message.status}`); return; }
    entry.written = entry.written.then(async () => {
      if (!pending.current.has(message.id)) return;
      if (message.kind === 'start') {
        const folder = new Directory(downloads(), message.id);
        folder.create({ intermediates: true, idempotent: true });
        entry.file = new File(folder, downloadFileName(message.name));
        entry.file.create({ overwrite: true });
      } else if (message.kind === 'chunk') {
        await entry.file?.write(message.data, { encoding: 'base64', append: true });
      } else {
        pending.current.delete(message.id);
        if (entry.file) await Share.share({ url: entry.file.uri });
      }
    }).catch((error: unknown) => fail(error instanceof Error ? error.name : 'write_failed'));
  }, [downloads]);

  return { onFileDownload, onDownloadMessage };
}
