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
