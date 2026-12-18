// Uploads product jar images to the public `product-images` bucket and upserts the catalogue
// through the admin-only RPC new_admin_import_catalog, using a PLATFORM ADMIN's own session.
// No service-role key is used. Usage (from repo root):
//   NODE_USE_ENV_PROXY=1 SUPABASE_URL=... SUPABASE_ANON_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... \
//     node supabase/scripts/new_import_catalog.mjs <catalog_payload.json>
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const { SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const payload = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const { error: loginErr } = await sb.auth.signInWithPassword({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
if (loginErr) throw new Error('Admin login failed: ' + loginErr.message);

let uploaded = 0;
for (const img of payload.images) {
  const local = path.join(process.cwd(), 'public', img.localFile);
  const bytes = readFileSync(local);
  const { error } = await sb.storage.from('product-images').upload(img.storage_path, bytes, {
    contentType: local.endsWith('.png') ? 'image/png' : 'image/jpeg',
    upsert: true,
  });
  if (error) throw new Error(`Upload failed for ${img.storage_path}: ${error.message}`);
  uploaded++;
  delete img.localFile;
}
console.log('uploaded', uploaded);
const { data, error } = await sb.rpc('new_admin_import_catalog', { p_payload: payload });
if (error) throw new Error('Import failed: ' + error.message);
console.log(JSON.stringify(data));
