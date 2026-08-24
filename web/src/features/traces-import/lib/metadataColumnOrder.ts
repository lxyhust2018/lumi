/** Stored on imported traces to preserve Excel/CSV metadata column order in the UI. */
export const IMPORT_METADATA_COLUMN_ORDER_KEY = "import_metadata_column_order";

const IMPORT_SYSTEM_METADATA_KEYS = [
  "session_id",
  "source",
  "import_file_name",
  "import_row_index",
] as const;

export const parseImportMetadataColumnOrder = (
  metadata: Record<string, unknown>,
): string[] | null => {
  const raw = metadata[IMPORT_METADATA_COLUMN_ORDER_KEY];
  if (typeof raw !== "string" || !raw.trim()) return null;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((key): key is string => typeof key === "string");
  } catch {
    return null;
  }
};

/** Reorder metadata keys to match the import file; hides the order hint key. */
export const orderMetadataForDisplay = (metadata: unknown): unknown => {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return metadata;
  }

  const record = metadata as Record<string, unknown>;
  const columnOrder = parseImportMetadataColumnOrder(record);
  if (!columnOrder?.length) return metadata;

  const ordered: Record<string, unknown> = {};
  const seen = new Set<string>();

  for (const key of columnOrder) {
    if (key === IMPORT_METADATA_COLUMN_ORDER_KEY || !(key in record)) continue;
    ordered[key] = record[key];
    seen.add(key);
  }

  for (const key of IMPORT_SYSTEM_METADATA_KEYS) {
    if (key in record && !seen.has(key)) {
      ordered[key] = record[key];
      seen.add(key);
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (seen.has(key) || key === IMPORT_METADATA_COLUMN_ORDER_KEY) continue;
    ordered[key] = value;
  }

  return ordered;
};
