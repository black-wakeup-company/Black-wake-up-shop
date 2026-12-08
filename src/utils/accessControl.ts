export type StaffAccessRole = 'admin' | 'caissier';

export interface StaffAccessRecord {
  id: string;
  role: StaffAccessRole;
  active: boolean;
}

/** Only an active administrator account can authenticate into management. */
export const isEligibleStaffAdministrator = (
  staff: Pick<StaffAccessRecord, 'role' | 'active'> | null | undefined
): boolean => Boolean(staff?.active && staff.role === 'admin');

/** Prevents removing the final active administrator from a boutique. */
export const isLastActiveAdministrator = (
  staffList: StaffAccessRecord[],
  targetId: string
): boolean => {
  const target = staffList.find((staff) => staff.id === targetId);
  if (!target || !target.active || target.role !== 'admin') return false;
  return staffList.filter((staff) => staff.active && staff.role === 'admin').length <= 1;
};

export type ManagementCapability =
  | 'staff:manage'
  | 'catalog:manage'
  | 'inventory:adjust'
  | 'suppliers:manage'
  | 'customers:manage'
  | 'customer-debt:settle'
  | 'sales:refund'
  | 'sales:discount'
  | 'expenses:manage'
  | 'settings:manage'
  | 'security:manage'
  | 'data:backup'
  | 'data:restore'
  | 'data:reset';

/**
 * Management capabilities are available only inside an authenticated admin
 * workspace. A cashier PIN alone never grants management privileges.
 */
export const canPerformManagementAction = (
  isAdminUnlocked: boolean,
  workspaceMode: 'caisse' | 'admin',
  _capability: ManagementCapability
): boolean => isAdminUnlocked && workspaceMode === 'admin';
