import React, { useState, useEffect, useCallback } from 'react';
import SettingsPage from './SettingsPage';
import { Calendar } from 'lucide-react';
import SupplierProfile from '../components/SupplierProfile';
import { formatPhoneInput, isValidPhone, PHONE_PLACEHOLDER } from '../utils/phoneUtils';
import { formatDate, formatFullDate, formatShortDate, formatTime, formatDateTime, formatDateLong } from '../utils/dateUtils';
import DateInput from '../components/DateInput';
import { downloadPaymentReport, downloadPaymentReceipt } from '../services/paymentService';
import { calculateDueDate } from '../utils/invoiceUtils';
import ReportsCenter from './ReportsCenter';
import { API_BASE } from '../config';
import useToastSetter from '../hooks/useToastSetter';
import LoadingButton from '../components/LoadingButton';
import { scrollToElement } from '../utils/scrollToElement';
import useBusyAction from '../hooks/useBusyAction';
import useMaterialCategories from '../hooks/useMaterialCategories';
import Pagination, { usePagination } from '../components/Pagination';
import MaterialsViewButton from '../components/MaterialsViewButton';
import { SHOW_PURCHASE_MANAGER_PAYMENT_KPI } from '../config/featureFlags';
import { useToast } from '../context/ToastContext';

const PurchaseOrderPage = ({ user, onLogout, onUserUpdate, initialPage = 'dashboard' }) => {
  const toast = useToast();

  const getInitialActivePage = () => {
    if (initialPage && initialPage !== 'dashboard') return initialPage;
    try {
      const p = window.location.pathname.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab') || params.get('page');
      if (tab) return tab;
      if (p.includes('/payment')) return 'payment';
      if (p.includes('/report')) return 'reports';
      if (p.includes('/order')) return 'orders';
      if (p.includes('/supplier')) return 'suppliers';
      if (p.includes('/pr') || p.includes('/request')) return 'prs';
      if (p.includes('/setting')) return 'settings';
    } catch (e) {}
    return initialPage || 'dashboard';
  };

  const [activePage, setActivePage] = useState(getInitialActivePage);
  const [grns, setGrns] = useState([]);
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Sync browser back/forward and URL changes
  useEffect(() => {
    const handlePopState = () => {
      const p = window.location.pathname.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab') || params.get('page');
      if (tab) {
        setActivePage(tab);
      } else if (p.includes('/payment')) {
        setActivePage('payment');
      } else if (p.includes('/report')) {
        setActivePage('reports');
      } else if (p.includes('/order')) {
        setActivePage('orders');
      } else if (p.includes('/supplier')) {
        setActivePage('suppliers');
      } else if (p.includes('/pr') || p.includes('/request')) {
        setActivePage('prs');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateToPage = (pageId) => {
    setActivePage(pageId);
    setError('');
    setMessage('');
    try {
      let url = '/purchase-orders';
      if (pageId === 'payment') url = '/payment';
      else if (pageId === 'reports') url = '/reports';
      else if (pageId !== 'dashboard') url = `/purchase-orders?tab=${pageId}`;
      window.history.pushState({ page: pageId }, '', url);
    } catch (e) {}
  };
  const [orders, setOrders] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [prNotifications, setPrNotifications] = useState([]);
  const [prUnreadCount, setPrUnreadCount] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pendingPRs, setPendingPRs] = useState([]);
  const [purchaseRequests, setPurchaseRequests] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [message, setMessageState] = useState('');
  const setMessage = useToastSetter(setMessageState, 'auto');
  const [error, setErrorState] = useState('');
  const setError = useToastSetter(setErrorState, 'error');
  const [invoices, setInvoices] = useState([]);
  const [modal, setModal] = useState(null);
  const [modalSearchTerm, setModalSearchTerm] = useState('');
  const [poSearchTerm, setPoSearchTerm] = useState('');
  const [payingInvoiceId, setPayingInvoiceId] = useState(null);
  const [downloadingReport, setDownloadingReport] = useState(false);

  // Offline (Cash / Cheque) payment being recorded against an approved invoice.
  // Today's date in the user's own timezone (toISOString alone gives the UTC date,
  // which is still yesterday in Sri Lanka until 05:30).
  const localToday = () => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().substring(0, 10);
  };
  const emptyManualPay = { method: 'Cash', reference: '', bankName: '', chequeDate: '', paidAt: localToday(), notes: '' };
  const [manualPayInvoice, setManualPayInvoice] = useState(null);
  const [manualPayForm, setManualPayForm] = useState(emptyManualPay);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [manualPayError, setManualPayErrorState] = useState('');
  const setManualPayError = useToastSetter(setManualPayErrorState, 'error');
  // Record Payment problems, shown under the field they belong to: { reference, bankName, chequeDate, paidAt, notes }
  const [manualPayFieldErrors, setManualPayFieldErrors] = useState({});
  const payFieldError = (name) => manualPayFieldErrors[name]
    ? <div style={{ color: '#c62828', fontSize: '11px', fontWeight: '600', margin: '-10px 0 12px' }}>{manualPayFieldErrors[name]}</div>
    : null;
  const [busyAction, withBusy] = useBusyAction();
  // Bring the form into view when it opens further down the page.
  useEffect(() => {
    if (!showForm) return undefined;
    const t = setTimeout(() => scrollToElement('#po-form-section'), 100);
    return () => clearTimeout(t);
  }, [showForm]);
  // Bring the form into view when it opens further down the page.
  useEffect(() => {
    if (!showSupplierForm) return undefined;
    const t = setTimeout(() => scrollToElement('#supplier-form-section'), 100);
    return () => clearTimeout(t);
  }, [showSupplierForm]);

  const handleDownloadReport = async () => {
    try {
      setDownloadingReport(true);
      setError('');
      await downloadPaymentReport();
      setMessage('✅ Payment report downloaded successfully!');
    } catch (err) {
      setError(err.message || 'Failed to download payment report.');
    } finally {
      setDownloadingReport(false);
    }
  };

  // PO Form State
  const [form, setForm] = useState({
    prId: '',
    supplier: '',
    notes: '',
    expectedDeliveryDate: '',
    paymentTerms: '30 Days Credit',
    deliveryAddress: '',
    items: [{ materialName: '', quantity: '', unit: 'bag', unitPrice: '' }]
  });

  const { categories: materialCategoryList } = useMaterialCategories();

  // Supplier Form State
  const [supForm, setSupForm] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: '',
    category: 'Cement & Concrete',
    status: 'Active'
  });

  // Editing Supplier State
  const [editingSupplierId, setEditingSupplierId] = useState(null);
  const [editSupForm, setEditSupForm] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: '',
    category: 'Cement & Concrete',
    status: 'Active'
  });

  // Search Filter for Suppliers
  const [supplierSearch, setSupplierSearch] = useState('');

  // Supplier Profile view state
  const [viewingSupplierId, setViewingSupplierId] = useState(null);

  const filteredOrders = React.useMemo(() => {
    const query = poSearchTerm.trim().toLowerCase();
    if (!query) return orders;
    return orders.filter(po =>
      (po.poNumber || '').toLowerCase().includes(query) ||
      (po.supplier || '').toLowerCase().includes(query) ||
      (po.status || '').toLowerCase().includes(query) ||
      (po.items || []).some(item => (item.materialName || '').toLowerCase().includes(query))
    );
  }, [orders, poSearchTerm]);

  const filteredSuppliers = React.useMemo(() => {
    const query = supplierSearch.trim().toLowerCase();
    const list = !query ? [...suppliers] : suppliers.filter(s =>
      (s.name || '').toLowerCase().includes(query) ||
      (s.supplierId || '').toLowerCase().includes(query) ||
      (s.contactPerson || '').toLowerCase().includes(query) ||
      (s.category || '').toLowerCase().includes(query)
    );
    return list.sort((a, b) => {
      const diff = new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      if (diff !== 0) return diff;
      return String(b._id || '').localeCompare(String(a._id || ''));
    });
  }, [suppliers, supplierSearch]);

  const sortedPurchaseRequests = React.useMemo(() => {
    return [...purchaseRequests].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }, [purchaseRequests]);

  const poPagination = usePagination(filteredOrders, 8, [poSearchTerm]);
  const prPagination = usePagination(sortedPurchaseRequests, 8, [sortedPurchaseRequests.length]);
  const supplierPagination = usePagination(filteredSuppliers, 8, [supplierSearch]);
  const payableItems = React.useMemo(() => {
    const list = invoices.map(inv => {
      const invPoId = inv.po?._id || inv.po;
      const invPoNumber = inv.po?.poNumber;
      const linkedGrn = (grns || []).find(g =>
        (inv.grn?._id || inv.grn) === g._id ||
        (invPoId && (g.poId?._id || g.poId) === invPoId) ||
        (invPoNumber && g.poReference === invPoNumber)
      );
      const isGrnApproved = linkedGrn && (linkedGrn.status === 'Approved' || linkedGrn.status === 'Completed');
      const effectiveStatus = (inv.status !== 'Paid' && isGrnApproved) ? 'Approved' : inv.status;
      return {
        ...inv,
        status: effectiveStatus,
        dueDate: inv.dueDate || calculateDueDate(inv.invoiceDate, inv.po?.paymentTerms),
        grn: inv.grn || linkedGrn,
        isGrnApproved
      };
    });
    // Include approved GRNs that don't already have an invoice record in the list
    (grns || []).filter(g => g.status === 'Approved' || g.status === 'Completed').forEach(g => {
      const alreadyHasInv = list.some(inv =>
        (inv.grn?._id || inv.grn) === g._id ||
        (g.poId && (inv.po?._id || inv.po) === (g.poId?._id || g.poId)) ||
        (g.poReference && inv.po?.poNumber === g.poReference)
      );
      if (!alreadyHasInv) {
        const po = orders.find(o => o._id === (g.poId?._id || g.poId) || o.poNumber === g.poReference);
        list.push({
          _id: `grn-${g._id}`,
          isVirtualFromGRN: true,
          grnDoc: g,
          invoiceNumber: `INV-${g.grnNumber}`,
          po: po || { poNumber: g.poReference || '—', _id: g.poId },
          grn: g,
          supplier: typeof g.supplier === 'object' ? g.supplier : { name: g.supplier, _id: g.supplierId },
          amount: Number(po?.totalAmount) || 0,
          invoiceDate: g.receivedDate || g.createdAt,
          dueDate: calculateDueDate(g.receivedDate || g.createdAt, po?.paymentTerms),
          status: 'Approved',
          approvedBy: 'GRN Approved'
        });
      }
    });
    return list;
  }, [invoices, grns, orders]);

  const invoicesPagination = usePagination(payableItems, 8, [payableItems.length], { storageKey: 'po_invoices' });

  const getHeaders = useCallback(() => {
    const token = JSON.parse(localStorage.getItem('user'))?.token;
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    };
  }, []);

  const hasSession = () => {
    try {
      return !!JSON.parse(localStorage.getItem('user'))?.token;
    } catch {
      return false;
    }
  };

  const fetchData = async () => {
    if (!hasSession()) return;
    setError('');
    try {
      const headers = getHeaders();

      // Fetch POs
      const poRes = await fetch(`${API_BASE}/api/purchase-orders`, { headers });
      const poData = await poRes.json();
      let orderList = poData.success ? poData.data : [];
      setOrders(orderList);

      // Fetch Suppliers
      const supRes = await fetch(`${API_BASE}/api/suppliers`, { headers });
      const supData = await supRes.json();
      let rawSuppliers = supData.success ? supData.data : (Array.isArray(supData) ? supData : []);
      setSuppliers(rawSuppliers);

      // Fetch Pending PRs (not yet converted into a PO)
      const prRes = await fetch(`${API_BASE}/api/purchase-requests?status=Pending`, { headers });
      const prData = await prRes.json();
      if (prData.success) setPendingPRs(prData.data);

      // Fetch ALL PRs (sorted descending by creation date)
      const allPrRes = await fetch(`${API_BASE}/api/purchase-requests`, { headers });
      const allPrData = await allPrRes.json();
      let prList = allPrData.success ? allPrData.data : [];
      prList.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      setPurchaseRequests(prList);

      // Fetch Invoices / Payments
      const invRes = await fetch(`${API_BASE}/api/invoices`, { headers });
      const invData = await invRes.json();
      setInvoices(invData.success ? invData.data : []);

      // Fetch Goods Received Notes (GRNs) for GRN-to-payment workflow
      try {
        const grnRes = await fetch(`${API_BASE}/api/inventory/grn`, { headers });
        const grnData = await grnRes.json();
        setGrns(Array.isArray(grnData) ? grnData : (grnData.data || []));
      } catch (gErr) {
        setGrns([]);
      }

    } catch (err) {
      setError('Could not connect to the backend server.');
      setOrders([]);
      setSuppliers([]);
      setInvoices([]);
      setPurchaseRequests([]);
      setGrns([]);
    }
  };

  const fetchNotifications = async () => {
    if (!hasSession()) return;
    try {
      const token = JSON.parse(localStorage.getItem('user'))?.token;
      const res = await fetch(`${API_BASE}/api/inventory/notifications`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.success) {
        setNotifications(data.data);
      }
    } catch (err) {
      console.error('Error fetching low stock alerts:', err);
    }
  };

  // Fetches PR-submitted / PO-approved / PO-rejected notifications addressed to
  // this Purchase Manager, separate from the low-stock inventory alerts above.
  const fetchPrNotifications = async () => {
    if (!hasSession()) return;
    try {
      const res = await fetch(`${API_BASE}/api/notifications`, { headers: getHeaders() });
      const data = await res.json();
      if (data.success) {
        setPrNotifications(data.data || []);
        setPrUnreadCount((data.data || []).filter(n => !n.isRead).length);
      }
    } catch (err) {
      console.error('Error fetching PR/PO notifications:', err);
    }
  };

  const handleMarkNotificationRead = async (notif) => {
    try {
      await fetch(`${API_BASE}/api/notifications/${notif._id}/read`, {
        method: 'PUT',
        headers: getHeaders()
      });
    } catch (err) {
      console.error('Error marking notification as read:', err);
    }
    setPrNotifications(prev => prev.map(n => n._id === notif._id ? { ...n, isRead: true } : n));
    if (notif.link) {
      const link = (notif.link || '').toLowerCase();
      const type = (notif.type || '').toLowerCase();
      const msg = (notif.message || '').toLowerCase();
      if (link.includes('payment') || type.includes('invoice') || type.includes('payment') || type.includes('grn') || msg.includes('invoice') || msg.includes('payment') || msg.includes('grn')) {
        navigateToPage('payment');
      } else if (link.includes('report') || type.includes('report')) {
        navigateToPage('reports');
      } else if (link.includes('order') || type.includes('po')) {
        navigateToPage('orders');
      } else {
        navigateToPage('prs');
      }
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await fetch(`${API_BASE}/api/notifications/mark-all-read`, {
        method: 'PUT',
        headers: getHeaders()
      });
      setPrNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
      setPrUnreadCount(0);
    } catch (err) {
      console.error('Error marking all notifications read:', err);
    }
  };

  useEffect(() => {
    fetchData();
    fetchNotifications();
    fetchPrNotifications();

    const interval = setInterval(() => {
      fetchData();
      fetchNotifications();
      fetchPrNotifications();
    }, 30000);

    return () => clearInterval(interval);
  }, []);

  // Real-time synchronization via Server-Sent Events (SSE)
  useEffect(() => {
    if (!hasSession()) return undefined;

    const token = JSON.parse(localStorage.getItem('user'))?.token;
    if (!token) return undefined;

    const sseUrl = `${API_BASE}/api/realtime/events?token=${encodeURIComponent(token)}`;
    let eventSource = null;
    let reconnectTimer = null;

    const connectSSE = () => {
      try {
        eventSource = new EventSource(sseUrl);

        eventSource.addEventListener('PR_CREATED', (e) => {
          try {
            const data = JSON.parse(e.data);
            const alertMsg = data.message || `New Purchase Request submitted for ${data.pr?.projectName || 'Project'}`;

            // 1. Popup / toast alert for Purchase Manager
            if (toast?.notify) {
              toast.notify(alertMsg, 'New Purchase Request 📋');
            } else if (toast?.info) {
              toast.info(alertMsg);
            }
            setMessage(`🔔 ${alertMsg}`);

            // 2. Increment bell unread badge count & update notifications
            setPrUnreadCount(prev => prev + 1);
            if (data.notification) {
              setPrNotifications(prev => [data.notification, ...prev.filter(n => n._id !== data.notification._id)]);
            }

            // 3. Immediately prepend new PR to table sorted by createdAt descending
            if (data.pr) {
              setPurchaseRequests(prev => {
                const filtered = prev.filter(p => p._id !== data.pr._id);
                return [data.pr, ...filtered].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
              });
              setPendingPRs(prev => {
                if (prev.some(p => p._id === data.pr._id)) return prev;
                return [data.pr, ...prev];
              });
            }

            // 4. Live recalculation / re-fetch of KPI cards (Total, Pending, Sent, Delivered POs)
            fetchData();
            fetchPrNotifications();
          } catch (err) {
            console.error('Error handling PR_CREATED event:', err);
          }
        });

        eventSource.addEventListener('PR_STATUS_CHANGED', (e) => {
          try {
            const data = JSON.parse(e.data);
            if (data.prId) {
              setPurchaseRequests(prev => prev.map(p => p._id === data.prId ? { ...p, status: data.status } : p));
              setPendingPRs(prev => data.status === 'Pending' ? prev : prev.filter(p => p._id !== data.prId));
            }
            // Automatically re-fetch and recalculate KPI metrics
            fetchData();
          } catch (err) {
            console.error('Error handling PR_STATUS_CHANGED event:', err);
          }
        });

        eventSource.addEventListener('PO_CREATED', () => {
          // Re-fetch orders to update KPI metrics in real time
          fetchData();
          fetchPrNotifications();
        });

        eventSource.addEventListener('PO_STATUS_CHANGED', () => {
          // Re-fetch orders to recalculate KPI cards in real time
          fetchData();
          fetchPrNotifications();
        });

        eventSource.onerror = () => {
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          if (!reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              connectSSE();
            }, 5000);
          }
        };
      } catch (err) {
        console.warn('Failed to establish real-time SSE connection:', err);
      }
    };

    connectSSE();

    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (eventSource) eventSource.close();
    };
  }, [toast]);

  const handlePayInvoice = async (invoiceId, invObj = null) => {
    if (!hasSession()) return;
    setError(''); setMessage('');
    setPayingInvoiceId(invoiceId);
    try {
      const payload = {};
      if (invoiceId && !String(invoiceId).startsWith('grn-')) {
        payload.invoiceId = invoiceId;
      }
      if (invObj?.grn?._id || invObj?.grnDoc?._id) {
        payload.grnId = invObj.grn?._id || invObj.grnDoc?._id;
      }
      if (invObj?.po?._id || invObj?.po) {
        payload.purchaseOrderId = invObj.po?._id || invObj.po;
      }
      if (!payload.invoiceId && !payload.grnId && !payload.purchaseOrderId) {
        payload.invoiceId = invoiceId;
      }

      const res = await fetch(`${API_BASE}/api/payments/create-checkout-session`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        if (data.url) {
          window.location.href = data.url;
        } else {
          setMessage(`✅ ${data.message || 'Payment successfully processed!'}`);
          setPayingInvoiceId(null);
          fetchData();
        }
      } else {
        setError(data.message || 'Failed to start Stripe checkout.');
        setPayingInvoiceId(null);
      }
    } catch (err) {
      setError('Could not connect to the payment server.');
      setPayingInvoiceId(null);
    }
  };

  const openManualPay = (invoice) => {
    setManualPayInvoice(invoice);
    setManualPayForm(emptyManualPay);
    setManualPayError('');
    setManualPayFieldErrors({});
  };

  // Records a Cash / Cheque payment for a Director-approved invoice.
  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!manualPayInvoice) return;
    setManualPayError('');

    // Same rules the server applies, checked here so each problem shows under its field.
    const errors = {};
    const ref = (manualPayForm.reference || '').trim();
    const toLocalDay = (value) => {
      const d = new Date(value);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      return d.toISOString().substring(0, 10);
    };
    if (!['Cash', 'Cheque'].includes(manualPayForm.method)) {
      errors.method = 'Please select a payment method (Cash or Cheque).';
    }
    if (!manualPayForm.paidAt) {
      errors.paidAt = 'Payment date is required.';
    } else if (manualPayForm.paidAt > localToday()) {
      errors.paidAt = 'Payment date cannot be in the future.';
    } else if (manualPayInvoice.invoiceDate && manualPayForm.paidAt < toLocalDay(manualPayInvoice.invoiceDate)) {
      errors.paidAt = `Payment date cannot be earlier than the invoice date (${toLocalDay(manualPayInvoice.invoiceDate)}).`;
    }
    if (manualPayForm.method === 'Cash') {
      if (ref.length > 50) errors.reference = 'Voucher / Receipt No. cannot exceed 50 characters.';
      else if (ref && !/^[a-zA-Z0-9\-_/]+$/.test(ref)) errors.reference = 'Only letters, numbers, -, _ and / are allowed.';
    } else {
      if (!ref) errors.reference = 'Cheque number is required.';
      else if (!/^\d{6}$/.test(ref)) errors.reference = 'Cheque number must be exactly 6 digits (e.g. 004512).';
      if (!(manualPayForm.bankName || '').trim()) errors.bankName = 'Bank name is required.';
      if (!manualPayForm.chequeDate) errors.chequeDate = 'Cheque date is required.';
    }
    if ((manualPayForm.notes || '').trim().length > 500) errors.notes = 'Notes cannot exceed 500 characters.';
    setManualPayFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setRecordingPayment(true);
    try {
      const res = await fetch(`${API_BASE}/api/payments/record`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          invoiceId: manualPayInvoice._id && !String(manualPayInvoice._id).startsWith('grn-') ? manualPayInvoice._id : undefined,
          invoiceNo: manualPayInvoice.invoiceNumber,
          grnId: manualPayInvoice.grn?._id || manualPayInvoice.grnDoc?._id,
          purchaseOrderId: manualPayInvoice.po?._id || manualPayInvoice.po,
          paymentMethod: manualPayForm.method,
          method: manualPayForm.method,
          voucherNo: (manualPayForm.reference || '').trim(),
          paymentDate: manualPayForm.paidAt,
          ...manualPayForm
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage(`✅ ${data.message}`);
        setError('');
        setManualPayInvoice(null);
        fetchData();
      } else {
        setManualPayError(data.message || 'Failed to record the payment.');
      }
    } catch (err) {
      setManualPayError('Could not connect to the payment server.');
    } finally {
      setRecordingPayment(false);
    }
  };

  const handleDownloadReceipt = async (invoice) => {
    setError('');
    try {
      await downloadPaymentReceipt(invoice.po?._id || invoice.po);
    } catch (err) {
      setError(err.message || 'Failed to download the payment receipt.');
    }
  };

  const handlePrSelectChange = (prId) => {
    const selected = pendingPRs.find(pr => pr._id === prId);
    if (selected && selected.materials) {
      const items = selected.materials.map(m => ({
        materialName: m.materialName || m.name,
        quantity: m.quantity,
        unit: m.unit || 'bag',
        unitPrice: m.estimatedUnitCost ?? ''
      }));
      setForm({ ...form, prId, items });
    } else {
      setForm({ ...form, prId, items: [{ materialName: '', quantity: '', unit: 'bag', unitPrice: '' }] });
    }
  };

  const removeItem = (i) => setForm({ ...form, items: form.items.filter((_, idx) => idx !== i) });
  const updateItem = (index, field, value) => {
    const updated = [...form.items];
    updated[index][field] = value;
    setForm({ ...form, items: updated });
  };

  // When a PO is raised from a Purchase Request, lines can be unticked to leave them out.
  const selectedPoItems = () => form.items.filter(item => item.selected !== false);
  const calcTotal = () => selectedPoItems().reduce((sum, item) => sum + (parseFloat(item.quantity) || 0) * (parseFloat(item.unitPrice) || 0), 0);

  const handlePOSubmit = async (e) => {
    e.preventDefault();
    setError(''); setMessage('');
    const items = selectedPoItems().map(({ selected, ...rest }) => rest);
    if (items.length === 0) {
      setError('Please select at least one item.');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/purchase-orders`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ ...form, items, totalAmount: calcTotal() })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage(`✅ Purchase Order ${data.data?.poNumber || ''} created successfully!`);
        setShowForm(false);
        setForm({
          prId: '',
          supplier: '',
          notes: '',
          expectedDeliveryDate: '',
          paymentTerms: '30 Days Credit',
          deliveryAddress: '',
          items: [{ materialName: '', quantity: '', unit: 'bag', unitPrice: '' }]
        });
        fetchData();
      } else {
        setError(data.message || 'Failed to create PO.');
      }
    } catch {
      setError('Connection failed. The Purchase Order was not saved.');
    }
  };

  const handleUpdateStatus = async (id, status) => {
    setError(''); setMessage('');
    try {
      const res = await fetch(`${API_BASE}/api/purchase-orders/${id}/status`, {
        method: 'PUT',
        headers: getHeaders(),
        body: JSON.stringify({ status })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage(`✅ PO status updated to ${status}!`);
        fetchData();
      } else {
        setError(data.message || 'Failed to update status.');
      }
    } catch {
      setError('Connection failed. The PO status was not updated.');
    }
  };

  // Statuses the Purchase Manager can move a PO to (mirrors the backend rules):
  // cancel before delivery, close once delivered. Delivered itself is only set by the GRN.
  const getPoStatusOptions = (current) => {
    const options = [current];
    if (['Pending', 'Approved', 'Sent'].includes(current)) options.push('Cancelled');
    if (current === 'Delivered') options.push('Closed');
    return options;
  };

  // Payment state of a PO, derived from its supplier invoices and approved GRN so it matches the Payment Portal.
  const getPoPaymentState = (po) => {
    const poInvoices = invoices.filter(inv => (inv.po?._id || inv.po) === po._id && inv.status !== 'Rejected');
    const isGrnApproved = (grns || []).some(g =>
      (g.status === 'Approved' || g.status === 'Completed') &&
      ((g.poId?._id || g.poId) === po._id || g.poReference === po.poNumber)
    );
    const poGrn = (grns || []).find(g =>
      ((g.poId?._id || g.poId) === po._id || g.poReference === po.poNumber) &&
      (g.status === 'Approved' || g.status === 'Completed')
    ) || (grns || []).find(g => (g.poId?._id || g.poId) === po._id || g.poReference === po.poNumber);

    if (poInvoices.some(inv => inv.status === 'Paid') || po.paymentStatus === 'paid') {
      return { label: '✓ Paid', bg: '#dcfce7', color: '#15803d', status: 'paid', invoice: poInvoices.find(i => i.status === 'Paid') };
    }
    if (poInvoices.some(inv => inv.status === 'Approved') || isGrnApproved) {
      const approvedInv = poInvoices.find(inv => inv.status === 'Approved') || poInvoices[0];
      return {
        label: isGrnApproved ? '💳 GRN Approved (Pay)' : '💳 Ready to pay',
        bg: '#ede9fe',
        color: '#5b21b6',
        ready: true,
        grnApproved: isGrnApproved,
        grn: poGrn,
        invoice: approvedInv
      };
    }
    if (poInvoices.some(inv => inv.status === 'Pending Approval')) {
      return { label: 'Awaiting Director', bg: '#dbeafe', color: '#1d4ed8', invoice: poInvoices[0] };
    }
    return { label: 'No invoice', bg: '#f1f5f9', color: '#475569' };
  };

  const handleInitiatePaymentForPO = (po) => {
    const payState = getPoPaymentState(po);
    const poInvoices = invoices.filter(inv => (inv.po?._id || inv.po) === po._id && inv.status !== 'Rejected');
    let targetInv = poInvoices.find(inv => inv.status === 'Approved') || poInvoices[0];
    const poGrn = (grns || []).find(g =>
      ((g.poId?._id || g.poId) === po._id || g.poReference === po.poNumber) &&
      (g.status === 'Approved' || g.status === 'Completed')
    ) || (grns || []).find(g => (g.poId?._id || g.poId) === po._id || g.poReference === po.poNumber);

    if (targetInv && payState.grnApproved) {
      targetInv = { ...targetInv, status: 'Approved', grn: targetInv.grn || poGrn };
    }

    if (!targetInv && (payState.grnApproved || poGrn?.status === 'Approved')) {
      targetInv = {
        _id: `grn-${poGrn?._id || po._id}`,
        isVirtualFromGRN: true,
        invoiceNumber: `INV-${poGrn ? poGrn.grnNumber : po.poNumber}`,
        po: po,
        grn: poGrn,
        supplier: typeof po.supplier === 'object' ? po.supplier : { name: po.supplier, _id: po.supplierId },
        amount: Number(po.totalAmount) || 0,
        status: 'Approved',
        approvedBy: 'GRN Approved'
      };
    }

    if (targetInv) {
      openManualPay(targetInv);
    } else {
      navigateToPage('payment');
    }
  };

  const handleConvertToPO = (pr) => {
    setForm({
      prId: pr._id,
      supplier: '',
      notes: pr.notes || `Derived from PR for project ${pr.projectName}`,
      expectedDeliveryDate: '',
      paymentTerms: '30 Days Credit',
      deliveryAddress: '',
      items: pr.materials.map(m => ({
        materialName: m.materialName,
        quantity: m.quantity,
        unit: m.unit || 'bags',
        unitPrice: m.estimatedUnitCost ?? '' // prefilled from the approved BOM's cost estimate
      }))
    });
    setShowForm(true);
    setActivePage('orders');
  };

  const handleSendToSupplier = async (id, poNumber, supplierName) => {
    setError(''); setMessage('');
    try {
      const res = await fetch(`${API_BASE}/api/purchase-orders/${id}/send`, {
        method: 'PUT',
        headers: getHeaders()
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage(`✅ ${poNumber} emailed to ${supplierName} successfully!`);
        fetchData();
      } else {
        setError(data.message || 'Failed to send PO.');
      }
    } catch {
      setError(`Connection failed. ${poNumber} was not sent.`);
    }
  };

  const handleSupplierSubmit = async (e) => {
    e.preventDefault();
    setError(''); setMessage('');
    if (!isValidPhone(supForm.phone)) {
      setError(`Phone number must be a 10-digit number, e.g. ${PHONE_PLACEHOLDER}.`);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/suppliers/add`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(supForm)
      });
      const data = await res.json();
      if (res.ok) {
        setMessage('✅ Supplier added successfully!');
        supplierPagination.setCurrentPage(1);
        setShowSupplierForm(false);
        setSupForm({ name: '', contactPerson: '', phone: '', email: '', address: '', category: 'Cement & Concrete', status: 'Active' });
        fetchData();
      } else {
        setError(data.message || 'Failed to add supplier.');
      }
    } catch {
      setError('Connection failed.');
    }
  };

  const handleSupplierDeactivate = async (id) => {
    if (!window.confirm('Are you sure you want to deactivate this supplier?')) return;
    setError(''); setMessage('');
    try {
      const res = await fetch(`${API_BASE}/api/suppliers/${id}/deactivate`, {
        method: 'PUT',
        headers: getHeaders()
      });
      if (res.ok) {
        setMessage('✅ Supplier deactivated successfully!');
        fetchData();
      } else {
        setError('Failed to deactivate supplier.');
      }
    } catch {
      setError('Connection failed. The supplier was not deactivated.');
    }
  };

  const handleSupplierEditClick = (s) => {
    setEditingSupplierId(s._id);
    setEditSupForm({
      name: s.name,
      contactPerson: s.contactPerson || '',
      phone: s.phone,
      email: s.email || '',
      address: s.address || '',
      status: s.status
    });
  };

  const handleSupplierEditSave = async (e, id) => {
    e.preventDefault();
    setError(''); setMessage('');
    if (!isValidPhone(editSupForm.phone)) {
      setError(`Phone number must be a 10-digit number, e.g. ${PHONE_PLACEHOLDER}.`);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/suppliers/${id}`, {
        method: 'PUT',
        headers: getHeaders(),
        body: JSON.stringify(editSupForm)
      });
      if (res.ok) {
        setMessage('✅ Supplier updated successfully!');
        setEditingSupplierId(null);
        fetchData();
      } else {
        setError('Failed to update supplier.');
      }
    } catch {
      setError('Connection failed.');
    }
  };

  // Stats Calculations
  const stats = [
    { label: 'Total POs', value: orders.length, color: '#1565c0', type: 'total-pos' },
    { label: 'Pending POs', value: orders.filter(o => o.status === 'Pending').length, color: '#0d1b4b', type: 'pending-pos' },
    { label: 'Sent POs', value: orders.filter(o => o.status === 'Sent').length, color: '#1565c0', type: 'sent-pos' },
    { label: 'Delivered POs', value: orders.filter(o => o.status === 'Delivered').length, color: '#2e7d32', type: 'delivered-pos' },
  ];

  const supplierStats = [
    { label: 'Total Suppliers', value: suppliers.length, color: '#1565c0' },
    { label: 'Active Suppliers', value: suppliers.filter(s => s.status === 'Active').length, color: '#2e7d32' },
    { label: 'Inactive Suppliers', value: suppliers.filter(s => s.status === 'Inactive').length, color: '#c62828' },
  ];

  const now = new Date();
  const totalInvoiceSum = invoices.reduce((acc, i) => acc + (Number(i.amount) || 0), 0);
  const paidInvoiceSum = invoices.filter(i => i.status === 'Paid').reduce((acc, i) => acc + (Number(i.amount) || 0), 0);
  const outstandingInvoiceSum = invoices.filter(i => i.status !== 'Paid').reduce((acc, i) => acc + (Number(i.amount) || 0), 0);
  const overdueCount = invoices.filter(i => i.status !== 'Paid' && i.dueDate && new Date(i.dueDate) < now).length;

  const paymentStats = [
    { label: 'Total Invoices', value: invoices.length, color: '#1565c0' },
    { label: 'Total Amount', value: `LKR ${totalInvoiceSum.toLocaleString()}`, color: '#0d1b4b' },
    { label: 'Total Paid Amount', value: `LKR ${paidInvoiceSum.toLocaleString()}`, color: '#2e7d32' },
    { label: 'Outstanding Amount', value: `LKR ${outstandingInvoiceSum.toLocaleString()}`, color: '#d97706' },
    { label: 'Overdue Invoices', value: overdueCount, color: overdueCount > 0 ? '#ef4444' : '#64748b' }
  ];

  const renderPOStatsModal = () => {
    if (!modal) return null;

    let title = '';
    let tableHeaders = [];
    let tableRows = [];
    
    const query = modalSearchTerm.toLowerCase();

    if (modal === 'total-pos') {
      title = 'Total Purchase Orders';
      tableHeaders = ['PO Number', 'Supplier', 'Items Description', 'Total (LKR)', 'Status', 'Date'];
      
      const filtered = orders.filter(o => 
        (o.poNumber || '').toLowerCase().includes(query) ||
        (o.supplier || '').toLowerCase().includes(query)
      );

      tableRows = filtered.map((po, idx) => (
        <tr key={po._id || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
          <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px', fontWeight: '500' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
            {po.items?.map((item, idx) => (
              <div key={idx}>{item.materialName} ×{item.quantity} {item.unit} (LKR {item.unitPrice})</div>
            ))}
          </td>
          <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#0d1b4b' }}>
            {po.totalAmount?.toLocaleString()}
          </td>
          <td style={{ padding: '12px 16px' }}>
            <span style={{
              background: po.status === 'Delivered' ? '#e8f5e9' : po.status === 'Sent' ? '#e3f2fd' : '#dbeafe',
              color: po.status === 'Delivered' ? '#2e7d32' : po.status === 'Sent' ? '#1565c0' : '#0d1b4b',
              padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold'
            }}>{po.status}</span>
          </td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{formatDate(po.createdAt)}</td>
        </tr>
      ));
    } else if (modal === 'pending-pos') {
      title = 'Pending Purchase Orders';
      tableHeaders = ['PO Number', 'Supplier', 'Items Description', 'Total (LKR)', 'Date', 'Actions'];
      
      const pendingPOs = orders.filter(o => o.status === 'Pending');
      const filtered = pendingPOs.filter(o => 
        (o.poNumber || '').toLowerCase().includes(query) ||
        (o.supplier || '').toLowerCase().includes(query)
      );

      tableRows = filtered.map((po, idx) => (
        <tr key={po._id || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
          <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px', fontWeight: '500' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
            {po.items?.map((item, idx) => (
              <div key={idx}>{item.materialName} ×{item.quantity} {item.unit}</div>
            ))}
          </td>
          <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#0d1b4b' }}>
            {po.totalAmount?.toLocaleString()}
          </td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{formatDate(po.createdAt)}</td>
          <td style={{ padding: '12px 16px' }}>
            <span style={{ fontSize: '12px', color: '#b45309', fontWeight: '600' }}>Awaiting Director approval</span>
          </td>
        </tr>
      ));
    } else if (modal === 'sent-pos') {
      title = 'Sent Purchase Orders';
      tableHeaders = ['PO Number', 'Supplier', 'Items Description', 'Total (LKR)', 'Sent Date', 'Expected Delivery Date'];
      
      const sentPOs = orders.filter(o => o.status === 'Sent');
      const filtered = sentPOs.filter(o => 
        (o.poNumber || '').toLowerCase().includes(query) ||
        (o.supplier || '').toLowerCase().includes(query)
      );

      tableRows = filtered.map((po, idx) => (
        <tr key={po._id || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
          <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px', fontWeight: '500' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
            {po.items?.map((item, idx) => (
              <div key={idx}>{item.materialName} ×{item.quantity} {item.unit}</div>
            ))}
          </td>
          <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#0d1b4b' }}>
            {po.totalAmount?.toLocaleString()}
          </td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{po.sentAt ? formatDate(po.sentAt) : formatDate(po.createdAt)}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#2563eb', fontWeight: 'bold' }}>{po.expectedDeliveryDate ? formatDate(po.expectedDeliveryDate) : 'N/A'}</td>
        </tr>
      ));
    } else if (modal === 'delivered-pos') {
      title = 'Delivered Purchase Orders';
      tableHeaders = ['PO Number', 'Supplier', 'Items Description', 'Total (LKR)', 'Delivery Date', 'GRN Status / Details'];
      
      const deliveredPOs = orders.filter(o => o.status === 'Delivered');
      const filtered = deliveredPOs.filter(o => 
        (o.poNumber || '').toLowerCase().includes(query) ||
        (o.supplier || '').toLowerCase().includes(query)
      );

      tableRows = filtered.map((po, idx) => (
        <tr key={po._id || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
          <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px', fontWeight: '500' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
            {po.items?.map((item, idx) => (
              <div key={idx}>{item.materialName} ×{item.quantity} {item.unit}</div>
            ))}
          </td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px', fontWeight: '600' }}>{po.totalAmount?.toLocaleString()}</td>
          <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{po.actualDeliveryDate ? formatDate(po.actualDeliveryDate) : 'N/A'}</td>
          <td style={{ padding: '12px 16px', color: '#334155', fontSize: '12px' }}>
            <div>Received Qty: <strong>{po.receivedQty || 'Full'}</strong></div>
            <div style={{ color: po.deliveryCondition === 'Good' ? '#2e7d32' : '#c62828', fontWeight: 'bold' }}>
              Condition: {po.deliveryCondition || 'Good'}
            </div>
          </td>
        </tr>
      ));
    }

    return (
      <div 
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          background: 'rgba(0,0,0,0.5)',
          backdropFilter: 'blur(4px)',
          zIndex: 1200,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center'
        }}
        onClick={() => setModal(null)}
      >
        <div 
          style={{
            background: 'white',
            borderRadius: '12px',
            width: '80%',
            maxWidth: '900px',
            maxHeight: '80vh',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 10px 25px rgba(0,0,0,0.2)'
          }}
          onClick={e => e.stopPropagation()}
        >
          <div style={{ background: '#0d1b4b', padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, color: 'white', fontSize: '18px', fontWeight: 'bold', borderLeft: '4px solid #2563eb', paddingLeft: '10px' }}>{title}</h3>
            <button 
              onClick={() => setModal(null)}
              style={{ background: 'transparent', border: 'none', color: '#2563eb', fontSize: '20px', fontWeight: 'bold', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
          <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', overflowY: 'auto', flex: 1 }}>
            <input 
              placeholder="Search detailed items..." 
              value={modalSearchTerm}
              onChange={e => setModalSearchTerm(e.target.value)}
              style={{ width: '100%', padding: '10px 14px', border: '1px solid #cbd5e1', borderRadius: '8px', fontSize: '14px', marginBottom: '20px', outline: 'none' }}
            />
            <div style={{ overflowX: 'auto', flex: 1 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1' }}>
                    {tableHeaders.map((h, i) => (
                      <th key={i} style={{ padding: '12px 16px', fontSize: '12px', color: '#475569', fontWeight: '700', textTransform: 'uppercase' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tableRows.length === 0 ? (
                    <tr>
                      <td colSpan={tableHeaders.length} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>No matching records found.</td>
                    </tr>
                  ) : tableRows}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // Shared styling for the Create PO form fields/labels/section headers
  const poFieldStyle = { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box', fontSize: '13px', color: '#1e293b' };
  const poLabelStyle = { display: 'block', fontSize: '12px', color: '#666', marginBottom: '6px', fontWeight: '600' };
  const poSectionHeaderStyle = { color: '#0d1b4b', fontSize: '14px', fontWeight: '700', margin: '0 0 14px', textTransform: 'uppercase', letterSpacing: '0.02em' };
  const poItemGridCols = '2fr 0.7fr 0.9fr 1.1fr 1.1fr 36px';

  if (viewingSupplierId) {
    return (
      <SupplierProfile
        supplierId={viewingSupplierId}
        onBack={() => setViewingSupplierId(null)}
        getHeaders={getHeaders}
        canManageQuotations={true}
        user={user}
      />
    );
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh', fontFamily: 'Segoe UI, Arial, sans-serif' }}>
      {/* Sidebar */}
      <div style={{ width: '240px', background: '#0d1b4b', color: 'white', display: 'flex', flexDirection: 'column', position: 'fixed', height: '100vh', zIndex: 100 }}>
        <div style={{ padding: '20px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <img src="/els-logo.png" alt="ELS Logo" style={{ width: '38px', height: '38px', objectFit: 'cover', borderRadius: '50%' }} />
          <div>
            <div style={{ fontSize: '16px', fontWeight: '700', color: '#2563eb' }}>ELS Construction</div>
            <div style={{ fontSize: '11px', color: '#cbd5e1', fontWeight: '500' }}>Workspace</div>
          </div>
        </div>
        <div style={{ padding: '16px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '16px' }}>
            {user?.name?.charAt(0).toUpperCase() || 'P'}
          </div>
          <div>
            <div style={{ fontSize: '13px', fontWeight: '600' }}>{user?.name || 'Purchase Manager'}</div>
            <div style={{ fontSize: '11px', color: '#cbd5e1' }}>Purchase Manager</div>
          </div>
        </div>
        <nav style={{ flex: 1, padding: '8px 0' }}>
          {[
            { id: 'dashboard', label: 'Dashboard', icon: '⊞', href: '/purchase-orders' },
            { id: 'prs', label: 'Purchase Request', icon: '📋', href: '/purchase-orders?tab=prs' },
            { id: 'orders', label: 'Purchase Orders', icon: '📦', href: '/purchase-orders?tab=orders' },
            { id: 'suppliers', label: 'Suppliers Registry', icon: '🏭', href: '/purchase-orders?tab=suppliers' },
            { id: 'payment', label: 'Payment', icon: '💳', href: '/payment' },
            { id: 'reports', label: 'Reports', icon: '📑', href: '/reports' },
            { id: 'settings', label: 'Settings', icon: '⚙️', href: '/purchase-orders?tab=settings' },
          ].map(item => (
            <a
              key={item.id}
              id={`sidebar-nav-${item.id}`}
              href={item.href}
              onClick={(e) => {
                e.preventDefault();
                navigateToPage(item.id);
              }}
              style={{
                padding: '12px 20px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                fontSize: '14px',
                textDecoration: 'none',
                background: activePage === item.id ? 'rgba(37, 99, 235,0.2)' : 'transparent',
                borderLeft: activePage === item.id ? '3px solid #2563eb' : '3px solid transparent',
                color: activePage === item.id ? '#2563eb' : '#ccc',
                transition: 'all 0.2s',
                userSelect: 'none'
              }}
            >
              <span>{item.icon}</span>{item.label}
            </a>
          ))}
        </nav>
        <div onClick={onLogout} style={{ padding: '16px 20px', cursor: 'pointer', borderTop: '1px solid rgba(255,255,255,0.1)', color: '#ef5350', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          🚪 Logout Session
        </div>
      </div>

      {/* Main Content */}
      <div className="dashboard-content" style={{ marginLeft: '240px', flex: 1, background: '#f5f6fa', minHeight: '100vh' }}>
        <div style={{ background: 'white', padding: '16px 24px', borderBottom: '1px solid #e0e0e0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '20px', color: '#0d1b4b' }}>
            {activePage === 'dashboard' && 'Dashboard'}
            {activePage === 'prs' && 'Purchase Request'}
            {activePage === 'orders' && 'Purchase Orders Catalog'}
            {activePage === 'suppliers' && 'Supplier Registry'}
            {activePage === 'payment' && 'Payment Portal'}
            {activePage === 'reports' && 'Reports Center'}
            {activePage === 'settings' && 'User Settings & Preferences'}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            {/* Notification Bell */}
            <div style={{ position: 'relative', cursor: 'pointer', display: 'flex', alignItems: 'center', width: '38px', height: '38px', borderRadius: '50%', border: '1px solid #e2e8f0', justifyContent: 'center', background: '#ffffff' }} onClick={() => setShowNotifications(!showNotifications)}>
              <span className={(unreadCount + prUnreadCount) > 0 ? 'notification-bell-shake' : ''} style={{ fontSize: '18px' }}>🔔</span>
              {(unreadCount + prUnreadCount) > 0 && (
                <span className="notification-badge-vibrate" style={{
                  position: 'absolute',
                  top: '2px',
                  right: '2px',
                  background: '#ef4444',
                  color: 'white',
                  borderRadius: '50%',
                  width: '16px',
                  height: '16px',
                  fontSize: '10px',
                  fontWeight: 'bold',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  {unreadCount + prUnreadCount}
                </span>
              )}
              {showNotifications && (
                <div style={{
                  position: 'absolute',
                  top: '30px',
                  right: '0',
                  background: 'white',
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                  width: '300px',
                  maxHeight: '400px',
                  overflowY: 'auto',
                  zIndex: 1000,
                  cursor: 'default',
                  textAlign: 'left'
                }} onClick={e => e.stopPropagation()}>
                  <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0', fontWeight: 'bold', color: '#0d1b4b', fontSize: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Purchase Request & Order Updates</span>
                    <span onClick={handleMarkAllNotificationsRead} style={{ fontSize: '11px', color: '#2563eb', cursor: 'pointer', fontWeight: '600' }}>Mark all as read</span>
                  </div>
                  {prNotifications.length === 0 ? (
                    <div style={{ padding: '16px', color: '#64748b', fontSize: '13px', textAlign: 'center' }}>
                      No PR/PO updates yet.
                    </div>
                  ) : (
                    prNotifications.map((notif) => {
                      const type = (notif.type || '').toLowerCase();
                      const isApproved = type === 'po_approved';
                      const isRejected = type === 'po_rejected';
                      const isLowStock = type === 'low_stock';
                      const label = isApproved ? 'PO Approved' : isRejected ? 'PO Rejected' : isLowStock ? 'Low Stock' : 'New PR';
                      const color = isApproved ? '#2e7d32' : isRejected ? '#c62828' : isLowStock ? '#b45309' : '#0d1b4b';
                      const bg = isApproved ? '#e8f5e9' : isRejected ? '#ffebee' : isLowStock ? '#fef3c7' : '#dbeafe';
                      return (
                        <div
                          key={notif._id}
                          onClick={() => handleMarkNotificationRead(notif)}
                          style={{
                            padding: '12px 16px',
                            borderBottom: '1px solid #f1f5f9',
                            fontSize: '13px',
                            cursor: 'pointer',
                            background: notif.isRead ? 'white' : '#f8fafc'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', marginBottom: '4px' }}>
                            <span style={{ color: '#0d1b4b', fontWeight: notif.isRead ? '500' : '700' }}>{notif.message}</span>
                            <span style={{ color, background: bg, padding: '2px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: '700', whiteSpace: 'nowrap' }}>
                              {label}
                            </span>
                          </div>
                          <div style={{ color: '#64748b', fontSize: '11px' }}>
                            {formatDate(notif.createdAt)}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0', borderTop: '1px solid #e2e8f0', fontWeight: 'bold', color: '#0d1b4b', fontSize: '14px' }}>
                    Low Stock Alerts
                  </div>
                  {notifications.length === 0 ? (
                    <div style={{ padding: '16px', color: '#64748b', fontSize: '13px', textAlign: 'center' }}>
                      All stock levels are normal.
                    </div>
                  ) : (
                    notifications.map((notif, idx) => (
                      <div key={idx} style={{
                        padding: '12px 16px',
                        borderBottom: idx === notifications.length - 1 ? 'none' : '1px solid #f1f5f9',
                        fontSize: '13px'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: '600', marginBottom: '4px' }}>
                          <span style={{ color: '#0d1b4b' }}>{notif.materialName}</span>
                          <span style={{
                            color: notif.alertLevel === 'Critical' ? '#ef4444' : '#f59e0b',
                            background: notif.alertLevel === 'Critical' ? '#fef2f2' : '#fef3c7',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            fontSize: '10px'
                          }}>
                            {notif.alertLevel}
                          </span>
                        </div>
                        <div style={{ color: '#475569', fontSize: '12px' }}>
                          Qty: <strong>{notif.currentQty}</strong> / Min: {notif.minimumStock}
                        </div>
                        <div style={{ color: '#64748b', fontSize: '11px', marginTop: '2px' }}>
                          📍 {notif.location}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Date display next to notification icon */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#475569', fontWeight: '600', background: '#f8fafc', padding: '6px 14px', borderRadius: '20px', border: '1px solid #e2e8f0' }}>
              <Calendar size={15} style={{ color: '#2563eb' }} />
              <span>{formatFullDate(currentTime)}</span>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              {activePage === 'payment' && (
                <>
                  <button
                    id="btn-header-download-report"
                    onClick={handleDownloadReport}
                    disabled={downloadingReport}
                    style={{ background: '#0d1b4b', color: 'white', border: 'none', padding: '8px 14px', borderRadius: '6px', cursor: downloadingReport ? 'not-allowed' : 'pointer', fontWeight: '600', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    {downloadingReport ? 'Downloading…' : '📄 Payment Report'}
                  </button>
                  <button
                    id="btn-header-goto-reports"
                    onClick={() => navigateToPage('reports')}
                    style={{ background: '#2563eb', color: 'white', border: 'none', padding: '8px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}
                  >
                    📑 Reports Center
                  </button>
                </>
              )}
              {activePage === 'reports' && (
                <button
                  id="btn-header-goto-payment"
                  onClick={() => navigateToPage('payment')}
                  style={{ background: '#2563eb', color: 'white', border: 'none', padding: '8px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}
                >
                  💳 Payment Portal
                </button>
              )}
              {activePage === 'suppliers' && user?.role === 'Admin' && (
                <button onClick={() => setShowSupplierForm(!showSupplierForm)}
                  style={{ background: '#2563eb', color: 'white', border: 'none', padding: '8px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}>
                  {showSupplierForm ? 'Hide Form' : '+ Add Supplier'}
                </button>
              )}
            </div>
          </div>
        </div>

        <div style={{ padding: '24px' }}>
          {error && <div style={{ background: '#ffebee', border: '1px solid #ef5350', color: '#c62828', padding: '10px 16px', borderRadius: '6px', marginBottom: '16px' }}>{error}</div>}
          {message && <div style={{ background: '#e8f5e9', border: '1px solid #4caf50', color: '#2e7d32', padding: '10px 16px', borderRadius: '6px', marginBottom: '16px' }}>{message}</div>}

          {/* Stats Bar */}
          {activePage === 'settings' || activePage === 'reports' ? null : activePage === 'suppliers' ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px', marginBottom: '24px' }}>
              {supplierStats.map((s, i) => (
                <div key={i} style={{ background: 'white', borderRadius: '8px', padding: '20px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', borderTop: `4px solid ${s.color}` }}>
                  <div style={{ fontSize: '28px', fontWeight: '700', color: s.color }}>{s.value}</div>
                  <div style={{ fontSize: '13px', color: '#666', marginTop: '4px' }}>{s.label}</div>
                </div>
              ))}
            </div>
          ) : activePage === 'payment' ? (
            SHOW_PURCHASE_MANAGER_PAYMENT_KPI ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '16px', marginBottom: '24px' }}>
                {paymentStats.map((s, i) => (
                  <div key={i} style={{ background: 'white', borderRadius: '8px', padding: '20px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', borderTop: `4px solid ${s.color}` }}>
                    <div style={{ fontSize: typeof s.value === 'string' && s.value.length > 10 ? '16px' : '24px', fontWeight: '700', color: s.color }}>{s.value}</div>
                    <div style={{ fontSize: '13px', color: '#666', marginTop: '4px' }}>{s.label}</div>
                  </div>
                ))}
              </div>
            ) : null
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px', marginBottom: '24px' }}>
              {stats.map((s, i) => (
                <div
                  key={i}
                  style={{
                    background: 'white',
                    borderRadius: '8px',
                    padding: '20px',
                    boxShadow: '0 1px 4px rgba(0,0,0,0.1)',
                    borderTop: `4px solid ${s.color}`
                  }}
                >
                  <div style={{ fontSize: '28px', fontWeight: '700', color: s.color }}>{s.value}</div>
                  <div style={{ fontSize: '13px', color: '#666', marginTop: '4px' }}>{s.label}</div>
                </div>
              ))}
            </div>
          )}

          {activePage === 'dashboard' && (
            <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #f0f0f0', background: '#0d1b4b' }}>
                <h3 style={{ margin: 0, color: 'white', fontSize: '15px' }}>📦 Recent Purchase Orders</h3>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: '#f5f6fa' }}>
                    {['PO No.', 'Supplier', 'Total (LKR)', 'Date', 'Status'].map(h => (
                      <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', color: '#666', fontWeight: '600' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orders.slice(0, 5).map((po, i) => (
                    <tr key={po._id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                      <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
                      <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '500', color: '#1e293b' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</td>
                      <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#1e293b' }}>{po.totalAmount?.toLocaleString()}</td>
                      <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{formatDate(po.createdAt)}</td>
                      <td style={{ padding: '12px 16px' }}>
                        <span style={{
                          background: po.status === 'Delivered' ? '#e8f5e9' : po.status === 'Sent' ? '#e3f2fd' : '#dbeafe',
                          color: po.status === 'Delivered' ? '#2e7d32' : po.status === 'Sent' ? '#1565c0' : '#0d1b4b',
                          padding: '4px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold'
                        }}>{po.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activePage === 'dashboard' && (
            <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden', marginTop: '24px' }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #f0f0f0', background: '#0d1b4b' }}>
                <h3 style={{ margin: 0, color: 'white', fontSize: '15px' }}>📋 Recent Purchase Requests</h3>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: '#f5f6fa' }}>
                    {['PR No.', 'Project Name', 'Material Details', 'Urgency', 'Date', 'Status'].map(h => (
                      <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', color: '#666', fontWeight: '600' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedPurchaseRequests.slice(0, 5).map((pr, i) => (
                    <tr key={pr._id || i} style={{ borderBottom: '1px solid #f0f0f0' }}>
                      <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{pr.prNumber || `PR-2026-${String(i+1).padStart(3,'0')}`}</td>
                      <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '500', color: '#1e293b' }}>{pr.projectName || (typeof pr.project === 'object' ? (pr.project?.projectName || pr.project?.name) : pr.project) || '—'}</td>
                      <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
                        <MaterialsViewButton
                          items={pr.materials}
                          title={pr.prNumber || `PR-2026-${String(i+1).padStart(3,'0')}`}
                          subtitle={pr.projectName || (typeof pr.project === 'object' ? (pr.project?.projectName || pr.project?.name) : pr.project) || ''}
                          defaultUnit="bags"
                        />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '12px' }}>
                        <span style={{
                          background: pr.urgency === 'Critical' ? '#fee2e2' : pr.urgency === 'Urgent' ? '#fff7ed' : '#e0f2fe',
                          color: pr.urgency === 'Critical' ? '#991b1b' : pr.urgency === 'Urgent' ? '#c2410c' : '#0369a1',
                          padding: '2px 8px', borderRadius: '4px', fontWeight: '600'
                        }}>{pr.urgency}</span>
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{formatDate(pr.createdAt)}</td>
                      <td style={{ padding: '12px 16px' }}>
                        <span style={{
                          background: pr.status === 'PO Created' ? '#e0f2f1' : '#f1f5f9',
                          color: pr.status === 'PO Created' ? '#004d40' : '#475569',
                          padding: '4px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold'
                        }}>{pr.status}</span>
                      </td>
                    </tr>
                  ))}
                  {purchaseRequests.length === 0 && (
                    <tr>
                      <td colSpan="6" style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>No Purchase Requests available.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {activePage === 'prs' && (
            <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #f0f0f0', background: '#0d1b4b' }}>
                <h3 style={{ margin: 0, color: 'white', fontSize: '15px' }}>📋 Main Store Purchase Requests</h3>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: '#f5f6fa' }}>
                    {['PR Number', 'Project Name', 'Material Details', 'Urgency', 'Notes', 'Status', 'Actions'].map(h => (
                      <th key={h} style={{ padding: '12px 16px', textAlign: 'left', fontSize: '12px', color: '#666', fontWeight: '600' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {prPagination.paginatedData.map((pr, i) => (
                    <tr key={pr._id || i} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                      <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{pr.prNumber || `PR-2026-${String(i+1).padStart(3,'0')}`}</td>
                      <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '500', color: '#1e293b' }}>{pr.projectName || (typeof pr.project === 'object' ? (pr.project?.projectName || pr.project?.name) : pr.project) || '—'}</td>
                      <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
                        <MaterialsViewButton
                          items={pr.materials}
                          title={pr.prNumber || `PR-2026-${String(i+1).padStart(3,'0')}`}
                          subtitle={pr.projectName || (typeof pr.project === 'object' ? (pr.project?.projectName || pr.project?.name) : pr.project) || ''}
                          defaultUnit="bags"
                        />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '12px' }}>
                        <span style={{
                          background: pr.urgency === 'Critical' ? '#fee2e2' : pr.urgency === 'Urgent' ? '#fff7ed' : '#e0f2fe',
                          color: pr.urgency === 'Critical' ? '#991b1b' : pr.urgency === 'Urgent' ? '#c2410c' : '#0369a1',
                          padding: '2px 8px', borderRadius: '4px', fontWeight: '600'
                        }}>{pr.urgency}</span>
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '12px', color: '#64748b' }}>{pr.notes || '-'}</td>
                      <td style={{ padding: '12px 16px' }}>
                        <span style={{
                          background: pr.status === 'PO Created' ? '#e0f2f1' : '#f1f5f9',
                          color: pr.status === 'PO Created' ? '#004d40' : '#475569',
                          padding: '4px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold'
                        }}>{pr.status}</span>
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          {pr.status === 'Pending' && (
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <button onClick={() => handleConvertToPO(pr)}
                                style={{ background: '#2563eb', color: 'white', border: 'none', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>
                                Convert to PO
                              </button>
                              <button onClick={async () => {
                                const reason = window.prompt(`Enter reason for declining Purchase Request for ${pr.projectName || (typeof pr.project === 'object' ? (pr.project?.projectName || pr.project?.name) : pr.project) || '—'}:`);
                                if (reason === null) return;
                                try {
                                  const res = await fetch(`${API_BASE}/api/purchase-requests/${pr._id}/status`, {
                                    method: 'PUT',
                                    headers: getHeaders(),
                                    body: JSON.stringify({ status: 'Declined', reason })
                                  });
                                  const data = await res.json();
                                  if (data.success) {
                                    setMessage(`✅ Purchase Request declined.`);
                                    fetchData();
                                  } else {
                                    setError(data.message || 'Failed to decline Purchase Request.');
                                  }
                                } catch (err) {
                                  setError('Failed to decline Purchase Request.');
                                }
                              }}
                                style={{ background: '#ef4444', color: 'white', border: 'none', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>
                                Decline
                              </button>
                            </div>
                          )}
                          {pr.status === 'Declined' && (
                            <span style={{ fontSize: '11px', color: '#ef4444', fontStyle: 'italic', fontWeight: 'bold' }}>Declined ({pr.declineReason || 'No reason'})</span>
                          )}
                          {pr.status === 'PO Created' && (
                            <span style={{ fontSize: '11px', color: '#94a3b8', fontStyle: 'italic' }}>PO already created</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {purchaseRequests.length === 0 && (
                    <tr>
                      <td colSpan="7" style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>No Purchase Requests available from the Main Store.</td>
                    </tr>
                  )}
                </tbody>
              </table>
              <Pagination pagination={prPagination} />
            </div>
          )}

          {activePage === 'orders' && (
            <div>
              <div style={{ background: 'white', borderRadius: '8px', padding: '16px 20px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', marginBottom: '16px' }}>
                <div style={{ position: 'relative', width: '320px' }}>
                  <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', fontSize: '14px' }}>🔍</span>
                  <input
                    type="text"
                    placeholder="Search purchase orders..."
                    value={poSearchTerm}
                    onChange={(e) => setPoSearchTerm(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px 10px 36px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none', boxSizing: 'border-box' }}
                  />
                </div>
                <button onClick={() => setShowForm(!showForm)}
                  style={{ background: '#2563eb', color: 'white', border: 'none', padding: '10px 20px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '14px', boxShadow: '0 2px 6px rgba(37, 99, 235,0.3)', whiteSpace: 'nowrap' }}>
                  {showForm ? 'Hide Form' : '+ Create PO'}
                </button>
              </div>

              {/* Create PO Form */}
              {showForm && (
                <div style={{ background: 'white', borderRadius: '10px', padding: '28px', marginBottom: '24px', boxShadow: '0 2px 10px rgba(0,0,0,0.08)', border: '1px solid #e2e8f0' }}>
                  <h3 style={{ margin: '0 0 4px', color: '#0d1b4b', fontSize: '18px' }}>Create New Purchase Order</h3>
                  <p style={{ margin: '0 0 20px', color: '#94a3b8', fontSize: '12px' }}>Fields marked * are required</p>
                  <form id="po-form-section" onSubmit={withBusy('po', handlePOSubmit)}>

                    {/* Order Details */}
                    <div style={{ paddingBottom: '20px', marginBottom: '20px', borderBottom: '1px solid #f1f5f9' }}>
                      <h4 style={poSectionHeaderStyle}>Order Details</h4>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                        <div>
                          <label style={poLabelStyle}>SELECT PURCHASE REQUEST (PR)</label>
                          <select value={form.prId} onChange={e => handlePrSelectChange(e.target.value)}
                            className="po-field" style={poFieldStyle}>
                            <option value="">-- Create PO without PR (Manual) --</option>
                            {pendingPRs.map(pr => (
                              <option key={pr._id} value={pr._id}>{pr.projectName || pr.project} (Pending PR)</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label style={poLabelStyle}>SELECT SUPPLIER *</label>
                          <select value={form.supplier} onChange={e => setForm({ ...form, supplier: e.target.value })} required
                            className="po-field" style={poFieldStyle}>
                            <option value="">-- Select Supplier --</option>
                            {suppliers.filter(s => s.status === 'Active').map(s => (
                              <option key={s._id} value={s.name}>{s.name} ({s.category})</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Order Items */}
                    <div style={{ paddingBottom: '20px', marginBottom: '20px', borderBottom: '1px solid #f1f5f9' }}>
                      <h4 style={poSectionHeaderStyle}>Order Items Specification</h4>

                      <div style={{ display: 'grid', gridTemplateColumns: form.prId ? '36px ' + poItemGridCols : poItemGridCols, gap: '8px', padding: '0 2px 8px', fontSize: '11px', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.02em' }}>
                        {form.prId && <span style={{ textAlign: 'center' }}>Select</span>}
                        <span>Item</span>
                        <span>Qty</span>
                        <span>Unit</span>
                        <span style={{ textAlign: 'right' }}>Unit Price</span>
                        <span style={{ textAlign: 'right' }}>Line Total</span>
                        <span />
                      </div>

                      {form.items.map((item, index) => {
                        const isSelected = item.selected !== false;
                        const lineTotal = (parseFloat(item.quantity) || 0) * (parseFloat(item.unitPrice) || 0);
                        return (
                          <div key={index} style={{ display: 'grid', gridTemplateColumns: form.prId ? '36px ' + poItemGridCols : poItemGridCols, gap: '8px', marginBottom: '8px', alignItems: 'center', opacity: isSelected ? 1 : 0.45 }}>
                            {form.prId && (
                              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={e => updateItem(index, 'selected', e.target.checked)}
                                  style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#2563eb' }}
                                  title="Include item in PO"
                                />
                              </div>
                            )}
                            <input placeholder="Material Name" value={item.materialName} disabled={!isSelected}
                              onChange={e => updateItem(index, 'materialName', e.target.value)} required={isSelected}
                              className="po-field" style={poFieldStyle} />
                            <input type="number" placeholder="Qty" value={item.quantity} min="0" disabled={!isSelected}
                              onChange={e => updateItem(index, 'quantity', e.target.value)} required={isSelected}
                              className="po-field" style={{ ...poFieldStyle, textAlign: 'right' }} />
                            <select value={item.unit} onChange={e => updateItem(index, 'unit', e.target.value)} disabled={!isSelected}
                              className="po-field" style={poFieldStyle}>
                              {!['kg', 'ton', 'bag', 'bags', 'm3', 'litre', 'piece'].includes(item.unit) && item.unit && (
                                <option value={item.unit}>{item.unit}</option>
                              )}
                              {['kg', 'ton', 'bag', 'bags', 'm3', 'litre', 'piece'].map(u => <option key={u} value={u}>{u}</option>)}
                            </select>
                            <input type="number" placeholder="0.00" value={item.unitPrice} min="0" disabled={!isSelected}
                              onChange={e => updateItem(index, 'unitPrice', e.target.value)} required={isSelected}
                              className="po-field" style={{ ...poFieldStyle, textAlign: 'right' }} />
                            <div style={{ textAlign: 'right', fontSize: '13px', fontWeight: '600', color: '#334155', padding: '10px 4px' }}>
                              {lineTotal.toLocaleString()}
                            </div>
                            {form.items.length > 1 ? (
                              <button type="button" onClick={() => removeItem(index)} title="Remove item" className="po-remove-btn">✕</button>
                            ) : <span />}
                          </div>
                        );
                      })}

                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px' }}>
                        <div style={{ background: '#f0f7ff', border: '1px solid #dbeafe', borderRadius: '8px', padding: '12px 20px', display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                          <span style={{ fontSize: '13px', color: '#475569', fontWeight: '600' }}>Total PO Amount</span>
                          <span style={{ fontSize: '20px', fontWeight: '700', color: '#0d1b4b' }}>LKR {calcTotal().toLocaleString()}</span>
                        </div>
                      </div>
                    </div>

                    {/* Delivery & Terms */}
                    <div style={{ paddingBottom: '20px', marginBottom: '20px', borderBottom: '1px solid #f1f5f9' }}>
                      <h4 style={poSectionHeaderStyle}>Delivery &amp; Terms</h4>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '16px' }}>
                        <div>
                          <label style={poLabelStyle}>EXPECTED DELIVERY DATE *</label>
                          <DateInput value={form.expectedDeliveryDate || ''} onChange={iso => setForm({ ...form, expectedDeliveryDate: iso })} required
                            style={poFieldStyle} />
                        </div>
                        <div>
                          <label style={poLabelStyle}>PAYMENT TERMS *</label>
                          <select value={form.paymentTerms || ''} onChange={e => setForm({ ...form, paymentTerms: e.target.value })} required
                            className="po-field" style={poFieldStyle}>
                            <option value="30 Days Credit">30 Days Credit</option>
                            <option value="Cash on Delivery">Cash on Delivery</option>
                            <option value="50% Advance">50% Advance</option>
                            <option value="Full Payment">Full Payment</option>
                          </select>
                        </div>
                        <div>
                          <label style={poLabelStyle}>DELIVERY ADDRESS *</label>
                          <input placeholder="Enter delivery address..." value={form.deliveryAddress || ''} onChange={e => setForm({ ...form, deliveryAddress: e.target.value })} required
                            className="po-field" style={poFieldStyle} />
                        </div>
                      </div>
                    </div>

                    {/* Notes */}
                    <div style={{ marginBottom: '20px' }}>
                      <label style={poLabelStyle}>NOTES</label>
                      <input placeholder="Enter terms, remarks or delivery location..." value={form.notes}
                        onChange={e => setForm({ ...form, notes: e.target.value })}
                        className="po-field" style={poFieldStyle} />
                    </div>

                    <div style={{ display: 'flex', gap: '10px' }}>
                      <LoadingButton type="submit" loading={busyAction === 'po'} loadingText="Submitting..." style={{ background: '#2563eb', color: 'white', border: 'none', padding: '12px 28px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '14px', boxShadow: '0 2px 6px rgba(37, 99, 235,0.3)' }}>
                        Submit Purchase Order
                      </LoadingButton>
                      <button type="button" onClick={() => setShowForm(false)}
                        style={{ background: 'white', color: '#475569', border: '1px solid #cbd5e1', padding: '12px 28px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '14px' }}>
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* Purchase Orders Table */}
              <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#0d1b4b', color: 'white' }}>
                      {['PO No.', 'Supplier', 'Order Items Description', 'Total (LKR)', 'Expected Delivery', 'Payment Terms', 'Created Date', 'Status', 'Payment', 'Actions'].map(h => (
                        <th key={h} style={{ padding: '14px 16px', textAlign: 'left', fontSize: '13px' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      if (poPagination.paginatedData.length === 0) {
                        return (
                          <tr>
                            <td colSpan="10" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>No purchase orders match your search criteria.</td>
                          </tr>
                        );
                      }
                      return poPagination.paginatedData.map((po, i) => (
                      <tr key={po._id} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                        <td style={{ padding: '12px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{po.poNumber}</td>
                        <td style={{ padding: '12px 16px', color: '#334155', fontSize: '13px' }}>
                          {['Pending', 'Approved'].includes(po.status) ? (
                            <select 
                              value={po.supplierId || suppliers.find(s => s.name === po.supplier)?._id || ''}
                              onChange={async (e) => {
                                const supplierId = e.target.value;
                                if (!supplierId) return;
                                try {
                                  const token = JSON.parse(localStorage.getItem('user'))?.token;
                                  const res = await fetch(`${API_BASE}/api/purchase-orders/${po._id}/supplier`, {
                                    method: 'PUT',
                                    headers: {
                                      'Content-Type': 'application/json',
                                      Authorization: `Bearer ${token}`
                                    },
                                    body: JSON.stringify({ supplier: supplierId })
                                  });
                                  if (res.ok) {
                                    setMessage('✅ Supplier assigned successfully!');
                                    fetchData();
                                  } else {
                                    const errData = await res.json().catch(() => ({}));
                                    setError(errData.message || 'Failed to assign supplier.');
                                  }
                                } catch {
                                  setError('Connection failed. The supplier was not assigned.');
                                }
                              }}
                              style={{ padding: '6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '13px', maxWidth: '160px', outline: 'none' }}
                            >
                              <option value="">-- Assign Supplier --</option>
                              {suppliers.filter(s => s.status === 'Active').map(s => (
                                <option key={s._id} value={s._id}>{s.name}</option>
                              ))}
                            </select>
                          ) : (
                            <span style={{ fontWeight: '500' }}>{typeof po.supplier === 'object' ? (po.supplier?.name || po.supplier?.supplierId || '—') : (po.supplier || '—')}</span>
                          )}
                        </td>
                        <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
                          <MaterialsViewButton
                            items={po.items}
                            title={po.poNumber || 'Purchase Order Items'}
                            subtitle={typeof po.supplier === 'object' ? (po.supplier?.name || '') : (po.supplier || '')}
                            showPrice
                          />
                        </td>
                        <td style={{ padding: '12px 16px', fontSize: '13px', fontWeight: '600', color: '#0d1b4b' }}>
                          {po.totalAmount?.toLocaleString()}
                        </td>
                        <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>
                          {po.expectedDeliveryDate ? formatDate(po.expectedDeliveryDate) : '-'}
                        </td>
                        <td style={{ padding: '12px 16px', fontSize: '12px', color: '#555' }}>
                          {po.paymentTerms || '-'}
                        </td>
                        <td style={{ padding: '12px 16px', fontSize: '12px', color: '#666' }}>{formatDate(po.createdAt)}</td>
                        <td style={{ padding: '12px 16px' }}>
                          <span style={{
                            background: po.status === 'Delivered' ? '#e8f5e9' : po.status === 'Sent' ? '#e3f2fd' : po.status === 'Approved' ? '#f0fdf4' : po.status === 'Rejected' ? '#fef2f2' : '#f1f5f9',
                            color: po.status === 'Delivered' ? '#2e7d32' : po.status === 'Sent' ? '#1565c0' : po.status === 'Approved' ? '#166534' : po.status === 'Rejected' ? '#991b1b' : '#475569',
                            padding: '4px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: '600'
                          }}>{po.status}</span>
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          {(() => {
                            const pay = getPoPaymentState(po);
                            return (
                              <span
                                id={`po-pay-badge-${po.poNumber}`}
                                onClick={pay.ready ? () => handleInitiatePaymentForPO(po) : undefined}
                                title={pay.ready ? 'Click to process payment for this order' : undefined}
                                style={{
                                  background: pay.bg, color: pay.color,
                                  padding: '4px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold',
                                  display: 'inline-block', cursor: pay.ready ? 'pointer' : 'default'
                                }}>
                                {pay.label}
                              </span>
                            );
                          })()}
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ display: 'flex', gap: '6px', flexDirection: 'column', width: '130px' }}>
                            {(() => {
                              const pay = getPoPaymentState(po);
                              if (pay.ready) {
                                return (
                                  <button
                                    id={`btn-pay-po-${po.poNumber}`}
                                    onClick={() => handleInitiatePaymentForPO(po)}
                                    style={{
                                      background: '#16a34a',
                                      color: 'white',
                                      border: 'none',
                                      padding: '6px 10px',
                                      borderRadius: '4px',
                                      cursor: 'pointer',
                                      fontSize: '11px',
                                      fontWeight: 'bold',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: '4px',
                                      boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
                                    }}
                                  >
                                    💳 Pay / Process
                                  </button>
                                );
                              }
                              return null;
                            })()}
                            {/* A PO only stays Approved when the automatic supplier email on approval failed */}
                            {po.status === 'Approved' && (
                              <button onClick={() => handleSendToSupplier(po._id, po.poNumber, po.supplier)}
                                style={{ background: '#2563eb', color: 'white', border: 'none', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>
                                Resend Email
                              </button>
                            )}
                            {getPoStatusOptions(po.status).length > 1 ? (
                              <select
                                value={po.status}
                                onChange={e => {
                                  const next = e.target.value;
                                  if (next === 'Cancelled' && !window.confirm(`Cancel ${po.poNumber}? This cannot be undone.`)) return;
                                  handleUpdateStatus(po._id, next);
                                }}
                                style={{ padding: '4px', fontSize: '11px', borderRadius: '4px', border: '1px solid #ddd', cursor: 'pointer', outline: 'none', background: 'white' }}
                              >
                                {getPoStatusOptions(po.status).map(st => (
                                  <option key={st} value={st}>{st}</option>
                                ))}
                              </select>
                            ) : (
                              <span style={{ fontSize: '11px', color: '#94a3b8' }}>—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                      ));
                    })()}
                  </tbody>
                </table>
                <Pagination pagination={poPagination} />
              </div>
            </div>
          )}

          {activePage === 'suppliers' && (
            <div>
              {/* Add Supplier Form */}
              {showSupplierForm && (
                <div style={{ background: 'white', borderRadius: '8px', padding: '24px', marginBottom: '24px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', border: '1px solid #2563eb' }}>
                  <h3 style={{ margin: '0 0 16px', color: '#0d1b4b' }}>Add New Supplier</h3>
                  <form id="supplier-form-section" onSubmit={withBusy('supplier', handleSupplierSubmit)}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>COMPANY NAME *</label>
                        <input value={supForm.name} onChange={e => setSupForm({ ...supForm, name: e.target.value })} required
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }} />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>CONTACT PERSON</label>
                        <input value={supForm.contactPerson} onChange={e => setSupForm({ ...supForm, contactPerson: e.target.value })}
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }} />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>PHONE NUMBER *</label>
                        <input value={supForm.phone} onChange={e => setSupForm({ ...supForm, phone: formatPhoneInput(e.target.value) })} required
                          maxLength={12} placeholder={PHONE_PLACEHOLDER}
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }} />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>EMAIL ADDRESS</label>
                        <input type="email" value={supForm.email} onChange={e => setSupForm({ ...supForm, email: e.target.value })}
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }} />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>MATERIAL CATEGORY *</label>
                        <select value={supForm.category} onChange={e => setSupForm({ ...supForm, category: e.target.value })}
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }}>
                          {materialCategoryList.map(cat => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '4px', fontWeight: '600' }}>ADDRESS</label>
                        <input value={supForm.address} onChange={e => setSupForm({ ...supForm, address: e.target.value })}
                          style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box' }} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '10px' }}>
                      <LoadingButton type="submit" loading={busyAction === 'supplier'} loadingText="Saving..." style={{ background: '#2563eb', color: 'white', border: 'none', padding: '10px 24px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}>Save Supplier</LoadingButton>
                      <button type="button" onClick={() => setShowSupplierForm(false)} style={{ background: '#f5f5f5', color: '#333', border: '1px solid #ddd', padding: '10px 24px', borderRadius: '6px', cursor: 'pointer' }}>Cancel</button>
                    </div>
                  </form>
                </div>
              )}

              {/* Suppliers Table Section */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <input placeholder="Search suppliers by name or category..." value={supplierSearch} onChange={e => setSupplierSearch(e.target.value)}
                  style={{ padding: '10px 16px', border: '1px solid #ddd', borderRadius: '6px', width: '320px', fontSize: '14px' }} />
              </div>

              <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#0d1b4b', color: 'white' }}>
                      {['Supplier Code', 'Company Name', 'Contact Person', 'Phone Number', 'Email', 'Address', 'Registration Date', 'Status', 'Actions'].map(h => (
                        <th key={h} style={{ padding: '14px 16px', textAlign: 'left', fontSize: '13px' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {supplierPagination.paginatedData.map((s, i) => (
                      <tr key={s._id || i} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                        {editingSupplierId === s._id ? (
                          // Editing Row
                          <>
                            <td style={{ padding: '10px 16px', fontSize: '13px', color: '#1e293b', fontWeight: '600' }}>{s.supplierId || '-'}</td>
                            <td style={{ padding: '10px 16px' }}>
                              <input value={editSupForm.name} onChange={e => setEditSupForm({ ...editSupForm, name: e.target.value })} style={{ padding: '6px', width: '90%', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }} required />
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <input value={editSupForm.contactPerson} onChange={e => setEditSupForm({ ...editSupForm, contactPerson: e.target.value })} style={{ padding: '6px', width: '90%', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }} />
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <input value={editSupForm.phone} onChange={e => setEditSupForm({ ...editSupForm, phone: formatPhoneInput(e.target.value) })} maxLength={12} style={{ padding: '6px', width: '90%', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }} required />
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <input type="email" value={editSupForm.email} onChange={e => setEditSupForm({ ...editSupForm, email: e.target.value })} style={{ padding: '6px', width: '90%', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }} />
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <input value={editSupForm.address} onChange={e => setEditSupForm({ ...editSupForm, address: e.target.value })} style={{ padding: '6px', width: '90%', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }} />
                            </td>
                            <td style={{ padding: '10px 16px', fontSize: '13px', color: '#1e293b' }}>{s.createdAt ? formatDate(s.createdAt) : '-'}</td>
                            <td style={{ padding: '10px 16px' }}>
                              <select value={editSupForm.status} onChange={e => setEditSupForm({ ...editSupForm, status: e.target.value })} style={{ padding: '6px', borderRadius: '4px', border: '1px solid #ccc', color: '#1e293b' }}>
                                <option value="Active">Active</option>
                                <option value="Inactive">Inactive</option>
                              </select>
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <button onClick={(e) => handleSupplierEditSave(e, s._id)} style={{ background: '#2e7d32', color: 'white', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', marginRight: '6px' }}>Save</button>
                              <button onClick={() => setEditingSupplierId(null)} style={{ background: '#cbd5e1', color: '#333', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}>Cancel</button>
                            </td>
                          </>
                        ) : (
                          // Normal Display Row
                          <>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b', fontWeight: '600' }}>{s.supplierId || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '14px', fontWeight: '600', color: '#1d4ed8', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setViewingSupplierId(s._id || s.id || s.supplierId)}>{s.name || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b', fontWeight: '500' }}>{s.contactPerson || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b', fontWeight: '500' }}>{s.phone || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b' }}>{s.email || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b' }}>{s.address || '-'}</td>
                            <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1e293b' }}>{s.createdAt ? formatDate(s.createdAt) : '-'}</td>
                            <td style={{ padding: '14px 16px' }}>
                              <span style={{
                                background: s.status === 'Active' ? '#e8f5e9' : '#ffebee',
                                color: s.status === 'Active' ? '#2e7d32' : '#c62828',
                                padding: '4px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: '600'
                              }}>{s.status}</span>
                            </td>
                            <td style={{ padding: '14px 16px' }}>
                              <button onClick={() => setViewingSupplierId(s._id || s.id || s.supplierId)}
                                style={{ background: '#0d1b4b', color: 'white', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', marginRight: '6px' }}>
                                View
                              </button>
                              {user?.role === 'Admin' && (
                                <>
                                  <button onClick={() => handleSupplierEditClick(s)}
                                    style={{ background: '#1565c0', color: 'white', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', marginRight: '6px' }}>
                                    Edit
                                  </button>
                                  {s.status === 'Active' && (
                                    <button onClick={() => handleSupplierDeactivate(s._id)}
                                      style={{ background: '#c62828', color: 'white', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}>
                                      Deactivate
                                    </button>
                                  )}
                                </>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                    {supplierPagination.paginatedData.length === 0 && (
                      <tr>
                        <td colSpan={9} style={{ padding: '24px', textAlign: 'center', fontSize: '13px', color: '#999' }}>
                          No suppliers found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <Pagination pagination={supplierPagination} />
              </div>
            </div>
          )}

          {activePage === 'payment' && (
            <div>
              <div style={{ background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.1)', overflow: 'hidden' }}>
                <div style={{ padding: '16px 20px', borderBottom: '1px solid #f0f0f0', background: '#0d1b4b', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div>
                    <h3 style={{ margin: 0, color: 'white', fontSize: '15px' }}>💳 Supplier Invoices & GRN Payment Status</h3>
                    <div style={{ fontSize: '12px', color: '#cbd5e1', marginTop: '2px' }}>
                      Settlement portal for Director-approved supplier invoices and verified Goods Received Notes (GRN).
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      id="btn-download-payment-report"
                      onClick={handleDownloadReport}
                      disabled={downloadingReport}
                      style={{ background: '#2563eb', color: 'white', border: 'none', borderRadius: '6px', padding: '8px 14px', fontSize: '12px', fontWeight: '600', cursor: downloadingReport ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                      {downloadingReport ? 'Generating Report…' : '📄 Download Payment Report'}
                    </button>
                    <button
                      id="btn-goto-reports-center"
                      onClick={() => navigateToPage('reports')}
                      style={{ background: 'rgba(255,255,255,0.15)', color: 'white', border: '1px solid rgba(255,255,255,0.25)', borderRadius: '6px', padding: '8px 14px', fontSize: '12px', fontWeight: '600', cursor: 'pointer' }}
                    >
                      📑 View Reports Center →
                    </button>
                  </div>
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#0d1b4b', color: 'white' }}>
                      {['Invoice No', 'PO Number', 'GRN No', 'Supplier', 'Amount (LKR)', 'Invoice Date', 'Due Date', 'Status', 'Paid Date', 'Payment Method/Ref', 'Action'].map(h => (
                        <th key={h} style={{ padding: '14px 16px', textAlign: 'left', fontSize: '13px' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {invoicesPagination.paginatedData.map((inv, i) => {
                      const status = inv.status;
                      const isOverdue = status !== 'Paid' && inv.dueDate && new Date(inv.dueDate) < now;

                      let statusBg = '#f5f5f5';
                      let statusColor = '#666';
                      let displayStatus = status;

                      if (isOverdue) {
                        statusBg = '#fee2e2';
                        statusColor = '#991b1b';
                        displayStatus = 'Overdue';
                      } else if (status === 'Paid') {
                        statusBg = '#dcfce7';
                        statusColor = '#15803d';
                      } else if (status === 'Approved') {
                        statusBg = '#fef3c7';
                        statusColor = '#b45309';
                      } else if (status === 'Pending Approval') {
                        statusBg = '#dbeafe';
                        statusColor = '#1d4ed8';
                      } else if (status === 'Rejected') {
                        statusBg = '#ffebee';
                        statusColor = '#c62828';
                      }

                      let payMethodDisplay = '-';
                      if (status === 'Paid' && inv.paymentMethod) {
                        payMethodDisplay = inv.paymentMethod + (inv.stripeSessionId ? ` (..${inv.stripeSessionId.slice(-6)})` : '');
                      } else if (status === 'Paid') {
                        payMethodDisplay = 'Stripe';
                      }

                      return (
                        <tr key={inv._id || i} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                          <td style={{ padding: '14px 16px', fontSize: '14px', fontWeight: '500', color: '#0d1b4b' }}>{inv.invoiceNumber}</td>
                          <td style={{ padding: '14px 16px', fontSize: '13px', color: '#1565c0', fontWeight: '600' }}>{inv.po?.poNumber || '-'}</td>
                          <td style={{ padding: '14px 16px', fontSize: '13px', color: '#5e35b1', fontWeight: '600' }}>{inv.grn?.grnNumber || '-'}</td>
                          <td style={{ padding: '14px 16px', color: '#334155', fontSize: '13px' }}>{inv.supplier?.name || '-'}</td>
                          <td style={{ padding: '14px 16px', color: '#334155', fontSize: '13px', fontWeight: '600' }}>{Number(inv.amount).toLocaleString()}</td>
                          <td style={{ padding: '14px 16px', fontSize: '12px', color: '#666' }}>{formatDate(inv.invoiceDate)}</td>
                          <td style={{ padding: '14px 16px', fontSize: '12px', color: '#666' }}>{inv.dueDate ? formatDate(inv.dueDate) : '-'}</td>
                          <td style={{ padding: '14px 16px' }}>
                            <span style={{
                              background: statusBg,
                              color: statusColor,
                              padding: '4px 10px',
                              borderRadius: '12px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>{displayStatus}</span>
                          </td>
                          <td style={{ padding: '14px 16px', fontSize: '12px', color: '#666' }}>
                            {inv.paidAt ? formatDate(inv.paidAt) : '-'}
                          </td>
                          <td style={{ padding: '14px 16px', fontSize: '12px', color: '#475569', fontWeight: '500' }}>
                            {payMethodDisplay}
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            {status === 'Paid' ? (
                              <button
                                onClick={() => handleDownloadReceipt(inv)}
                                style={{ background: '#e8f5e9', color: '#2e7d32', border: '1px solid #a5d6a7', borderRadius: '6px', padding: '6px 12px', fontSize: '12px', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}
                              >
                                🧾 Receipt
                              </button>
                            ) : status === 'Approved' ? (
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                <button
                                  id={`btn-pay-cash-${inv._id || i}`}
                                  onClick={() => openManualPay(inv)}
                                  style={{ background: '#0d1b4b', color: 'white', border: 'none', borderRadius: '6px', padding: '7px 12px', fontSize: '12px', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}
                                >
                                  💵 Pay (Cash/Cheque)
                                </button>
                                <button
                                  id={`btn-pay-stripe-${inv._id || i}`}
                                  onClick={() => handlePayInvoice(inv._id, inv)}
                                  disabled={payingInvoiceId === inv._id}
                                  style={{
                                    background: payingInvoiceId === inv._id ? '#9fa8da' : '#16a34a',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '6px',
                                    padding: '7px 14px',
                                    fontSize: '12px',
                                    fontWeight: '600',
                                    cursor: payingInvoiceId === inv._id ? 'not-allowed' : 'pointer',
                                    whiteSpace: 'nowrap'
                                  }}
                                >
                                  {payingInvoiceId === inv._id ? 'Redirecting…' : '💳 Pay (Online Stripe)'}
                                </button>
                              </div>
                            ) : (
                              <span style={{ color: '#bbb', fontSize: '12px' }}>-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {invoicesPagination.paginatedData.length === 0 && (
                      <tr>
                        <td colSpan={11} style={{ padding: '24px', textAlign: 'center', fontSize: '13px', color: '#999' }}>
                          No invoices or approved GRNs recorded yet. Invoices/GRNs will appear here once goods are received against a PO.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <Pagination pagination={invoicesPagination} />
              </div>
            </div>
          )}

          {activePage === 'reports' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
                <button
                  id="btn-reports-to-payment"
                  onClick={() => navigateToPage('payment')}
                  style={{ background: '#0d1b4b', color: 'white', border: 'none', padding: '8px 16px', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  💳 Go to Payment Portal
                </button>
              </div>
              <ReportsCenter tabs={['payment', 'procurement', 'inventory']} />
            </div>
          )}

          {activePage === 'settings' && <SettingsPage user={user} onLogout={onLogout} onUserUpdate={onUserUpdate} />}

          {/* Footer */}
          <div style={{ textAlign: 'center', padding: '20px 0 8px', marginTop: '16px', fontSize: '12px', color: '#94a3b8' }}>
            ELS Construction Material Management System &copy;2026
          </div>
        </div>
      </div>

      {renderPOStatsModal()}

      {manualPayInvoice && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999 }}>
          <form onSubmit={handleRecordPayment} style={{ background: 'white', borderRadius: '12px', width: '460px', maxWidth: '92vw', padding: '26px', boxShadow: '0 10px 25px rgba(0,0,0,0.3)', borderTop: '6px solid #0d1b4b', textAlign: 'left', color: '#0f172a' }}>
            <h3 style={{ margin: '0 0 4px', color: '#0d1b4b', fontSize: '17px' }}>Record Payment</h3>
            <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: '13px' }}>
              Invoice <strong>{manualPayInvoice.invoiceNumber}</strong> · {manualPayInvoice.supplier?.name || 'Supplier'} · PO {manualPayInvoice.po?.poNumber || '-'}
            </p>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px', fontSize: '13px' }}>
              Amount to pay: <strong style={{ fontSize: '16px', color: '#0d1b4b' }}>LKR {Number(manualPayInvoice.amount).toLocaleString()}</strong>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>Approved by {manualPayInvoice.approvedBy || 'Director'}</div>
            </div>

            {manualPayError && <div style={{ background: '#ffebee', border: '1px solid #ef5350', color: '#c62828', padding: '8px 12px', borderRadius: '6px', marginBottom: '12px', fontSize: '13px' }}>{manualPayError}</div>}

            <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '8px' }}>
              Payment Method * <span style={{ fontWeight: 'normal', color: '#64748b', fontSize: '11px' }}>(Choose Cash or Cheque)</span>
            </label>
            <div
              role="radiogroup"
              aria-label="Payment Method Selection"
              style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '14px' }}
            >
              {[
                { value: 'Cash', label: 'Cash Payment', icon: '💵', sub: 'Cash disbursement' },
                { value: 'Cheque', label: 'Cheque Payment', icon: '🏦', sub: '6-digit bank cheque' }
              ].map(opt => {
                const isSelected = manualPayForm.method === opt.value;
                return (
                  <label
                    key={opt.value}
                    htmlFor={`payMethod_${opt.value}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      border: isSelected ? '2px solid #2563eb' : '1px solid #cbd5e1',
                      background: isSelected ? '#eff6ff' : '#ffffff',
                      boxShadow: isSelected ? '0 2px 6px rgba(37,99,235,0.12)' : 'none',
                      transition: 'all 0.15s ease-in-out'
                    }}
                  >
                    <input
                      type="radio"
                      id={`payMethod_${opt.value}`}
                      name="paymentMethod"
                      value={opt.value}
                      checked={isSelected}
                      onChange={() => {
                        setManualPayForm(prev => ({ ...prev, method: opt.value }));
                        setManualPayFieldErrors(prev => {
                          const next = { ...prev };
                          delete next.method;
                          delete next.reference;
                          delete next.bankName;
                          delete next.chequeDate;
                          return next;
                        });
                      }}
                      style={{ cursor: 'pointer', accentColor: '#2563eb', width: '16px', height: '16px', margin: 0 }}
                    />
                    <div>
                      <div style={{ fontWeight: '700', fontSize: '13px', color: isSelected ? '#1e40af' : '#0d1b4b', display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <span>{opt.icon}</span> {opt.value}
                      </div>
                      <div style={{ fontSize: '11px', color: isSelected ? '#3b82f6' : '#64748b', marginTop: '2px' }}>
                        {opt.sub}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
            {payFieldError('method')}

            <label htmlFor="manualPayReference" style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>
              {manualPayForm.method === 'Cheque' ? (
                <>Cheque Number <span style={{ color: '#dc2626' }}>* (Required)</span></>
              ) : (
                <>Voucher / Receipt Reference <span style={{ color: '#94a3b8', fontWeight: 400 }}>(Optional)</span></>
              )}
            </label>
            <input
              id="manualPayReference"
              type="text"
              required={manualPayForm.method === 'Cheque'}
              value={manualPayForm.reference}
              onChange={e => setManualPayForm({ ...manualPayForm, reference: e.target.value })}
              placeholder={manualPayForm.method === 'Cheque' ? '6-digit cheque number (e.g. 004512)' : 'Optional voucher or cash receipt #'}
              style={{
                width: '100%',
                padding: '9px 12px',
                border: manualPayFieldErrors.reference ? '1px solid #ef5350' : '1px solid #cbd5e1',
                borderRadius: '6px',
                fontSize: '13px',
                marginBottom: manualPayFieldErrors.reference ? '4px' : '14px',
                boxSizing: 'border-box'
              }}
            />
            {payFieldError('reference')}

            {manualPayForm.method === 'Cheque' && (
              <>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>Bank *</label>
                <input
                  type="text"
                  value={manualPayForm.bankName}
                  onChange={e => setManualPayForm({ ...manualPayForm, bankName: e.target.value })}
                  placeholder="e.g. Commercial Bank"
                  required
                  style={{ width: '100%', padding: '9px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', marginBottom: '14px', boxSizing: 'border-box' }}
                />
                {payFieldError('bankName')}

                <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>Cheque Date *</label>
                <input
                  type="date"
                  value={manualPayForm.chequeDate}
                  onChange={e => setManualPayForm({ ...manualPayForm, chequeDate: e.target.value })}
                  required
                  style={{ width: '100%', padding: '9px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', marginBottom: '14px', boxSizing: 'border-box' }}
                />
                {payFieldError('chequeDate')}
              </>
            )}

            <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>Payment Date *</label>
            <input
              type="date"
              value={manualPayForm.paidAt}
              max={localToday()}
              onChange={e => setManualPayForm({ ...manualPayForm, paidAt: e.target.value })}
              required
              style={{ width: '100%', padding: '9px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', marginBottom: '14px', boxSizing: 'border-box' }}
            />
            {payFieldError('paidAt')}

            <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>Notes</label>
            <textarea
              value={manualPayForm.notes}
              onChange={e => setManualPayForm({ ...manualPayForm, notes: e.target.value })}
              style={{ width: '100%', padding: '9px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '13px', height: '60px', marginBottom: '18px', boxSizing: 'border-box' }}
            />
            {payFieldError('notes')}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" onClick={() => setManualPayInvoice(null)} disabled={recordingPayment} style={{ background: '#f1f5f9', color: '#0d1b4b', border: '1px solid #cbd5e1', padding: '9px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}>
                Cancel
              </button>
              <LoadingButton type="submit" loading={recordingPayment} loadingText="Recording…" style={{ background: recordingPayment ? '#94a3b8' : '#2e7d32', color: 'white', border: 'none', padding: '9px 16px', borderRadius: '6px', cursor: recordingPayment ? 'not-allowed' : 'pointer', fontWeight: '700', fontSize: '13px' }}>
                Record Payment
              </LoadingButton>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default PurchaseOrderPage;