// Client-side gate for analytics screens. The database functions are the authority (they re-check the role);
// this only decides which screen to show and avoids a pointless call.
export type NewAnalyticsKind = 'manufacturer' | 'supplier' | 'customer' | 'admin';
export interface NewAnalyticsActor {
  signedIn: boolean;
  roles: string[];
  isSuperAdmin?: boolean;
  supplierApproved?: boolean;
  manufacturerApproved?: boolean;
}

export function canViewAnalytics(kind: NewAnalyticsKind, a: NewAnalyticsActor): boolean {
  if (!a.signedIn) return false;
  switch (kind) {
    case 'admin': return Boolean(a.isSuperAdmin);
    case 'supplier': return a.roles.includes('supplier') && Boolean(a.supplierApproved);
    case 'manufacturer': return a.roles.includes('manufacturer') && Boolean(a.manufacturerApproved);
    case 'customer': return true; // any signed-in user sees their own data only
  }
}
