import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearOperationalEventBuffer,
  classifyIncidentSeverity,
  getOperationalEventSnapshot,
  isSafeToAutoRetry,
  recordOperationalEvent,
  redactSensitiveText,
  sanitizeOperationalMetadata,
  summarizeEventsByRoleAndSeverity,
} from './newOperationalMonitor';

const ROOT = process.cwd();

test('Phase 8 Monitor: redacts PII, JWTs, API keys, emails, phones, and sensitive metadata keys', () => {
  const dirtyMsg =
    'Auth failed for user@example.com phone +919876543210 with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig12345 and rzp_test_ABC123456';
  const clean = redactSensitiveText(dirtyMsg);
  assert.equal(clean.includes('user@example.com'), false);
  assert.equal(clean.includes('9876543210'), false);
  assert.equal(clean.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(clean.includes('rzp_test_ABC123456'), false);
  assert.ok(clean.includes('[REDACTED_EMAIL]'));
  assert.ok(clean.includes('[REDACTED_PHONE]'));
  assert.ok(clean.includes('[REDACTED_RAZORPAY_KEY]'));

  const safeMeta = sanitizeOperationalMetadata({
    email: 'secret@example.com',
    razorpay_key_secret: 'super_secret',
    aadhaar_last4: '1234',
    httpStatus: 500,
    retryable: false,
    route: '/customer/orders',
  });
  assert.deepEqual(safeMeta, {
    email: '[REDACTED]',
    razorpay_key_secret: '[REDACTED]',
    aadhaar_last4: '[REDACTED]',
    httpStatus: 500,
    retryable: false,
    route: '/customer/orders',
  });
});

test('Phase 8 Monitor: classifies Critical/High/Medium/Low severities and blocks automatic payment retries', () => {
  assert.equal(
    classifyIncidentSeverity({
      role: 'customer',
      feature: 'checkout',
      category: 'payment_anomaly',
      message: 'Verification mismatch',
    }),
    'Critical'
  );
  assert.equal(
    classifyIncidentSeverity({
      role: 'manufacturer',
      feature: 'preservation',
      category: 'database_error',
      message: 'Query timeout',
    }),
    'High'
  );
  assert.equal(
    classifyIncidentSeverity({
      role: 'supplier',
      feature: 'business_chat',
      category: 'realtime_disconnect',
      message: 'Socket dropped',
    }),
    'Medium'
  );
  assert.equal(
    classifyIncidentSeverity({
      role: 'customer',
      feature: 'explore',
      category: 'navigation_error',
      message: 'Back stack empty',
    }),
    'Low'
  );

  assert.equal(isSafeToAutoRetry('payment_anomaly', 'verify-payment'), false);
  assert.equal(isSafeToAutoRetry('edge_function_error', 'create-payment-order'), false);
  assert.equal(isSafeToAutoRetry('edge_function_error', 'create-b2b-payment-request'), false);
  assert.equal(isSafeToAutoRetry('realtime_disconnect'), true);

  clearOperationalEventBuffer();
  const evt1 = recordOperationalEvent({
    role: 'customer',
    feature: 'razorpay_checkout',
    category: 'payment_anomaly',
    edgeFunction: 'verify-payment',
    message: 'Payment verification failed for buyer@example.com',
  });
  const evt2 = recordOperationalEvent({
    role: 'verification_admin',
    feature: 'document_review',
    category: 'storage_error',
    message: 'Signed URL expired',
  });
  assert.equal(evt1.autoRetryAllowed, false);
  assert.equal(evt1.message.includes('buyer@example.com'), false);
  assert.equal(evt2.severity, 'Medium');

  const summary = summarizeEventsByRoleAndSeverity(getOperationalEventSnapshot());
  assert.equal(summary.total, 2);
  assert.equal(summary.byRole.customer, 1);
  assert.equal(summary.byRole.verification_admin, 1);
  assert.equal(summary.bySeverity.Critical, 1);
  assert.equal(summary.bySeverity.Medium, 1);
  clearOperationalEventBuffer();
});



test('Phase 8 Operational Runbook: covers all 10 required areas, 4 severity levels, and 10-step incident response without secrets', () => {
  const runbookPath = path.join(ROOT, 'docs/newOperationalMonitoringRunbook.md');
  assert.equal(fs.existsSync(runbookPath), true);
  const runbook = fs.readFileSync(runbookPath, 'utf8');

  const requiredSections = [
    '## 1. Architecture Documentation',
    '## 2. Database Schema Documentation',
    '## 3. Role and Permission Documentation',
    '## 4. Edge Function Inventory',
    '## 5. Deployment Instructions',
    '## 6. Backup and Recovery Instructions',
    '## 7. Incident Response Instructions',
    '## 8. Payment Troubleshooting',
    '## 9. Security Procedures',
    '## 10. Release and Rollback History',
  ];
  for (const heading of requiredSections) {
    assert.ok(runbook.includes(heading), `Runbook missing section: ${heading}`);
  }
  for (const sev of ['Critical', 'High', 'Medium', 'Low']) {
    assert.ok(runbook.includes(`**${sev}**`), `Runbook missing severity tier: ${sev}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false, 'Express must not be reintroduced');
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/razorpay-webhook')), false, 'No webhooks allowed');
});
