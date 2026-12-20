// PicklePro · pure helpers shared by the web and native file pickers (no React Native imports; unit-tested).

/** Turns an HTML accept string ("application/pdf,image/*,.png") into picker MIME types. */
export function acceptToMimeTypes(accept: string): string[] {
  const out = new Set<string>();
  for (const raw of String(accept || '').split(',')) {
    const t = raw.trim().toLowerCase();
    if (!t) continue;
    if (t === '.pdf') out.add('application/pdf');
    else if (t === '.jpg' || t === '.jpeg') out.add('image/jpeg');
    else if (t === '.png') out.add('image/png');
    else if (t === '.webp') out.add('image/webp');
    else if (t.includes('/')) out.add(t);
  }
  return out.size ? [...out] : ['*/*'];
}

/** True when the detected content type is one the accept string allows. */
export function contentMatchesAccept(detectedMime: string, accept: string): boolean {
  const allowed = acceptToMimeTypes(accept);
  return allowed.some((a) => a === '*/*' || a === detectedMime || (a.endsWith('/*') && detectedMime.startsWith(a.slice(0, -1))));
}
