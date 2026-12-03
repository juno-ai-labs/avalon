import { z } from 'zod';

/**
 * Saving a site's file on iOS.
 *
 * WKWebView drops a response it cannot show unless the shell handles
 * `onFileDownload`, and native code cannot read the WebView's HttpOnly viewer
 * cookie to fetch the file itself. So the shell asks the page: the script
 * below keeps a copy of `fetch` before site code runs, fetches the file with
 * the page's own cookie, and posts its bytes back in base64 chunks. The shell
 * writes them to the cache and opens the share sheet. Android hands a download
 * to the system download manager with its cookies and needs none of this.
 *
 * Only a download the shell started is accepted, by an id the page never
 * chose, and only from the artifact's own origin. A site that swaps its own
 * `fetch` or posts its own chunks can only change what its own file looks like.
 */
export const ARTIFACT_DOWNLOAD_MESSAGE = 'rally:artifact-download ';
const DOWNLOAD_GLOBAL = '__rallyArtifactDownload';

/** Bytes per chunk, a multiple of 3 so each chunk is whole base64. */
const CHUNK_BYTES = 3 * 128 * 1024;

const DownloadMessageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('start'), id: z.string(), name: z.string(), type: z.string() }),
  z.object({ kind: z.literal('chunk'), id: z.string(), data: z.string() }),
  z.object({ kind: z.literal('end'), id: z.string() }),
  z.object({ kind: z.literal('error'), id: z.string(), status: z.number().int() }),
]);
export type ArtifactDownloadMessage = z.infer<typeof DownloadMessageSchema>;

/** A download message from the page, or null for any other message. */
export function parseArtifactDownloadMessage(data: string): ArtifactDownloadMessage | null {
  if (!data.startsWith(ARTIFACT_DOWNLOAD_MESSAGE)) return null;
  try {
    const parsed = DownloadMessageSchema.safeParse(JSON.parse(data.slice(ARTIFACT_DOWNLOAD_MESSAGE.length)));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

/** The download URL, when it is on the artifact's own origin; null otherwise. */
export function artifactDownloadUrl(downloadUrl: string, canonicalUrl: string): string | null {
  try {
    const url = new URL(downloadUrl);
    return url.origin === new URL(canonicalUrl).origin ? url.href : null;
  } catch { return null; }
}

/** A name the cache can hold: no path separators or control characters. */
export function downloadFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[/\\\u0000-\u001f\u007f]/gu, '_').replace(/^\.+/u, '').trim();
  return safe || 'download';
}

/** The call the shell injects to start the download it was handed. */
export function startArtifactDownloadScript(url: string, id: string): string {
  return `window.${DOWNLOAD_GLOBAL}?.(${JSON.stringify(url)}, ${JSON.stringify(id)}); true;`;
}

/**
 * Runs before site code: keeps `fetch` and defines the one function the shell
 * calls. Neither can be replaced by the site afterwards.
 */
export function artifactDownloadScript(): string {
  return `(() => {
    const fetchCopy = window.fetch.bind(window);
    const post = (message) => window.ReactNativeWebView?.postMessage(${JSON.stringify(ARTIFACT_DOWNLOAD_MESSAGE)} + JSON.stringify(message));
    const nameOf = (response, url) => {
      const header = response.headers.get('content-disposition') || '';
      const encoded = /filename\\*=UTF-8''([^;]+)/iu.exec(header);
      if (encoded) { try { return decodeURIComponent(encoded[1]); } catch {} }
      const plain = /filename="([^"]*)"/iu.exec(header);
      if (plain) return plain[1];
      try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { return ''; }
    };
    const base64 = (bytes) => {
      let text = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
      return btoa(text);
    };
    Object.defineProperty(window, ${JSON.stringify(DOWNLOAD_GLOBAL)}, { configurable: false, writable: false, value: (url, id) => {
      if (new URL(url, location.href).origin !== location.origin) return;
      fetchCopy(url, { credentials: 'same-origin' }).then(async (response) => {
        if (!response.ok) { post({ kind: 'error', id, status: response.status }); return; }
        post({ kind: 'start', id, name: nameOf(response, url), type: response.headers.get('content-type') || '' });
        const bytes = new Uint8Array(await response.arrayBuffer());
        for (let offset = 0; offset < bytes.length; offset += ${CHUNK_BYTES}) post({ kind: 'chunk', id, data: base64(bytes.subarray(offset, offset + ${CHUNK_BYTES})) });
        post({ kind: 'end', id });
      }).catch(() => post({ kind: 'error', id, status: 0 }));
    } });
  })(); true;`;
}
