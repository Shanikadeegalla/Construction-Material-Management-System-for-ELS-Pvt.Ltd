import React, { useState, useEffect, useMemo } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell
} from 'recharts';
import { formatDate, formatDateTime } from '../utils/dateUtils';
import { useToast } from '../context/ToastContext';
import Pagination, { usePagination } from '../components/Pagination';
import { fetchWithAuth } from '../utils/authUtils';
import { resolveMaterialName } from '../utils/materialName';
import { calculateDueDate } from '../utils/invoiceUtils';
import { exportReportPdf } from '../utils/reportPdf';
import { exportReportExcel } from '../utils/reportExcel';

const num = (v) => Number(v) || 0;
const money = (v) => num(v).toLocaleString(undefined, { maximumFractionDigits: 2 });

const stockStatus = (m) => {
  const reorder = m.reorderLevel ?? m.minimumStock;
  if (num(m.quantity) <= num(m.minimumStock)) return 'Critical';
  if (num(m.quantity) <= num(reorder)) return 'Reorder';
  return 'Normal';
};

// Tab metadata for all 6 CMMS reports (order matches the ELS CMMS Reports specification)
const REPORT_TAB_META = {
  inventory: { id: 'inventory', label: 'Inventory / Stock', icon: '📦' },
  goodsreceived: { id: 'goodsreceived', label: 'Goods Received', icon: '🚚' },
  procurement: { id: 'procurement', label: 'Procurement', icon: '🧾' },
  bom: { id: 'bom', label: 'BOM vs Actual', icon: '📐' },
  usage: { id: 'usage', label: 'Material Usage', icon: '🔧' },
  payment: { id: 'payment', label: 'Payment', icon: '💳' }
};

const DEFAULT_TAB_ORDER = ['inventory', 'goodsreceived', 'procurement', 'bom', 'usage', 'payment'];

const DEFAULT_SUB_VIEWS = {
  inventory: [
    { id: 'levels', label: 'Stock Levels' },
    { id: 'ledger', label: 'Stock Movements (Ledger)' }
  ],
  procurement: [
    { id: 'pos', label: 'Purchase Orders' },
    { id: 'prs', label: 'Purchase Requests' }
  ]
};

const badgeColors = {
  Critical: ['#ffebee', '#c62828'], Reorder: ['#fff3e0', '#b7791f'], Normal: ['#e8f5e9', '#2e7d32'],
  Overused: ['#ffebee', '#c62828'], Unplanned: ['#ffebee', '#c62828'], 'Within Plan': ['#e8f5e9', '#2e7d32'],
  'On Plan': ['#e8f5e9', '#2e7d32'], 'Not Started': ['#f1f5f9', '#475569'],
  Damaged: ['#ffebee', '#c62828'], Short: ['#fff3e0', '#b7791f'], Complete: ['#e8f5e9', '#2e7d32'],
  Paid: ['#dcfce7', '#15803d'], Approved: ['#fef3c7', '#b45309'], 'Pending Approval': ['#dbeafe', '#1d4ed8'],
  Rejected: ['#ffebee', '#c62828'], Pending: ['#fff3e0', '#b7791f'], Sent: ['#e3f2fd', '#1565c0'],
  Delivered: ['#e8f5e9', '#2e7d32'], 'PO Created': ['#e8f5e9', '#2e7d32'], Declined: ['#ffebee', '#c62828'],
  Cancelled: ['#f1f5f9', '#475569'], Closed: ['#f1f5f9', '#475569'], Draft: ['#f1f5f9', '#475569']
};

