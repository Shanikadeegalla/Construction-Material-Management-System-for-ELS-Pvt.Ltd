import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { allowReport, reportsForRole } from '../config/reportAccess.js';
import { getGoodsReceivedReport } from '../controllers/reportController.js';

const router = express.Router();

// @desc    Get reports accessible to the logged-in user's role (with sub-views & locked filters)
// @route   GET /api/reports/my-reports
// @access  Private
router.get('/my-reports', protect, (req, res) => {
  const role = req.user?.role;
  res.status(200).json({
    success: true,
    role,
    data: reportsForRole(role)
  });
});

// @desc    Get Goods Received (GRN) report
// @route   GET /api/reports/goods-received
// @access  Private (Admin, Director, PurchaseManager, MainStoreOfficer)
router.get('/goods-received', protect, allowReport('goodsreceived'), getGoodsReceivedReport);

export default router;
