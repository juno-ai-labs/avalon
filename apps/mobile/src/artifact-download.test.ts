import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  artifactDownloadScript, artifactDownloadUrl, downloadFileName, parseArtifactDownloadMessage,
  startArtifactDownloadScript, type ArtifactDownloadMessage,
} from './artifact-download';

const SITE = 'https://abc-g.rallyusercontent.test';

/** A page with the script installed before site code, and the fetches it made. */
function page(respond: (url: string, init: RequestInit | undefined) => Response) {
  const posted: string[] = [];
  const requests: { url: string; credentials: RequestCredentials | undefined }[] = [];
  const context = createContext({
    location: { href: `${SITE}/`, origin: SITE },
    URL, btoa, Uint8Array, String, JSON, Object, decodeURIComponent,
    fetch: (url: string, init?: RequestInit) => { requests.push({ url, credentials: init?.credentials }); return Promise.resolve(respond(url, init)); },
    ReactNativeWebView: { postMessage: (message: string) => posted.push(message) },
  });
  runInContext('var window = this;', context);
  runInContext(artifactDownloadScript(), context);
  const messages = () => posted.map((message) => parseArtifactDownloadMessage(message)).filter((message): message is ArtifactDownloadMessage => message !== null);
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
  return { context, requests, messages, settle, run: (code: string) => runInContext(code, context) as unknown };
}

describe('the iOS download bridge', () => {
  it('fetches with the page cookie and posts the whole file back in order', async () => {
    const bytes = new Uint8Array(1_000_003).map((_, index) => (index * 7) % 256);
    const view = page(() => new Response(bytes, { headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="r_sum_.zip"; filename*=UTF-8''r%C3%A9sum%C3%A9.zip`,
    } }));
    // Site code that swaps fetch after the shell's script ran changes nothing.
    view.run('window.fetch = () => Promise.reject(new Error("site"));');

    view.run(startArtifactDownloadScript(`${SITE}/__rally/files/f1/x.zip`, 'shell-id'));
    await view.settle();

    expect(view.requests).toEqual([{ url: `${SITE}/__rally/files/f1/x.zip`, credentials: 'same-origin' }]);
    const messages = view.messages();
    expect(messages[0]).toEqual({ kind: 'start', id: 'shell-id', name: 'résumé.zip', type: 'application/zip' });
    expect(messages.at(-1)).toEqual({ kind: 'end', id: 'shell-id' });
    const chunks = messages.filter((message) => message.kind === 'chunk');
    expect(chunks.length).toBe(3);
    const joined = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, 'base64')));
    expect(joined.equals(Buffer.from(bytes))).toBe(true);
  });

  it('reports a refused fetch and ignores another origin', async () => {
    const view = page(() => new Response(null, { status: 401 }));
    view.run(startArtifactDownloadScript('https://other-g.rallyusercontent.test/a.zip', 'a'));
    view.run(startArtifactDownloadScript(`${SITE}/a.zip`, 'b'));
    await view.settle();

    expect(view.requests.map((request) => request.url)).toEqual([`${SITE}/a.zip`]);
    expect(view.messages()).toEqual([{ kind: 'error', id: 'b', status: 401 }]);
  });

  it('keeps the function the shell calls out of the site’s reach', () => {
    const view = page(() => new Response(''));
    expect(() => view.run('"use strict"; window.__rallyArtifactDownload = () => {};')).toThrow(/read only property '__rallyArtifactDownload'/u);
  });

  it('accepts only same-origin downloads and safe names', () => {
    expect(artifactDownloadUrl(`${SITE}/__rally/files/f/a.zip`, `${SITE}/`)).toBe(`${SITE}/__rally/files/f/a.zip`);
    expect(artifactDownloadUrl('https://evil.test/a.zip', `${SITE}/`)).toBeNull();
    expect(artifactDownloadUrl('blob:whatever', `${SITE}/`)).toBeNull();
    expect(downloadFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(downloadFileName('a\u0000b.txt')).toBe('a_b.txt');
    expect(downloadFileName('')).toBe('download');
    expect(parseArtifactDownloadMessage('rally:artifact-presented')).toBeNull();
    expect(parseArtifactDownloadMessage('rally:artifact-download {"kind":"chunk","id":1}')).toBeNull();
  });
});