function ReportsCenter({ tabs }) {
  const toast = useToast();

  // Role-based report config loaded from GET /api/reports/my-reports on mount
  const [roleReports, setRoleReports] = useState([]);
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [accessError, setAccessError] = useState('');
  const [userRole, setUserRole] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || 'null')?.role || '';
    } catch {
      return '';
    }
  });
  const isAdmin = String(userRole || '').toLowerCase() === 'admin';

  const visibleTabs = useMemo(() => {
    if (!Array.isArray(roleReports) || roleReports.length === 0) {
      return [];
    }
    const allowedKeys = new Set(roleReports.map((r) => r.key));
    return DEFAULT_TAB_ORDER
      .filter((key) => allowedKeys.has(key))
      .map((key) => {
        const srv = roleReports.find((r) => r.key === key);
        const meta = REPORT_TAB_META[key] || { id: key, label: srv?.label || key, icon: '📊' };
        return {
          ...meta,
          subViews: Array.isArray(srv?.subViews) && srv.subViews.length > 0 ? srv.subViews : (DEFAULT_SUB_VIEWS[key] || []),
          lockedFilters: srv?.lockedFilters || {}
        };
      });
  }, [roleReports]);

  const [activeTab, setActiveTab] = useState('');
  const [subView, setSubView] = useState({ inventory: 'levels', procurement: 'pos' });
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [project, setProject] = useState('All');
  const [status, setStatus] = useState('All');
  const [location, setLocation] = useState('All');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const activeTabConfig = useMemo(
    () => visibleTabs.find((t) => t.id === activeTab) || visibleTabs[0] || null,
    [visibleTabs, activeTab]
  );

  const lockedFilters = useMemo(
    () => activeTabConfig?.lockedFilters || {},
    [activeTabConfig]
  );
  const lockedLocation = lockedFilters.location || null;
  const effectiveLocation = lockedLocation || location;

  const inventoryTabConfig = useMemo(
    () => visibleTabs.find((t) => t.id === 'inventory') || null,
    [visibleTabs]
  );
  const hasLedgerAccess = useMemo(() => {
    const views = inventoryTabConfig?.subViews || DEFAULT_SUB_VIEWS.inventory;
    return views.some((v) => v.id === 'ledger');
  }, [inventoryTabConfig]);

  // Fetch role-based accessible reports, sub-views, and locked filters on mount
  useEffect(() => {
    let cancelled = false;
    const loadMyReports = async () => {
      setAccessError('');
      try {
        const res = await fetchWithAuth('/api/reports/my-reports');
        const body = await res.json().catch(() => ({}));
        if (!cancelled) {
          if (!res.ok) {
            setRoleReports([]);
            setAccessError(body.message || `Failed to load report permissions (HTTP ${res.status}). Make sure the backend server has been restarted.`);
            return;
          }
          if (body.role) setUserRole(body.role);
          const serverReports = Array.isArray(body.data) ? body.data : [];
          setRoleReports(serverReports);
          const orderedKeys = DEFAULT_TAB_ORDER.filter((k) => serverReports.some((r) => r.key === k));
          const firstKey = orderedKeys[0] || serverReports[0]?.key || '';
          setActiveTab((prev) => (orderedKeys.includes(prev) ? prev : firstKey));

          const invEntry = serverReports.find((r) => r.key === 'inventory');
          if (invEntry?.subViews?.length) {
            setSubView((prev) => ({
              ...prev,
              inventory: invEntry.subViews.some((v) => v.id === prev.inventory)
                ? prev.inventory
                : invEntry.subViews[0].id
            }));
          }
          const procEntry = serverReports.find((r) => r.key === 'procurement');
          if (procEntry?.subViews?.length) {
            setSubView((prev) => ({
              ...prev,
              procurement: procEntry.subViews.some((v) => v.id === prev.procurement)
                ? prev.procurement
                : procEntry.subViews[0].id
            }));
          }
        }
      } catch (err) {
        if (!cancelled) {
          setRoleReports([]);
          setAccessError(err?.message || 'Could not reach /api/reports/my-reports. Make sure the backend server is running.');
        }
      } finally {
        if (!cancelled) setAccessLoaded(true);
      }
    };
    loadMyReports();
    return () => { cancelled = true; };
  }, []);

  // Fetches one endpoint and unwraps the list, tolerating both the
  // { success, data } envelope and bare-array responses used across the API.
  const getList = async (path, key = 'data') => {
    const res = await fetchWithAuth(path);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || `Failed to load ${path}`);
    if (Array.isArray(body)) return body;
    return Array.isArray(body[key]) ? body[key] : [];
  };

  const loadTab = async (tab) => {
    if (!tab) return;
    setLoading(true);
    setError('');
    try {
      if (tab === 'inventory') {
        const [materials, itemMasters, ledger] = await Promise.all([
          getList('/api/inventory'),
          getList('/api/item-master').catch(() => []),
          hasLedgerAccess ? getList('/api/inventory/stock-ledger').catch(() => []) : Promise.resolve([])
        ]);
        const itemMasterMap = (itemMasters || []).reduce((acc, item) => {
          if (item.materialCode) acc[item.materialCode] = item.materialName || item.name;
          return acc;
        }, {});
        setData((prev) => ({ ...prev, materials, ledger, itemMasterMap }));
      } else if (tab === 'goodsreceived') {
        const grnRows = await getList('/api/reports/goods-received');
        setData((prev) => ({ ...prev, goodsreceived: grnRows }));
      } else if (tab === 'procurement') {
        const [pos, prs] = await Promise.all([
          getList('/api/purchase-orders'),
          getList('/api/purchase-requests')
        ]);
        setData((prev) => ({ ...prev, pos, prs }));
      } else if (tab === 'usage') {
        const usage = await getList('/api/material-usage');
        setData((prev) => ({ ...prev, usage }));
      } else if (tab === 'bom') {
        const variance = await getList('/api/material-usage/variance', 'report');
        setData((prev) => ({ ...prev, variance }));
      } else if (tab === 'payment') {
        const invoices = await getList('/api/invoices');
        // Payment records carry the cheque / voucher reference; roles that
        // cannot read them still get the invoice-level report.
        let payments = [];
        try {
          payments = await getList('/api/payments');
        } catch {
          payments = [];
        }
        setData((prev) => ({ ...prev, invoices, payments }));
      }
    } catch (err) {
      setError(err.message || 'Could not load report data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!accessLoaded || !activeTab) return;
    setSearch('');
    setProject('All');
    setStatus('All');
    setLocation(lockedLocation || 'All');
    setFrom('');
    setTo('');
    loadTab(activeTab);
  }, [activeTab, accessLoaded, lockedLocation, hasLedgerAccess]);

  const clearFilters = () => {
    setSearch('');
    setProject('All');
    setStatus('All');
    setLocation(lockedLocation || 'All');
    setFrom('');
    setTo('');
  };

  // Unified filtered report definition shared by KPI cards, Recharts bar chart,
  // screen table, PDF export, and Excel export.
  const report = useMemo(() => {
    const view = subView[activeTab];

    const inRange = (dateValue) => {
      if (!from && !to) return true;
      if (!dateValue) return false;
      const d = new Date(dateValue);
      if (Number.isNaN(d.getTime())) return false;
      if (from && d < new Date(from)) return false;
      if (to && d > new Date(`${to}T23:59:59`)) return false;
      return true;
    };

    const matches = (...fields) => {
      const q = search.trim().toLowerCase();
      return !q || fields.some((f) => String(f ?? '').toLowerCase().includes(q));
    };

    // 1. INVENTORY — STOCK LEVELS
    if (activeTab === 'inventory' && view === 'levels') {
      const itemMasterMap = data.itemMasterMap || {};
      const rows = (data.materials || [])
        .map((m) => {
          const resolvedName = resolveMaterialName(m, itemMasterMap);
          return {
            ...m,
            name: resolvedName,
            _status: stockStatus(m),
            _value: num(m.quantity) * num(m.unitPrice)
          };
        })
        .filter((m) => effectiveLocation === 'All' || m.location === effectiveLocation)
        .filter((m) => status === 'All' || m._status === status)
        .filter((m) => matches(m.name, m.materialCode, m.category));

      const totalQty = rows.reduce((s, r) => s + num(r.quantity), 0);
      const totalValue = rows.reduce((s, r) => s + r._value, 0);

      return {
        title: 'Inventory / Stock Report',
        subtitle: lockedLocation
          ? `Stock Levels — ${lockedLocation === 'SiteStore' ? 'Site Store' : 'Main Store'} (Role-Scoped)`
          : 'Current Stock Levels Across Store Locations',
        filters: {
          ...(lockedLocation ? {} : { location: ['MainStore', 'SiteStore'] }),
          status: ['Normal', 'Reorder', 'Critical']
        },
        columns: [
          { label: 'Code', get: (r) => r.materialCode || '-' },
          { label: 'Material', get: (r) => r.name },
          { label: 'Category', get: (r) => r.category },
          { label: 'Location', get: (r) => (r.location === 'SiteStore' ? 'Site Store' : 'Main Store') },
          { label: 'Qty', get: (r) => num(r.quantity), raw: (r) => num(r.quantity), numeric: true, integer: true },
          { label: 'Unit', get: (r) => r.unit },
          { label: 'Min', get: (r) => num(r.minimumStock), raw: (r) => num(r.minimumStock), numeric: true, integer: true },
          { label: 'Reorder', get: (r) => num(r.reorderLevel), raw: (r) => num(r.reorderLevel), numeric: true, integer: true },
          { label: 'Unit Price', get: (r) => money(r.unitPrice), raw: (r) => num(r.unitPrice), numeric: true },
          { label: 'Value (LKR)', get: (r) => money(r._value), raw: (r) => r._value, numeric: true },
          { label: 'Status', get: (r) => r._status, badge: true, status: true }
        ],
        rows,
        totalsRow: ['TOTAL', `${rows.length} items`, '', '', totalQty.toLocaleString(), '', '', '', '', money(totalValue), ''],
        summary: [
          { label: 'Materials', value: rows.length, raw: rows.length },
          { label: 'Stock Value (LKR)', value: money(totalValue), raw: totalValue },
          { label: 'At Reorder Level', value: rows.filter((r) => r._status === 'Reorder').length, warn: true },
          { label: 'Critical / Low Stock', value: rows.filter((r) => r._status === 'Critical').length, danger: true }
        ]
      };
    }

    // 1b. INVENTORY — STOCK LEDGER
    if (activeTab === 'inventory') {
      const itemMasterMap = data.itemMasterMap || {};
      const rows = (data.ledger || [])
        .map((e) => ({
          ...e,
          materialName: resolveMaterialName(e, itemMasterMap) || e.materialName
        }))
        .filter((e) => !lockedLocation || !e.location || e.location === lockedLocation)
        .filter((e) => inRange(e.date))
        .filter((e) => status === 'All' || e.type === status)
        .filter((e) => matches(e.materialName, e.reference, e.performedBy));

      const totalIn = rows.reduce((s, r) => s + num(r.inQty), 0);
      const totalOut = rows.reduce((s, r) => s + num(r.outQty), 0);

      return {
        title: 'Stock Movement Ledger',
        subtitle: 'Chronological Stock In / Out & Running Balance',
        dated: true,
        filters: { status: ['GRN Receipt', 'MTN Transfer Out', 'MTN Transfer In', 'MIN Issue', 'MIN Receipt', 'Usage', 'Adjustment'] },
        statusLabel: 'Movement',
        columns: [
          { label: 'Date', get: (r) => formatDateTime(r.date) },
          { label: 'Material', get: (r) => r.materialName },
          { label: 'Movement', get: (r) => r.type },
          { label: 'Reference', get: (r) => r.reference || '-' },
          { label: 'In', get: (r) => (r.inQty ? num(r.inQty) : ''), raw: (r) => num(r.inQty), numeric: true, integer: true },
          { label: 'Out', get: (r) => (r.outQty ? num(r.outQty) : ''), raw: (r) => num(r.outQty), numeric: true, integer: true },
          { label: 'Balance', get: (r) => num(r.balance), raw: (r) => num(r.balance), numeric: true, integer: true },
          { label: 'Unit', get: (r) => r.unit },
          { label: 'By', get: (r) => r.performedBy || '-' },
          { label: 'Remarks', get: (r) => r.remarks || '' }
        ],
        rows,
        totalsRow: ['TOTAL', `${rows.length} movements`, '', '', money(totalIn), money(totalOut), '', '', '', ''],
        summary: [
          { label: 'Movements', value: rows.length, raw: rows.length },
          { label: 'Total In', value: money(totalIn), raw: totalIn },
          { label: 'Total Out', value: money(totalOut), raw: totalOut }
        ]
      };
    }

    // 2. GOODS RECEIVED (GRN)
    if (activeTab === 'goodsreceived') {
      const rows = (data.goodsreceived || [])
        .filter((r) => inRange(r.receivedDate))
        .filter((r) => status === 'All' || r.status === status)
        .filter((r) => matches(r.grnNumber, r.poReference, r.supplier, r.materialName, r.materialCode, r.receivedBy));

      const totalExpected = rows.reduce((s, r) => s + num(r.expectedQty), 0);
      const totalReceived = rows.reduce((s, r) => s + num(r.receivedQty), 0);
      const totalDamaged = rows.reduce((s, r) => s + num(r.damagedQty), 0);
      const totalAccepted = rows.reduce((s, r) => s + num(r.acceptedQty), 0);
      const totalValue = rows.reduce((s, r) => s + num(r.value), 0);
      const shortCount = rows.filter((r) => r.status === 'Short').length;
      const damagedCount = rows.filter((r) => r.status === 'Damaged').length;

      // Value of goods accepted per supplier (LKR), sorted highest to lowest
      const supplierMap = new Map();
      rows.forEach((r) => {
        const key = r.supplier || 'Unknown Supplier';
        const acceptedVal = num(r.acceptedValue ?? r.value);
        supplierMap.set(key, (supplierMap.get(key) || 0) + acceptedVal);
      });
      const chartItems = Array.from(supplierMap.entries())
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value);

      return {
        title: 'Goods Received (GRN) Report',
        subtitle: 'Delivery Verification, Damage Deductions & Accepted Valuation',
        dated: true,
        filters: { status: ['Complete', 'Short', 'Damaged'] },
        columns: [
          { label: 'GRN No.', get: (r) => r.grnNumber || '-' },
          { label: 'PO Ref', get: (r) => r.poReference || '-' },
          { label: 'Date', get: (r) => formatDate(r.receivedDate) },
          { label: 'Supplier', get: (r) => r.supplier || '-' },
          { label: 'Code', get: (r) => r.materialCode || '-' },
          { label: 'Material', get: (r) => r.materialName || '-' },
          { label: 'Expected', get: (r) => num(r.expectedQty), raw: (r) => num(r.expectedQty), numeric: true, integer: true },
          { label: 'Received', get: (r) => num(r.receivedQty), raw: (r) => num(r.receivedQty), numeric: true, integer: true },
          { label: 'Damaged', get: (r) => num(r.damagedQty), raw: (r) => num(r.damagedQty), numeric: true, integer: true },
          { label: 'Accepted', get: (r) => num(r.acceptedQty), raw: (r) => num(r.acceptedQty), numeric: true, integer: true },
          { label: 'Unit Price (LKR)', get: (r) => money(r.unitPrice), raw: (r) => num(r.unitPrice), numeric: true },
          { label: 'Value (LKR)', get: (r) => money(r.value), raw: (r) => num(r.value), numeric: true },
          { label: 'Status', get: (r) => r.status || 'Complete', badge: true, status: true }
        ],
        rows,
        totalsRow: [
          'TOTAL', '', '', '', '', `${rows.length} lines`,
          totalExpected.toLocaleString(),
          totalReceived.toLocaleString(),
          totalDamaged.toLocaleString(),
          totalAccepted.toLocaleString(),
          '',
          money(totalValue),
          ''
        ],
        chart: chartItems.length > 0
          ? {
              title: 'Value of goods accepted per supplier (LKR)',
              seriesName: 'Accepted value',
              unit: '',
              items: chartItems
            }
          : null,
        summary: [
          { label: 'GRN Lines', value: rows.length, raw: rows.length },
          { label: 'Accepted Qty', value: totalAccepted.toLocaleString(), raw: totalAccepted },
          { label: 'Accepted Value (LKR)', value: money(totalValue), raw: totalValue },
          { label: 'Short Deliveries', value: shortCount, warn: true },
          { label: 'Damaged Lines', value: damagedCount, danger: true }
        ]
      };
    }

    // 3a. PROCUREMENT — PURCHASE ORDERS
    if (activeTab === 'procurement' && view === 'pos') {
      const rows = (data.pos || [])
        .filter((p) => inRange(p.createdAt))
        .filter((p) => status === 'All' || p.status === status)
        .filter((p) => matches(p.poNumber, typeof p.supplier === 'object' ? p.supplier?.name : p.supplier, p.prId?.projectName));

      const totalVal = rows.reduce((s, r) => s + num(r.totalAmount), 0);

      return {
        title: 'Procurement Report - Purchase Orders',
        subtitle: 'Purchase Order Status & Valuation Summary',
        dated: true,
        filters: { status: ['Pending', 'Approved', 'Rejected', 'Sent', 'Delivered', 'Closed', 'Cancelled'] },
        columns: [
          { label: 'PO No.', get: (r) => r.poNumber },
          { label: 'Date', get: (r) => formatDate(r.createdAt) },
          { label: 'Supplier', get: (r) => (typeof r.supplier === 'object' ? r.supplier?.name : r.supplier) || '-' },
          { label: 'Project', get: (r) => r.prId?.projectName || r.prId?.project || '-' },
          { label: 'Items', get: (r) => (r.items || []).map((i) => `${i.materialName} (${i.quantity} ${i.unit})`).join('; ') },
          { label: 'Total (LKR)', get: (r) => money(r.totalAmount), raw: (r) => num(r.totalAmount), numeric: true },
          { label: 'Expected Delivery', get: (r) => (r.expectedDeliveryDate ? formatDate(r.expectedDeliveryDate) : '-') },
          { label: 'Status', get: (r) => r.status, badge: true, status: true }
        ],
        rows,
        totalsRow: ['TOTAL', '', '', '', `${rows.length} POs`, money(totalVal), '', ''],
        summary: [
          { label: 'Purchase Orders', value: rows.length, raw: rows.length },
          { label: 'Total Value (LKR)', value: money(totalVal), raw: totalVal },
          { label: 'Awaiting Approval', value: rows.filter((r) => r.status === 'Pending').length, warn: true },
          { label: 'Delivered', value: rows.filter((r) => r.status === 'Delivered').length }
        ]
      };
    }

    // 3b. PROCUREMENT — PURCHASE REQUESTS
    if (activeTab === 'procurement') {
      const rows = (data.prs || [])
        .map((p) => ({
          ...p,
          _estValue: (p.materials || []).reduce((s, m) => s + num(m.quantity) * num(m.estimatedUnitCost), 0)
        }))
        .filter((p) => inRange(p.createdAt))
        .filter((p) => status === 'All' || p.status === status)
        .filter((p) => matches(p.projectName, p.requestedBy, ...(p.materials || []).map((m) => m.materialName)));

      const totalEst = rows.reduce((s, r) => s + r._estValue, 0);

      return {
        title: 'Procurement Report - Purchase Requests',
        subtitle: 'Requisition Queue & Estimated Spend',
        dated: true,
        filters: { status: ['Pending', 'PO Created', 'Declined'] },
        columns: [
          { label: 'Date', get: (r) => formatDate(r.createdAt) },
          { label: 'Project', get: (r) => r.projectName || r.project },
          { label: 'Requested By', get: (r) => r.requestedBy },
          { label: 'Materials', get: (r) => (r.materials || []).map((m) => `${m.materialName} (${m.quantity} ${m.unit})`).join('; ') },
          { label: 'Est. Value (LKR)', get: (r) => money(r._estValue), raw: (r) => r._estValue, numeric: true },
          { label: 'Urgency', get: (r) => r.urgency || 'Normal' },
          { label: 'Status', get: (r) => r.status, badge: true, status: true }
        ],
        rows,
        totalsRow: ['TOTAL', `${rows.length} PRs`, '', '', money(totalEst), '', ''],
        summary: [
          { label: 'Purchase Requests', value: rows.length, raw: rows.length },
          { label: 'Pending', value: rows.filter((r) => r.status === 'Pending').length, warn: true },
          { label: 'Converted to PO', value: rows.filter((r) => r.status === 'PO Created').length },
          { label: 'Declined', value: rows.filter((r) => r.status === 'Declined').length, danger: true }
        ]
      };
    }

    // 4. MATERIAL USAGE
    if (activeTab === 'usage') {
      const all = data.usage || [];
      const rows = all
        .filter((u) => inRange(u.usageDate))
        .filter((u) => project === 'All' || u.projectName === project)
        .filter((u) => matches(u.materialName, u.minNumber, u.activity, u.recordedBy));

      const totalUsed = rows.reduce((s, r) => s + num(r.actualQty), 0);

      return {
        title: 'Material Usage Report',
        subtitle: 'Site Material Issues & Construction Activity Consumption',
        dated: true,
        projects: Array.from(new Set(all.map((u) => u.projectName))).filter(Boolean).sort(),
        columns: [
          { label: 'MIN No.', get: (r) => r.minNumber || '-' },
          { label: 'Date', get: (r) => formatDate(r.usageDate) },
          { label: 'Project', get: (r) => r.projectName },
          { label: 'Material', get: (r) => r.materialName },
          { label: 'Qty Used', get: (r) => num(r.actualQty), raw: (r) => num(r.actualQty), numeric: true, integer: true },
          { label: 'Unit', get: (r) => r.unit },
          { label: 'Activity / Purpose', get: (r) => r.activity || '-' },
          { label: 'Recorded By', get: (r) => r.recordedBy }
        ],
        rows,
        totalsRow: ['TOTAL', '', `${rows.length} records`, '', totalUsed.toLocaleString(), '', '', ''],
        summary: [
          { label: 'Usage Records', value: rows.length, raw: rows.length },
          { label: 'Total Qty Used', value: totalUsed.toLocaleString(), raw: totalUsed },
          { label: 'Projects', value: new Set(rows.map((r) => r.projectName)).size },
          { label: 'Materials Used', value: new Set(rows.map((r) => r.materialName)).size }
        ]
      };
    }

    // 5. BOM VS ACTUAL
    if (activeTab === 'bom') {
      const all = data.variance || [];

      const isNotStarted = (r) => {
        if (r.status === 'Not Started') return true;
        return num(r.actualQty) === 0 && (!r.issueCount || r.issueCount === 0);
      };

      const getRowStatus = (r) => {
        if (isNotStarted(r)) return 'Not Started';
        if (r.inBom === false || r.status === 'Unplanned') return 'Unplanned';
        const diff = num(r.actualQty) - num(r.plannedQty);
        if (diff > 0 || r.status === 'Overused') return 'Overused';
        if (diff === 0 || r.status === 'On Plan') return 'On Plan';
        return 'Within Plan';
      };

      const rows = all
        .filter((v) => project === 'All' || v.projectName === project)
        .filter((v) => status === 'All' || getRowStatus(v) === status)
        .filter((v) => matches(v.materialName, v.projectName));

      const notStartedCount = rows.filter((r) => getRowStatus(r) === 'Not Started').length;
      const withinPlanCount = rows.filter((r) => getRowStatus(r) === 'Within Plan').length;
      const onPlanCount = rows.filter((r) => getRowStatus(r) === 'On Plan').length;
      const overusedCount = rows.filter((r) => getRowStatus(r) === 'Overused').length;
      const unplannedCount = rows.filter((r) => getRowStatus(r) === 'Unplanned').length;
      const totalPlanned = rows.reduce((s, r) => s + num(r.plannedQty), 0);
      const totalActual = rows.reduce((s, r) => s + num(r.actualQty), 0);
      const totalOveruseQty = rows.reduce((s, r) => s + (isNotStarted(r) ? 0 : Math.max(num(r.actualQty) - num(r.plannedQty), 0)), 0);
      const totalOveruseCost = rows.reduce((s, r) => s + num(r.wastageCost), 0);

      // Top 8 highest % of BOM plan used (for lines with plannedQty > 0)
      const bomChartItems = rows
        .filter((r) => num(r.plannedQty) > 0 && !isNotStarted(r))
        .map((r) => {
          const pctUsed = Number(((num(r.actualQty) / num(r.plannedQty)) * 100).toFixed(1));
          return {
            label: project === 'All' ? `${r.materialName} (${(r.projectName || '').slice(0, 12)})` : r.materialName,
            value: pctUsed,
            danger: pctUsed > 100,
            warn: pctUsed >= 90 && pctUsed <= 100
          };
        })
        .sort((a, b) => b.value - a.value)
        .slice(0, 8);

      const summary = [
        { label: 'BOM Lines', value: rows.length, raw: rows.length },
        { label: 'Not Started', value: notStartedCount },
        { label: 'Within Plan', value: withinPlanCount }
      ];
      if (onPlanCount > 0) summary.push({ label: 'On Plan', value: onPlanCount });
      summary.push({ label: 'Overused Lines', value: overusedCount, danger: true });
      if (unplannedCount > 0) summary.push({ label: 'Unplanned', value: unplannedCount, warn: true });
      summary.push({ label: 'Overuse Cost (LKR)', value: money(totalOveruseCost), raw: totalOveruseCost, danger: true });

      return {
        title: 'BOM vs Actual Report',
        subtitle: 'Approved BOM Plan Comparison, Consumption Variance & Wastage Cost',
        projects: Array.from(new Set(all.map((v) => v.projectName))).filter(Boolean).sort(),
        filters: { status: ['Not Started', 'Within Plan', 'On Plan', 'Overused', 'Unplanned'] },
        columns: [
          { label: 'Project', get: (r) => r.projectName },
          { label: 'Material', get: (r) => r.materialName },
          { label: 'Unit', get: (r) => r.unit },
          { label: 'Planned (BOM)', get: (r) => num(r.plannedQty), raw: (r) => num(r.plannedQty), numeric: true, integer: true },
          { label: 'Actual', get: (r) => num(r.actualQty), raw: (r) => num(r.actualQty), numeric: true, integer: true },
          {
            label: 'Variance',
            get: (r) => {
              if (isNotStarted(r)) return '—';
              const diff = num(r.actualQty) - num(r.plannedQty);
              return `${diff > 0 ? '+' : ''}${num(diff)}`;
            },
            raw: (r) => (isNotStarted(r) ? 0 : num(r.actualQty) - num(r.plannedQty)),
            numeric: true,
            integer: true
          },
          {
            label: 'Variance %',
            get: (r) => {
              if (isNotStarted(r)) return '—';
              const actual = num(r.actualQty);
              const planned = num(r.plannedQty);
              let pct = 0;
              if (planned > 0) pct = ((actual - planned) / planned) * 100;
              else if (actual > 0) pct = 100;
              const rounded = Number(pct.toFixed(2));
              return `${rounded > 0 ? '+' : ''}${rounded}%`;
            },
            raw: (r) => {
              if (isNotStarted(r)) return 0;
              const actual = num(r.actualQty);
              const planned = num(r.plannedQty);
              if (planned > 0) return Number((((actual - planned) / planned) * 100).toFixed(2));
              return actual > 0 ? 100 : 0;
            },
            numeric: true
          },
          {
            label: 'Overuse Qty',
            get: (r) => (isNotStarted(r) ? '—' : num(Math.max(num(r.actualQty) - num(r.plannedQty), 0))),
            raw: (r) => (isNotStarted(r) ? 0 : Math.max(num(r.actualQty) - num(r.plannedQty), 0)),
            numeric: true,
            integer: true
          },
          {
            label: 'Overuse Cost (LKR)',
            get: (r) => {
              if (isNotStarted(r)) return '—';
              const diff = num(r.actualQty) - num(r.plannedQty);
              const isOverusedLine = diff > 0 || getRowStatus(r) === 'Overused';
              if (isOverusedLine) {
                const cost = num(r.wastageCost);
                const unitPrice = num(r.unitCost);
                if (cost === 0 || unitPrice === 0) return 'Price missing';
                return money(cost);
              }
              return money(0);
            },
            raw: (r) => (isNotStarted(r) ? 0 : num(r.wastageCost)),
            numeric: true
          },
          { label: 'Status', get: (r) => getRowStatus(r), badge: true, status: true }
        ],
        rows,
        totalsRow: [
          'TOTAL', `${rows.length} lines`, '',
          totalPlanned.toLocaleString(),
          totalActual.toLocaleString(),
          '', '',
          totalOveruseQty.toLocaleString(),
          money(totalOveruseCost),
          ''
        ],
        chart: bomChartItems.length > 0
          ? {
              title: 'Top 8 Highest % of BOM Plan Used',
              subtitle: 'Actual consumption relative to approved BOM planned quantity (100% = BOM plan)',
              unit: '%',
              items: bomChartItems,
              referenceLine: { value: 100, label: '100% BOM Plan', color: [220, 38, 38] }
            }
          : null,
        summary
      };
    }

    // 6. PAYMENT
    const paymentByInvoice = {};
    (data.payments || []).forEach((p) => {
      const id = p.invoice?._id || p.invoice;
      if (id) paymentByInvoice[id] = p;
    });
    const rows = (data.invoices || [])
      .filter((i) => inRange(i.invoiceDate))
      .filter((i) => status === 'All' || i.status === status)
      .filter((i) => matches(i.invoiceNumber, i.po?.poNumber, i.supplier?.name))
      .map((i) => ({ ...i, _payment: paymentByInvoice[i._id] }));

    const totalInvoiced = rows.reduce((s, r) => s + num(r.amount), 0);
    const totalPaid = rows.filter((r) => r.status === 'Paid').reduce((s, r) => s + num(r.amount), 0);
    const totalOutstanding = rows
      .filter((r) => ['Pending Approval', 'Approved'].includes(r.status))
      .reduce((s, r) => s + num(r.amount), 0);

    return {
      title: 'Payment Report',
      subtitle: 'Supplier Invoices, Due Dates, Settlements & Payment References',
      dated: true,
      filters: { status: ['Pending Approval', 'Approved', 'Paid', 'Rejected'] },
      columns: [
        { label: 'Invoice No.', get: (r) => r.invoiceNumber },
        { label: 'PO No.', get: (r) => r.po?.poNumber || '-' },
        { label: 'GRN No.', get: (r) => r.grn?.grnNumber || '-' },
        { label: 'Supplier', get: (r) => r.supplier?.name || '-' },
        { label: 'Amount (LKR)', get: (r) => money(r.amount), raw: (r) => num(r.amount), numeric: true },
        { label: 'Invoice Date', get: (r) => formatDate(r.invoiceDate) },
        {
          label: 'Due Date',
          get: (r) => {
            const d = r.dueDate || calculateDueDate(r.invoiceDate, r.po?.paymentTerms);
            return d ? formatDate(d) : '-';
          }
        },
        { label: 'Approved By', get: (r) => r.approvedBy || '-' },
        { label: 'Status', get: (r) => r.status, badge: true, status: true },
        { label: 'Paid On', get: (r) => (r.paidAt ? formatDate(r.paidAt) : '-') },
        { label: 'Method', get: (r) => (r.status === 'Paid' ? (r.paymentMethod || 'Stripe') : '-') },
        {
          label: 'Reference',
          get: (r) => (r.status === 'Paid' ? (r._payment?.reference || (r.stripeSessionId ? `..${r.stripeSessionId.slice(-8)}` : '-')) : '-')
        }
      ],
      rows,
      totalsRow: ['TOTAL', '', '', `${rows.length} invoices`, money(totalInvoiced), '', '', '', '', '', '', ''],
      summary: [
        { label: 'Invoices', value: rows.length, raw: rows.length },
        { label: 'Total Invoiced (LKR)', value: money(totalInvoiced), raw: totalInvoiced },
        { label: 'Paid (LKR)', value: money(totalPaid), raw: totalPaid },
        { label: 'Outstanding (LKR)', value: money(totalOutstanding), raw: totalOutstanding, warn: true }
      ]
    };
  }, [activeTab, subView, data, search, project, status, effectiveLocation, lockedLocation, from, to]);

  const fileStem = `ELS_${report.title.replace(/[^A-Za-z]+/g, '_')}_${new Date().toISOString().split('T')[0]}`;
  const filterText = [
    project !== 'All' && `Project: ${project}`,
    effectiveLocation !== 'All' && `Location: ${effectiveLocation === 'SiteStore' ? 'Site Store' : 'Main Store'}`,
    status !== 'All' && `${report.statusLabel || 'Status'}: ${status}`,
    from && `From: ${from}`,
    to && `To: ${to}`,
    search && `Search: "${search}"`
  ].filter(Boolean).join('  |  ');

  const exportableReport = useMemo(
    () => ({ ...report, filterText }),
    [report, filterText]
  );

  const exportPDF = async () => {
    try {
      await exportReportPdf(exportableReport, `${fileStem}.pdf`);
      toast.success(`PDF Report "${report.title}" generated and downloaded`);
    } catch (err) {
      toast.error(err?.message || 'Failed to generate PDF report');
    }
  };

  const exportExcel = () => {
    try {
      exportReportExcel(exportableReport, `${fileStem}.xlsx`);
      toast.success(`Excel Spreadsheet "${report.title}" generated and downloaded`);
    } catch (err) {
      toast.error(err?.message || 'Failed to generate Excel spreadsheet');
    }
  };

  const subViews = activeTabConfig?.subViews?.length > 0 ? activeTabConfig.subViews : null;
  const statusOptions = report.filters?.status;
  const locationOptions = lockedLocation ? null : report.filters?.location;

  const reportPagination = usePagination(
    report.rows,
    10,
    [activeTab, subView[activeTab], search, project, status, effectiveLocation, from, to],
    { storageKey: `report_${activeTab}_${subView[activeTab] || 'default'}` }
  );

  if (!accessLoaded) {
    return <div style={styles.empty}>Loading accessible reports...</div>;
  }

  if (visibleTabs.length === 0) {
    return (
      <div style={accessError ? styles.error : styles.empty}>
        {accessError || 'No reports are available for your role.'}
      </div>
    );
  }

  return (
    <div>
      <div style={styles.tabBar}>
        {visibleTabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            style={activeTab === t.id ? styles.tabActive : styles.tab}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {subViews && (
        <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
          {subViews.map((v) => (
            <button
              key={v.id}
              onClick={() => {
                setSubView((prev) => ({ ...prev, [activeTab]: v.id }));
                setStatus('All');
              }}
              style={subView[activeTab] === v.id ? styles.pillActive : styles.pill}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}

      {!isAdmin && (
        <div style={styles.summaryGrid}>
          {report.summary.map((s, i) => (
            <div
              key={i}
              style={{
                ...styles.summaryCard,
                borderTop: `4px solid ${s.danger ? '#ef4444' : s.warn ? '#d97706' : '#0d1b4b'}`
              }}
            >
              <div style={{ fontSize: '20px', fontWeight: '700', color: s.danger ? '#ef4444' : s.warn ? '#d97706' : '#0d1b4b' }}>
                {s.value}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {report.chart && report.chart.items && report.chart.items.length > 0 && (
        <div style={styles.chartCard}>
          <div style={{ marginBottom: '10px' }}>
            <h4 style={{ margin: 0, color: '#0d1b4b', fontSize: '14px', fontWeight: '700' }}>
              {report.chart.title}
            </h4>
            {report.chart.subtitle && (
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                {report.chart.subtitle}
              </div>
            )}
          </div>
          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.chart.items} margin={{ top: 12, right: 20, left: 4, bottom: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#334155' }}
                  interval={0}
                  angle={-12}
                  textAnchor="end"
                  height={44}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  unit={report.chart.unit || ''}
                />
                <Tooltip
                  formatter={(value) => [
                    report.chart.unit ? `${value}${report.chart.unit}` : money(value),
                    report.chart.seriesName || report.chart.title
                  ]}
                />
                {report.chart.referenceLine && (
                  <ReferenceLine
                    y={report.chart.referenceLine.value}
                    stroke="#dc2626"
                    strokeDasharray="5 5"
                    strokeWidth={2}
                    label={{
                      value: report.chart.referenceLine.label || `${report.chart.referenceLine.value}${report.chart.unit || ''}`,
                      position: 'insideTopRight',
                      fill: '#dc2626',
                      fontSize: 11,
                      fontWeight: 700
                    }}
                  />
                )}
                <Bar name={report.chart.seriesName || report.chart.title} dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={44}>
                  {report.chart.items.map((entry, idx) => (
                    <Cell
                      key={idx}
                      fill={entry.danger ? '#dc2626' : entry.warn ? '#d97706' : '#1e3a8a'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div style={styles.filterBar}>
        <input
          type="text"
          placeholder="Search..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ ...styles.input, minWidth: '180px', flex: 1 }}
        />
        {report.projects && (
          <select value={project} onChange={(e) => setProject(e.target.value)} style={styles.input}>
            <option value="All">All Projects</option>
            {report.projects.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        )}
        {locationOptions && (
          <select value={location} onChange={(e) => setLocation(e.target.value)} style={styles.input}>
            <option value="All">All Locations</option>
            {locationOptions.map((l) => (
              <option key={l} value={l}>{l === 'SiteStore' ? 'Site Store' : 'Main Store'}</option>
            ))}
          </select>
        )}
        {statusOptions && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={styles.input}>
            <option value="All">All {report.statusLabel ? `${report.statusLabel}s` : 'Statuses'}</option>
            {statusOptions.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        )}
        {report.dated && (
          <>
            <label style={styles.dateLabel}>
              From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={styles.input} />
            </label>
            <label style={styles.dateLabel}>
              To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={styles.input} />
            </label>
          </>
        )}
        <button onClick={() => loadTab(activeTab)} style={styles.ghostBtn}>↻ Refresh</button>
        <button
          onClick={exportPDF}
          disabled={report.rows.length === 0}
          style={{ ...styles.exportBtn, background: '#c62828', opacity: report.rows.length === 0 ? 0.5 : 1 }}
        >
          ⬇ PDF
        </button>
        <button
          onClick={exportExcel}
          disabled={report.rows.length === 0}
          style={{ ...styles.exportBtn, background: '#2e7d32', opacity: report.rows.length === 0 ? 0.5 : 1 }}
        >
          ⬇ Excel
        </button>
      </div>

      {error && <div style={styles.error}>{error}</div>}

      <div style={styles.tableWrap}>
        <div style={styles.tableHeader}>
          <h3 style={{ margin: 0, color: 'white', fontSize: '15px' }}>{report.title}</h3>
          <span style={{ color: '#cbd5e1', fontSize: '12px' }}>
            {report.rows.length} record{report.rows.length === 1 ? '' : 's'}
          </span>
        </div>
        {loading ? (
          <div style={styles.empty}>Loading report...</div>
        ) : report.rows.length === 0 ? (
          <div style={styles.empty}>
            No records match the selected filters.
            <button
              onClick={clearFilters}
              style={{ marginLeft: '12px', padding: '4px 10px', fontSize: '12px', background: '#2563eb', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
            >
              Clear Filters
            </button>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: '#f5f6fa' }}>
                  {report.columns.map((c) => (
                    <th key={c.label} style={{ ...styles.th, textAlign: c.numeric ? 'right' : 'left' }}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {reportPagination.paginatedData.map((r, i) => (
                  <tr key={r._id || `${r.grnId || ''}-${r.materialId || i}`} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                    {report.columns.map((c) => {
                      const value = c.get(r);
                      const colors = c.badge ? (badgeColors[value] || ['#f1f5f9', '#475569']) : null;
                      return (
                        <td key={c.label} style={{ ...styles.td, textAlign: c.numeric ? 'right' : 'left' }}>
                          {colors
                            ? <span style={{ background: colors[0], color: colors[1], padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>{value}</span>
                            : value}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination
              pagination={reportPagination}
              onClearFilters={clearFilters}
            />
          </div>
        )}
      </div>
    </div>
  );
}

const styles = {
  tabBar: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '16px', borderBottom: '2px solid #e2e8f0', paddingBottom: '0' },
  tab: { background: 'transparent', border: 'none', borderBottom: '3px solid transparent', padding: '10px 16px', cursor: 'pointer', fontSize: '13px', fontWeight: '600', color: '#64748b' },
  tabActive: { background: 'transparent', border: 'none', borderBottom: '3px solid #ff9800', padding: '10px 16px', cursor: 'pointer', fontSize: '13px', fontWeight: '700', color: '#0d1b4b' },
  pill: { background: '#f1f5f9', border: '1px solid #e2e8f0', color: '#475569', padding: '6px 14px', borderRadius: '20px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' },
  pillActive: { background: '#0d1b4b', border: '1px solid #0d1b4b', color: 'white', padding: '6px 14px', borderRadius: '20px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' },
  summaryGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '14px', marginBottom: '16px' },
  summaryCard: { background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', textAlign: 'left' },
  chartCard: { background: 'white', borderRadius: '8px', padding: '16px 18px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', marginBottom: '16px' },
  filterBar: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', background: 'white', padding: '12px 14px', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', marginBottom: '16px' },
  input: { padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', outline: 'none', color: '#0f172a', background: 'white' },
  dateLabel: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#475569', fontWeight: '600' },
  ghostBtn: { background: '#f1f5f9', color: '#0d1b4b', border: '1px solid #cbd5e1', padding: '8px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' },
  exportBtn: { color: 'white', border: 'none', padding: '8px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' },
  error: { background: '#ffebee', border: '1px solid #ef5350', color: '#c62828', padding: '10px 16px', borderRadius: '6px', marginBottom: '16px', fontSize: '13px' },
  tableWrap: { background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' },
  tableHeader: { padding: '14px 20px', background: '#0d1b4b', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  th: { padding: '11px 14px', fontSize: '12px', color: '#475569', fontWeight: '700', whiteSpace: 'nowrap' },
  td: { padding: '10px 14px', fontSize: '12.5px', color: '#0f172a' },
  empty: { padding: '32px', textAlign: 'center', color: '#64748b', fontSize: '13px' }
};

export default ReportsCenter;
