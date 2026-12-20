import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dbStatusesForAdminFilter,
  homeRouteForRoles,
  isEditableVerificationStatus,
  missingSupplierDocTypes,
  normalizeDbVerificationStatus,
  resolveSectionAccess,
  toUiManufacturerStatus,
  toUiSupplierStatus,
} from './newVerificationStatusRules';

test('DB statuses normalise from UPPER_SNAKE, Title Case and unknown values', () => {
  assert.equal(normalizeDbVerificationStatus('UNDER_REVIEW'), 'UNDER_REVIEW');
  assert.equal(normalizeDbVerificationStatus('Under Review'), 'UNDER_REVIEW');
  assert.equal(normalizeDbVerificationStatus('approved'), 'APPROVED');
  assert.equal(normalizeDbVerificationStatus(null), 'DRAFT');
});

test('UI mapping keeps the existing Title Case contract', () => {
  assert.equal(toUiManufacturerStatus('RESUBMISSION_REQUIRED'), 'Under Review');
  assert.equal(toUiManufacturerStatus('APPROVED'), 'Approved');
  assert.equal(toUiSupplierStatus('APPROVED'), 'Verified');
  assert.equal(toUiSupplierStatus('REJECTED'), 'Rejected');
});

test('admin "Under Review" filter includes resubmission-required applications', () => {
  assert.deepEqual(dbStatusesForAdminFilter('Under Review'), ['UNDER_REVIEW', 'RESUBMISSION_REQUIRED']);
  assert.equal(dbStatusesForAdminFilter('All'), null);
});

test('only draft / rejected / resubmission states are editable', () => {
  assert.equal(isEditableVerificationStatus('DRAFT'), true);
  assert.equal(isEditableVerificationStatus('REJECTED'), true);
  assert.equal(isEditableVerificationStatus('RESUBMISSION_REQUIRED'), true);
  assert.equal(isEditableVerificationStatus('PENDING'), false);
  assert.equal(isEditableVerificationStatus('APPROVED'), false);
});

test('supplier required documents depend on supplier type', () => {
  assert.deepEqual(missingSupplierDocTypes('Farmer Producer Organization', []).sort(), [
    'bank_proof',
    'business_registration',
    'pan_card',
  ]);
  assert.deepEqual(missingSupplierDocTypes('Individual Farmer', [{ docType: 'pan_card', verificationStatus: 'Pending' }]), ['bank_proof']);
});

const base = { isAuthenticated: true, isAdmin: false, supplierStatus: undefined, manufacturerStatus: undefined };

test('pending supplier is confined to the verification screen and profile', () => {
  const s = { ...base, section: 'supplier' as const, roles: ['supplier'], supplierStatus: 'PENDING' };
  assert.deepEqual(resolveSectionAccess({ ...s, pathname: '/supplier/quotations' }), {
    allowed: false,
    redirectTo: '/supplier/newVerificationStatus',
  });
  assert.deepEqual(resolveSectionAccess({ ...s, pathname: '/supplier/newVerificationStatus' }), { allowed: true });
  assert.deepEqual(resolveSectionAccess({ ...s, supplierStatus: 'APPROVED', pathname: '/supplier/quotations' }), {
    allowed: true,
  });
});

test('customers cannot open supplier or manufacturer sections, nor admin routes', () => {
  const c = { ...base, roles: ['customer'] };
  assert.equal(resolveSectionAccess({ ...c, section: 'supplier', pathname: '/supplier/quotations' }).allowed, false);
  assert.equal(resolveSectionAccess({ ...c, section: 'manufacturer', pathname: '/manufacturer/admin-approvals' }).allowed, false);
  assert.equal(resolveSectionAccess({ ...c, section: 'customer', pathname: '/customer/(tabs)' }).allowed, true);
});

test('approved manufacturer still cannot open admin approval routes; admins can', () => {
  const m = { ...base, section: 'manufacturer' as const, roles: ['manufacturer'], manufacturerStatus: 'APPROVED' };
  assert.equal(resolveSectionAccess({ ...m, pathname: '/manufacturer/newAdminSupplierApprovals' }).allowed, false);
  assert.equal(resolveSectionAccess({ ...m, pathname: '/manufacturer/newBiDashboard' }).allowed, true);
  assert.equal(
    resolveSectionAccess({ ...base, isAdmin: true, roles: ['verification_admin'], section: 'manufacturer', pathname: '/manufacturer/newAdminSupplierApprovals' }).allowed,
    true
  );
});

test('unauthenticated users are sent to login; home route follows role and status', () => {
  assert.deepEqual(resolveSectionAccess({ ...base, isAuthenticated: false, roles: [], section: 'customer', pathname: '/' }), {
    allowed: false,
    redirectTo: '/auth/login',
  });
  assert.equal(homeRouteForRoles({ roles: ['manufacturer'], isAdmin: false, manufacturerStatus: 'PENDING' }), '/manufacturer/onboarding-status');
  assert.equal(homeRouteForRoles({ roles: ['customer'], isAdmin: false }), '/customer/(tabs)');
});
