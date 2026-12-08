// Role-based access matrix, sub-report views, and locked filters for the ELS CMMS Reports Module.
// Role names match backend/models/userModel.js exactly.

export const REPORT_ACCESS = {
  inventory: {
    key: 'inventory',
    label: 'Inventory / Stock',
    roles: ['Admin', 'Director', 'PurchaseManager', 'MainStoreOfficer', 'SiteStoreOfficer'],
    subViews: [
      { id: 'levels', label: 'Stock Levels' },
      { id: 'ledger', label: 'Stock Movements (Ledger)' }
    ],
    lockedFilters: {
      MainStoreOfficer: { location: 'MainStore' },
      SiteStoreOfficer: { location: 'SiteStore' }
    }
  },
  procurement: {
    key: 'procurement',
    label: 'Procurement',
    roles: ['Admin', 'Director', 'ProjectManager', 'PurchaseManager', 'MainStoreOfficer'],
    subViews: [
      { id: 'pos', label: 'Purchase Orders' },
      { id: 'prs', label: 'Purchase Requests' }
    ],
    lockedFilters: {}
  },
  goodsreceived: {
    key: 'goodsreceived',
    label: 'Goods Received (GRN)',
    roles: ['Admin', 'Director', 'PurchaseManager', 'MainStoreOfficer'],
    subViews: [],
    lockedFilters: {}
  },
  usage: {
    key: 'usage',
    label: 'Material Usage',
    roles: ['Admin', 'Director', 'ProjectManager', 'SiteStoreOfficer'],
    subViews: [],
    lockedFilters: {}
  },
  bom: {
    key: 'bom',
    label: 'BOM vs Actual',
    roles: ['Admin', 'Director', 'ProjectManager', 'SiteStoreOfficer'],
    subViews: [],
    lockedFilters: {}
  },
  payment: {
    key: 'payment',
    label: 'Payment',
    roles: ['Admin', 'Director', 'PurchaseManager'],
    subViews: [],
    lockedFilters: {}
  }
};

/**
 * Returns the list of reports accessible to a given user role, including
 * sub-report views and any filters locked for that role.
 */
export const reportsForRole = (role) => {
  if (!role) return [];
  return Object.values(REPORT_ACCESS)
    .filter((entry) => entry.roles.includes(role))
    .map((entry) => ({
      key: entry.key,
      label: entry.label,
      subViews: entry.subViews,
      lockedFilters: entry.lockedFilters?.[role] ? { ...entry.lockedFilters[role] } : {}
    }));
};

/**
 * Express middleware gating a report route by reportKey.
 * Returns 403 if the authenticated user's role is not permitted for the report.
 */
export const allowReport = (reportKey) => (req, res, next) => {
  const rule = REPORT_ACCESS[reportKey];
  const role = req.user?.role;

  if (!rule || !role || !rule.roles.includes(role)) {
    return res.status(403).json({
      success: false,
      message: `Role ${role || 'Guest'} is not permitted to access the "${reportKey}" report.`
    });
  }

  req.reportLockedFilters = rule.lockedFilters?.[role] ? { ...rule.lockedFilters[role] } : {};
  return next();
};

export default REPORT_ACCESS;
