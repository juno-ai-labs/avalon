/**
 * The descriptor a conversation freezes when it links a resource
 * (`workstream_resource_links.resource_json`), built from a WorkspaceDO
 * resource row as `resourceDescriptors` returns it. Every path that links a
 * resource to a conversation builds it here, so a message attachment, a
 * shared resource and a run's opening files read back the same way.
 */
export interface ResourceLinkSource {
  id?: unknown; connection_id?: unknown; resource_type?: unknown; provider?: unknown; provider_resource_id?: unknown;
  title?: unknown; mime_type?: unknown; content_ref?: unknown; canonical_url?: unknown; metadata_json?: unknown;
}

export function resourceLinkDescriptor(row: ResourceLinkSource) {
  const text = (value: unknown) => value == null ? null : String(value);
  let metadata: unknown = {};
  try {
    metadata = JSON.parse(String(row.metadata_json ?? "{}"));
  } catch {
    metadata = {};
  }
  return {
    id: String(row.id),
    connectionId: text(row.connection_id),
    type: String(row.resource_type),
    provider: String(row.provider),
    providerResourceId: text(row.provider_resource_id),
    title: String(row.title),
    mimeType: text(row.mime_type),
    contentRef: text(row.content_ref),
    canonicalUrl: text(row.canonical_url),
    metadata,
  };
}
