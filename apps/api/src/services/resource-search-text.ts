import { z } from 'zod';
import { classifyAttachmentKind } from '@rally/contracts';
import type { SearchDocument, SearchDocumentBatch } from './search-document';

function isSearchableText(fileName: unknown, mimeType: unknown): boolean {
  const kind = classifyAttachmentKind({
    fileName: typeof fileName === 'string' ? fileName : '',
    mimeType: typeof mimeType === 'string' ? mimeType : null,
  });
  return kind === 'text' || kind === 'markdown';
}

export function resourceSearchCategory(provider: unknown, canonicalUrl: unknown): 'files' | 'artifacts' | 'links' | null {
  if (provider === 'avalon_upload') return 'files';
  if (provider === 'avalon_generated') return 'artifacts';
  return typeof canonicalUrl === 'string' && /^https?:\/\//iu.test(canonicalUrl) ? 'links' : null;
}

/**
 * A resource's search text before its body is read: the row's own fields, in
 * order, and the R2 key of the body that follows them. The WorkspaceDO returns
 * this rather than the text, and the Queue Worker reads the body
 * (`resolveResourceSearchBodies`). Reading it inside the object put every
 * file's whole body in the one isolate the workspace has: a large file's
 * embedding batches each reload their source, and on 2026-12-03 about 150 such
 * reloads in flight at once took a WorkspaceDO past its memory limit, failing
 * 93 unrelated RPCs with it (docs/text-search.md).
 */
export interface ResourceSearchTextSource { fields: string[]; bodyRef: string | null }

export function resourceSearchTextSource(row: Record<string, unknown>): ResourceSearchTextSource {
  let description = '';
  if (typeof row.metadata_json === 'string') {
    try {
      const metadata = z.object({ description: z.string().optional() }).safeParse(JSON.parse(row.metadata_json));
      if (metadata.success) description = metadata.data.description ?? '';
    } catch { /* Legacy malformed metadata does not hide the canonical file text. */ }
  }
  const derivative = isSearchableText('', row.model_mime_type) && typeof row.model_content_ref === 'string';
  const original = isSearchableText(row.title, row.mime_type);
  const ref = derivative ? row.model_content_ref : original ? row.content_ref : null;
  return {
    fields: [row.title, description, row.canonical_url]
      .filter((part): part is string => typeof part === 'string' && part.length > 0),
    bodyRef: typeof ref === 'string' ? ref : null,
  };
}

/** The same canonical text and field order are used for indexing and match offsets. */
export async function resourceSearchText(payloads: Pick<R2Bucket, 'get'>, source: ResourceSearchTextSource): Promise<string> {
  const body = source.bodyRef === null ? null : await payloads.get(source.bodyRef);
  const text = body ? await body.text() : '';
  return (text ? [...source.fields, text] : source.fields).join('\n');
}

/** A resource document whose live text still lacks the body named by `textBodyRef`. */
export type DeferredResourceSearchDocument = SearchDocument & { textBodyRef?: string };
export interface DeferredResourceSearchBatch { documents: DeferredResourceSearchDocument[]; retry: boolean }

/**
 * Completes each live document's text from its body, where the caller runs:
 * the Queue Worker for current consumers. A document without a body ref is
 * already complete. `textBodyRef` never leaves this function, so it can never
 * reach an index row.
 */
export async function resolveResourceSearchBodies(payloads: Pick<R2Bucket, 'get'>,
  batch: DeferredResourceSearchBatch): Promise<SearchDocumentBatch> {
  return {
    retry: batch.retry,
    documents: await Promise.all(batch.documents.map(async ({ textBodyRef, ...document }) =>
      textBodyRef === undefined || document.text === null ? document : {
        ...document,
        text: await resourceSearchText(payloads, { fields: document.text ? [document.text] : [], bodyRef: textBodyRef }),
      })),
  };
}
