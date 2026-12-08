import GRN from '../models/GRN.js';
import PurchaseOrder from '../models/PurchaseOrder.js';
import { decryptDB } from '../utils/cryptoUtils.js';

const parseBoundaryDate = (value, endOfDay = false) => {
  if (!value) return null;
  const str = String(value).trim();
  if (!str) return null;
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    if (endOfDay) {
      date.setUTCHours(23, 59, 59, 999);
    } else {
      date.setUTCHours(0, 0, 0, 0);
    }
  }
  return date;
};

/**
 * Pure builder for the Goods Received (GRN) report.
 * Matches each GRN to its PurchaseOrder by poId or poReference, computes:
 * - Accepted = max(Received - Damaged, 0)
 * - Value = Accepted * PO unit price
 * - Status = 'Damaged' | 'Short' | 'Complete'
 */
export const buildGoodsReceivedReport = ({ grns = [], pos = [], from, to } = {}) => {
  const fromDate = parseBoundaryDate(from, false);
  const toDate = parseBoundaryDate(to, true);

  const poById = new Map();
  const poByNumber = new Map();
  for (const po of pos || []) {
    if (!po) continue;
    if (po._id) poById.set(String(po._id), po);
    if (po.poNumber) poByNumber.set(String(po.poNumber).trim().toLowerCase(), po);
  }

  const filteredGrns = (grns || []).filter((grn) => {
    if (!grn) return false;
    const rawDate = grn.receivedDate || grn.createdAt;
    if (!fromDate && !toDate) return true;
    if (!rawDate) return false;
    const dt = new Date(rawDate);
    if (Number.isNaN(dt.getTime())) return false;
    if (fromDate && dt < fromDate) return false;
    if (toDate && dt > toDate) return false;
    return true;
  });

  const rows = [];
  let totalExpectedQty = 0;
  let totalReceivedQty = 0;
  let totalDamagedQty = 0;
  let totalAcceptedQty = 0;
  let totalValue = 0;
  let damagedCount = 0;
  let shortCount = 0;
  let completeCount = 0;

  for (const grn of filteredGrns) {
    const grnPoId = grn.poId ? String(grn.poId._id || grn.poId) : '';
    const grnPoRef = grn.poReference ? String(grn.poReference).trim().toLowerCase() : '';
    const matchedPo = (grnPoId && poById.get(grnPoId)) || (grnPoRef && poByNumber.get(grnPoRef)) || null;
    const poItems = Array.isArray(matchedPo?.items) ? matchedPo.items : [];

    for (const item of grn.items || []) {
      const matObj = item.material && typeof item.material === 'object' ? item.material : null;
      const materialId = matObj?._id ? String(matObj._id) : (item.material ? String(item.material) : '');
      const decryptedMatName = matObj?.name ? decryptDB(matObj.name) : '';
      const materialCode = matObj?.materialCode || '';

      const matchedPoItem =
        poItems.find((pi) => pi.material && materialId && String(pi.material._id || pi.material) === materialId) ||
        poItems.find(
          (pi) =>
            pi.materialName &&
            decryptedMatName &&
            String(pi.materialName).trim().toLowerCase() === String(decryptedMatName).trim().toLowerCase()
        ) ||
        null;

      const materialName = decryptedMatName || matchedPoItem?.materialName || 'Unknown Material';
      const unit = matObj?.unit || matchedPoItem?.unit || '';

      const expectedQty = Number(item.expectedQty) || 0;
      const receivedQty = Number(item.receivedQty) || 0;
      const damagedQty = Number(item.damagedQty) || 0;
      const acceptedQty = Math.max(receivedQty - damagedQty, 0);
      const unitPrice = matchedPoItem ? (Number(matchedPoItem.unitPrice) || 0) : 0;
      const value = acceptedQty * unitPrice;

      let status = 'Complete';
      if (damagedQty > 0 || item.condition === 'Damaged') {
        status = 'Damaged';
        damagedCount += 1;
      } else if (receivedQty < expectedQty) {
        status = 'Short';
        shortCount += 1;
      } else {
        completeCount += 1;
      }

      totalExpectedQty += expectedQty;
      totalReceivedQty += receivedQty;
      totalDamagedQty += damagedQty;
      totalAcceptedQty += acceptedQty;
      totalValue += value;

      rows.push({
        grnId: grn._id ? String(grn._id) : '',
        grnNumber: grn.grnNumber || '',
        poId: matchedPo?._id ? String(matchedPo._id) : grnPoId,
        poReference: grn.poReference || matchedPo?.poNumber || '',
        supplier: grn.supplier || '',
        receivedBy: grn.receivedBy || '',
        receivedDate: grn.receivedDate || grn.createdAt || null,
        materialId,
        materialCode,
        materialName,
        unit,
        expectedQty,
        receivedQty,
        damagedQty,
        acceptedQty,
        unitPrice,
        value,
        status,
        discrepancyReason: item.discrepancyReason || '',
        discrepancyNote: item.discrepancyNote || ''
      });
    }
  }

  return {
    rows,
    summary: {
      totalGrns: filteredGrns.length,
      totalLines: rows.length,
      totalExpectedQty,
      totalReceivedQty,
      totalDamagedQty,
      totalAcceptedQty,
      totalValue,
      damagedCount,
      shortCount,
      completeCount
    }
  };
};

// @desc    Get Goods Received (GRN) report
// @route   GET /api/reports/goods-received
// @access  Private (roles allowed by REPORT_ACCESS.goodsreceived)
export const getGoodsReceivedReport = async (req, res) => {
  try {
    const { from, to } = req.query;
    const [grns, pos] = await Promise.all([
      GRN.find({}).populate('items.material').sort({ receivedDate: -1, createdAt: -1 }),
      PurchaseOrder.find({})
    ]);

    const report = buildGoodsReceivedReport({ grns, pos, from, to });

    res.status(200).json({
      success: true,
      count: report.rows.length,
      summary: report.summary,
      data: report.rows
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
