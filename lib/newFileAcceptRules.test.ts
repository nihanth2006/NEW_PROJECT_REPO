import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptToMimeTypes, contentMatchesAccept } from './newFileAcceptRules';
import { detectBinaryFileKind } from '../services/newBusinessChatRules';

const root = join(__dirname, '..');

describe('file accept rules (web + native pickers)', () => {
  it('maps accept strings to MIME types', () => {
    assert.deepEqual(acceptToMimeTypes('application/pdf,image/jpeg,.png,.webp'), ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
    assert.deepEqual(acceptToMimeTypes(''), ['*/*']);
  });
  it('checks detected content against the accept list', () => {
    assert.equal(contentMatchesAccept('application/pdf', 'application/pdf,image/jpeg'), true);
    assert.equal(contentMatchesAccept('image/webp', 'application/pdf,image/jpeg,image/png'), false);
    assert.equal(contentMatchesAccept('image/png', 'image/*'), true);
  });
  it('a renamed HTML file is not detected as PDF/image (content, not extension, decides)', () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    assert.equal(detectBinaryFileKind(html), null);
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    assert.equal(detectBinaryFileKind(pdf)?.mime, 'application/pdf');
  });
  it('native picking is wired into supplier documents, certificates and chat (not web-only any more)', () => {
    const storage = readFileSync(join(root, 'lib/supabaseStorage.ts'), 'utf8');
    assert.match(storage, /pickNativeFile\(accept, maxBytes\)/);
    assert.match(storage, /toUploadBody\(params\.file\)/);
    const chat = readFileSync(join(root, 'services/newChatFilePicker.ts'), 'utf8');
    assert.doesNotMatch(chat, /enabled in the web preview runtime/);
    const ver = readFileSync(join(root, 'app/supplier/newVerificationStatus.tsx'), 'utf8');
    assert.doesNotMatch(ver, /works cleanly on web/);
    assert.match(readFileSync(join(root, 'services/newSupplierOpsService.ts'), 'utf8'), /pickLocalFileResult\('application\/pdf,image\/jpeg,image\/png'\)/);
  });
});
