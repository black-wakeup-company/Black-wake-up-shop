import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canPerformManagementAction,
  isEligibleStaffAdministrator,
  isLastActiveAdministrator
} from '../src/utils/accessControl.ts';

test('only active administrator staff can use staff administrator authentication', () => {
  assert.equal(isEligibleStaffAdministrator({ role: 'admin', active: true }), true);
  assert.equal(isEligibleStaffAdministrator({ role: 'admin', active: false }), false);
  assert.equal(isEligibleStaffAdministrator({ role: 'caissier', active: true }), false);
  assert.equal(isEligibleStaffAdministrator(undefined), false);
});

test('the last active administrator cannot be demoted or deleted', () => {
  const staff = [
    { id: 'owner', role: 'admin', active: true },
    { id: 'cashier', role: 'caissier', active: true }
  ];
  assert.equal(isLastActiveAdministrator(staff, 'owner'), true);
  assert.equal(isLastActiveAdministrator(staff, 'cashier'), false);
});

test('a boutique can change or remove one administrator when another active administrator remains', () => {
  const staff = [
    { id: 'admin-1', role: 'admin', active: true },
    { id: 'admin-2', role: 'admin', active: true },
    { id: 'cashier', role: 'caissier', active: true }
  ];
  assert.equal(isLastActiveAdministrator(staff, 'admin-1'), false);
  assert.equal(isLastActiveAdministrator(staff, 'admin-2'), false);
});

test('inactive administrator does not count as the final active administrator', () => {
  const staff = [
    { id: 'admin-1', role: 'admin', active: true },
    { id: 'admin-2', role: 'admin', active: false }
  ];
  assert.equal(isLastActiveAdministrator(staff, 'admin-2'), false);
  assert.equal(isLastActiveAdministrator(staff, 'admin-1'), true);
});

test('management actions require an unlocked admin workspace', () => {
  assert.equal(canPerformManagementAction(true, 'admin', 'catalog:manage'), true);
  assert.equal(canPerformManagementAction(false, 'admin', 'catalog:manage'), false);
  assert.equal(canPerformManagementAction(true, 'caisse', 'catalog:manage'), false);
  assert.equal(canPerformManagementAction(false, 'caisse', 'sales:refund'), false);
});

test('sensitive capabilities remain denied to a cashier-only session', () => {
  const sensitive = [
    'staff:manage',
    'catalog:manage',
    'inventory:adjust',
    'suppliers:manage',
    'customers:manage',
    'customer-debt:settle',
    'sales:refund',
    'sales:discount',
    'expenses:manage',
    'settings:manage',
    'security:manage',
    'data:backup',
    'data:restore',
    'data:reset'
  ];
  for (const capability of sensitive) {
    assert.equal(canPerformManagementAction(false, 'caisse', capability), false);
  }
});
