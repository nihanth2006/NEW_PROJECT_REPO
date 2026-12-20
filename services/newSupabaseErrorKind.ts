// Classifies Supabase/PostgREST errors so screens can show the real reason a source failed.
// A failed read must never be turned into an empty list or a zero value.

export type SourceErrorKind =
  | 'missing_table'
  | 'missing_column'
  | 'permission_denied'
  | 'network'
  | 'invalid_query'
  | 'unknown';

export interface SourceError {
  kind: SourceErrorKind;
  message: string;
  source: string;
}

export type SourceResult<T> = { ok: true; data: T } | { ok: false; error: SourceError };

export interface RawSupabaseError {
  code?: string | null;
  message?: string | null;
  status?: number | null;
  details?: string | null;
}

export function classifySupabaseError(err: RawSupabaseError | null | undefined): SourceErrorKind {
  if (!err) return 'unknown';
  const code = String(err.code ?? '');
  const message = `${err.message ?? ''} ${err.details ?? ''}`;

  if (code === '42P01' || code === 'PGRST205' || /relation .* does not exist|could not find the table/i.test(message)) {
    return 'missing_table';
  }
  if (code === '42703' || code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(message)) {
    return 'missing_column';
  }
  if (
    code === '42501' ||
    err.status === 401 ||
    err.status === 403 ||
    /permission denied|row-level security|not authorized|jwt/i.test(message)
  ) {
    return 'permission_denied';
  }
  if (/failed to fetch|network|timed? ?out|fetch failed/i.test(message)) {
    return 'network';
  }
  if (code.startsWith('22') || code.startsWith('23') || code === 'PGRST100') {
    return 'invalid_query';
  }
  return 'unknown';
}

export const SOURCE_ERROR_LABEL: Record<SourceErrorKind, string> = {
  missing_table: 'The data table is not available in this Supabase project.',
  missing_column: 'The data table does not have the expected columns.',
  permission_denied: 'Your account is not allowed to read this data.',
  network: 'Could not reach Supabase. Check the connection and retry.',
  invalid_query: 'The data request was rejected as invalid.',
  unknown: 'The data could not be loaded.',
};

export function toSourceError(source: string, err: RawSupabaseError | null | undefined): SourceError {
  const kind = classifySupabaseError(err);
  return {
    kind,
    source,
    message: err?.message?.trim() || SOURCE_ERROR_LABEL[kind],
  };
}
