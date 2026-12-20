import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fpoMediaObjectPath, fpoMediaTarget, SIGNED_CERTIFICATE_URL_TTL_SECONDS } from './newFpoMediaTargets';

describe('fpoMediaTarget', () => {
  it('product photos stay on the public marketplace bucket', () => {
    const t = fpoMediaTarget('product-photos');
    assert.equal(t.bucket, 'fpo-marketplace-media');
    assert.equal(t.access, 'public');
  });

  it('quality certificates are private: supplier-documents bucket, signed access only', () => {
    const t = fpoMediaTarget('quality-certificates');
    assert.equal(t.bucket, 'supplier-documents');
    assert.equal(t.access, 'signed');
    assert.equal(t.signedUrlTtlSeconds, SIGNED_CERTIFICATE_URL_TTL_SECONDS);
  });

  it('a certificate can never be routed to a public URL or the public bucket', () => {
    const t = fpoMediaTarget('quality-certificates');
    assert.notEqual(t.access, 'public');
    assert.notEqual(t.bucket, 'fpo-marketplace-media');
  });

  it('signed URL lifetime is short (at most 15 minutes)', () => {
    assert.ok(SIGNED_CERTIFICATE_URL_TTL_SECONDS > 0);
    assert.ok(SIGNED_CERTIFICATE_URL_TTL_SECONDS <= 15 * 60);
  });
});

describe('fpoMediaObjectPath', () => {
  it('uses <uid>/<folder>/<timestamp>-<name> so storage RLS folder checks match', () => {
    const p = fpoMediaObjectPath('11111111-0000-4000-8000-000000000003', 'quality-certificates', 'iso.pdf', 1700);
    assert.equal(p, '11111111-0000-4000-8000-000000000003/quality-certificates/1700-iso.pdf');
    assert.equal(p.split('/')[0], '11111111-0000-4000-8000-000000000003');
    assert.equal(p.split('/')[1], 'quality-certificates');
  });
});
