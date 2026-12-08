import Material from '../models/Material.js';
import MaterialUsage from '../models/MaterialUsage.js';
import Project from '../models/Project.js';
import BOM from '../models/BOM.js';
import ItemMaster from '../models/ItemMaster.js';
import { decryptDB } from '../utils/cryptoUtils.js';
import { recordMovement, getDecryptedQuantity } from '../utils/stockService.js';
import { getLatestApprovedBOM } from './bomController.js';
import { createNotificationHelper, notifyRoles } from './notificationController.js';

// Helper to decrypt a string
const decryptIfNeeded = (val) => {
  return decryptDB(val);
};

// Reuse the exact same Site Store stock query and decryption as getSiteInventory
const fetchSiteStoreMaterials = async () => {
  const materials = await Material.find({
    $or: [
      { location: 'SiteStore' },
      { location: 'Site Store' },
      { location: { $regex: /^sitestore$/i } }
    ]
  });

  return materials.map(m => {
    const doc = m.toObject ? m.toObject() : { ...m };
    doc.name = decryptDB(doc.name);
    doc.quantity = typeof doc.quantity === 'number' ? doc.quantity : (Number(decryptDB(doc.quantity)) || 0);
    return doc;
  });
};

// Build lookup maps for an approved BOM (ItemMaster codes + aggregated plannedQty)
const buildApprovedBomLookup = async (approvedBOM) => {
  const entries = [];
  const byCode = new Map();
  const byName = new Map();

  if (!approvedBOM || !Array.isArray(approvedBOM.materials) || approvedBOM.materials.length === 0) {
    return { entries, byCode, byName };
  }

  const masterIds = approvedBOM.materials.map(i => i.materialId).filter(Boolean);
  const itemNames = approvedBOM.materials.map(i => i.name).filter(Boolean);
  const queryClauses = [];
  if (masterIds.length > 0) queryClauses.push({ _id: { $in: masterIds } });
  if (itemNames.length > 0) queryClauses.push({ materialName: { $in: itemNames } });

  const masters = queryClauses.length > 0
    ? await ItemMaster.find(queryClauses.length === 1 ? queryClauses[0] : { $or: queryClauses })
    : [];

  const codeByMasterId = new Map();
  const codeByNameLower = new Map();
  for (const master of masters) {
    if (master._id && master.materialCode) {
      codeByMasterId.set(String(master._id), master.materialCode.trim());
    }
    if (master.materialName && master.materialCode) {
      codeByNameLower.set(master.materialName.trim().toLowerCase(), master.materialCode.trim());
    }
  }

  for (const item of approvedBOM.materials) {
    const rawName = String(item.name || '').trim();
    const nameKey = rawName.toLowerCase();
    const code = (item.materialId && codeByMasterId.get(String(item.materialId))) ||
      (nameKey && codeByNameLower.get(nameKey)) ||
      '';
    const codeKey = code.toLowerCase();
    const planned = Number(item.plannedQty) || 0;

    const existing = (codeKey && byCode.get(codeKey)) || (nameKey && byName.get(nameKey));
    if (existing) {
      existing.plannedQty += planned;
      if (!existing.materialCode && code) {
        existing.materialCode = code;
        byCode.set(codeKey, existing);
      }
      continue;
    }

    const entry = {
      bomMaterialId: item.materialId ? String(item.materialId) : (item._id ? String(item._id) : ''),
      materialCode: code,
      name: rawName,
      unit: item.unit || '',
      plannedQty: planned
    };
    entries.push(entry);
    if (codeKey) byCode.set(codeKey, entry);
    if (nameKey) byName.set(nameKey, entry);
  }

  return { entries, byCode, byName };
};

const computeIssuedQtyForMaterial = (priorUsages, siteMatId, materialName) => {
  const nameKey = String(materialName || '').trim().toLowerCase();
  const idStr = siteMatId ? String(siteMatId) : '';
  return priorUsages.reduce((sum, u) => {
    const uId = u.materialId ? String(u.materialId) : '';
    const uName = String(decryptDB(u.materialName) || '').trim().toLowerCase();
    const matches = (idStr && uId && uId === idStr) || (nameKey && uName === nameKey);
    if (!matches) return sum;
    return sum + (Number(decryptDB(u.actualQty)) || 0);
  }, 0);
};

// @desc    Return materials from the project's latest approved BOM with site stock and issued qty
// @route   GET /api/projects/:projectId/bom-materials
// @access  Private
export const getProjectBomMaterials = async (req, res) => {
  try {
    const { projectId } = req.params;
    const approvedBOM = await getLatestApprovedBOM(projectId);
    if (!approvedBOM) {
      return res.status(200).json({ success: true, data: [] });
    }

    const [siteMaterials, priorUsages, bomLookup] = await Promise.all([
      fetchSiteStoreMaterials(),
      MaterialUsage.find({ projectId }),
      buildApprovedBomLookup(approvedBOM)
    ]);

    const items = bomLookup.entries.map(entry => {
      const codeKey = entry.materialCode.trim().toLowerCase();
      const nameKey = entry.name.trim().toLowerCase();

      let matches = codeKey
        ? siteMaterials.filter(m => String(m.materialCode || '').trim().toLowerCase() === codeKey)
        : [];
      if (matches.length === 0 && nameKey) {
        matches = siteMaterials.filter(m => String(m.name || '').trim().toLowerCase() === nameKey);
      }

      const primaryMatch = matches.find(m => m.quantity > 0) || matches[0] || null;
      const available = matches.reduce((sum, m) => sum + (Number(m.quantity) || 0), 0);
      const materialId = primaryMatch ? String(primaryMatch._id) : entry.bomMaterialId;
      const materialCode = (primaryMatch && primaryMatch.materialCode) || entry.materialCode || '';
      const name = entry.name || (primaryMatch ? primaryMatch.name : '');
      const unit = (primaryMatch && primaryMatch.unit) || entry.unit || '';
      const issuedQty = computeIssuedQtyForMaterial(priorUsages, primaryMatch ? primaryMatch._id : null, name);

      return {
        materialId,
        materialCode,
        name,
        unit,
        plannedQty: entry.plannedQty,
        issuedQty,
        available
      };
    });

    res.status(200).json({ success: true, data: items });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Return all materials with positive stock at the site, annotated with approved BOM info
// @route   GET /api/projects/:projectId/all-materials
// @access  Private
export const getProjectAllMaterials = async (req, res) => {
  try {
    const { projectId } = req.params;
    const [approvedBOM, siteMaterials, priorUsages] = await Promise.all([
      getLatestApprovedBOM(projectId),
      fetchSiteStoreMaterials(),
      MaterialUsage.find({ projectId })
    ]);

    const bomLookup = await buildApprovedBomLookup(approvedBOM);

    const inStockMaterials = siteMaterials.filter(m => (Number(m.quantity) || 0) > 0);

    const items = inStockMaterials.map(m => {
      const codeKey = String(m.materialCode || '').trim().toLowerCase();
      const nameKey = String(m.name || '').trim().toLowerCase();
      const bomEntry = (codeKey && bomLookup.byCode.get(codeKey)) ||
        (nameKey && bomLookup.byName.get(nameKey)) ||
        null;

      if (bomEntry) {
        return {
          materialId: String(m._id),
          materialCode: m.materialCode || bomEntry.materialCode || '',
          name: m.name,
          unit: m.unit || bomEntry.unit || '',
          available: Number(m.quantity) || 0,
          inBom: true,
          plannedQty: bomEntry.plannedQty,
          issuedQty: computeIssuedQtyForMaterial(priorUsages, m._id, m.name)
        };
      }

      return {
        materialId: String(m._id),
        materialCode: m.materialCode || '',
        name: m.name,
        unit: m.unit || '',
        available: Number(m.quantity) || 0,
        inBom: false
      };
    });

    // List BOM items first, then non-BOM items
    items.sort((a, b) => Number(b.inBom) - Number(a.inBom));

    res.status(200).json({ success: true, data: items });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Fetch Site Store inventory. The Site Store holds one shared stock
//          for every project - it is not split per project, so nothing is
//          filtered by the user's or the selected project.
// @route   GET /api/site/inventory
// @access  Private
export const getSiteInventory = async (req, res) => {
  try {
    const materials = await Material.find({
      $or: [
        { location: 'SiteStore' },
        { location: 'Site Store' },
        { location: { $regex: /^sitestore$/i } }
      ]
    });

    const decrypted = materials.map(m => {
      const doc = m.toObject();
      doc.name = decryptDB(doc.name);
      doc.quantity = typeof doc.quantity === 'number' ? doc.quantity : (Number(decryptDB(doc.quantity)) || 0);
      return doc;
    });

    // Return array directly to match SiteStoreDashboard.js expectations
    res.status(200).json(decrypted);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Admin & Director projects overview
// @route   GET /api/admin/projects-overview
// @access  Private (Admin / Director)
export const getProjectsOverview = async (req, res) => {
  try {
    if (req.user.role !== 'Admin' && req.user.role !== 'Director' && req.user.role !== 'ProjectManager') {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const materials = await Material.find({ location: 'SiteStore' })
      .populate('project_id', 'projectName projectId name location')
      .populate('projectId', 'projectName projectId name location');

    const decrypted = materials.map(m => {
      const doc = m.toObject();
      doc.name = decryptDB(doc.name);
      doc.quantity = Number(decryptDB(doc.quantity)) || 0;
      return doc;
    });

    res.status(200).json({ success: true, data: decrypted });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Site Store's combined "Material Issue & Usage" transaction: takes
//          materials already sitting in Site Store inventory and issues them
//          to a project's construction activity in one step. Validates the
//          project/material/quantity, decreases Site Store stock through the
//          shared recordMovement helper (the only sanctioned way to mutate
//          Material.quantity, which also writes the StockMovement audit
//          trail), and records the same quantity as actual project material
//          usage - a single submission, a single stock deduction.
// @route   POST /api/site/material-usage
// @access  Private (SiteStoreOfficer, Admin)
export const issueMaterialToProject = async (req, res) => {
  try {
    const {
      projectId,
      project_id,
      materialId,
      material_id,
      quantity,
      quantity_used,
      quantityUsed,
      activity,
      purpose,
      notes,
      date,
      usageDate
    } = req.body;

    const rawQty = quantityUsed !== undefined && quantityUsed !== null && quantityUsed !== ''
      ? quantityUsed
      : (quantity !== undefined && quantity !== null && quantity !== '' ? quantity : quantity_used);
    const qty = Number(rawQty);

    const mId = materialId || material_id;
    let pId = projectId || project_id;
    const effectiveDate = usageDate || date || new Date();
    const actStr = String(activity || purpose || 'General Usage').trim();

    if (!mId) {
      return res.status(400).json({ success: false, message: 'Please select a material.' });
    }
    if (!qty || Number.isNaN(qty) || qty <= 0) {
      return res.status(400).json({ success: false, message: 'Please enter a valid quantity greater than 0.' });
    }

    let siteMaterial = await Material.findOne({ _id: mId, location: 'SiteStore' });
    if (!siteMaterial) {
      const anyMat = await Material.findById(mId);
      if (anyMat && (!anyMat.location || anyMat.location === 'SiteStore')) {
        siteMaterial = anyMat;
      } else {
        return res.status(404).json({ success: false, message: 'Material not found in Site Store inventory.' });
      }
    }

    // Usage must be booked to the project the user selected - never to a guessed project
    if (!pId) {
      return res.status(400).json({ success: false, message: 'Please select the project this material is used for.' });
    }

    const project = await Project.findById(pId);
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    const decryptedName = decryptDB(siteMaterial.name);
    const availableQty = getDecryptedQuantity(siteMaterial);

    if (qty > availableQty) {
      // Shortage check against Main Store
      const mainMaterial = await Material.findOne({
        name: decryptedName,
        location: 'MainStore'
      });

      const mainQty = mainMaterial ? mainMaterial.quantity : 0;
      const errorMsg = mainQty > 0
        ? `Insufficient stock at the site (Available: ${availableQty} ${siteMaterial.unit}). Main Store currently has ${mainQty} units.`
        : `Insufficient stock at site (Available: ${availableQty} ${siteMaterial.unit}). No stock in Main Store.`;

      return res.status(400).json({
        success: false,
        insufficient: true,
        message: errorMsg,
        mainStoreStock: {
          name: decryptedName,
          quantity: mainQty,
          updatedAt: mainMaterial ? mainMaterial.updatedAt : new Date()
        }
      });
    }

    const issuedBy = req.user ? req.user.name : 'Site Store Officer';
    const projectName = project.projectName || project.name;

    const priorCount = await MaterialUsage.countDocuments({ minNumber: { $exists: true, $ne: '' } });
    const minNumber = `MIN-${new Date().getFullYear()}-${String(priorCount + 1).padStart(3, '0')}`;

    // Planned quantity comes from the project's approved BOM currently in
    // force. Re-check on the server whether this material is in the approved
    // BOM (matched by material code via ItemMaster, or by name as fallback).
    let plannedQty = 0;
    let inBom = false;
    const approvedBOM = await getLatestApprovedBOM(pId);
    if (approvedBOM && Array.isArray(approvedBOM.materials)) {
      const siteCodeKey = String(siteMaterial.materialCode || '').trim().toLowerCase();
      const siteNameKey = decryptedName.trim().toLowerCase();
      const masterIds = approvedBOM.materials.map(m => m.materialId).filter(Boolean);
      const codeByMasterId = new Map();
      if (siteCodeKey && masterIds.length > 0) {
        const masters = await ItemMaster.find({ _id: { $in: masterIds } });
        for (const master of masters) {
          if (master._id && master.materialCode) {
            codeByMasterId.set(String(master._id), master.materialCode.trim().toLowerCase());
          }
        }
      }

      const matches = approvedBOM.materials.filter(m => {
        const bomCodeKey = m.materialId ? codeByMasterId.get(String(m.materialId)) : '';
        if (siteCodeKey && bomCodeKey && bomCodeKey === siteCodeKey) return true;
        return String(m.name || '').trim().toLowerCase() === siteNameKey;
      });
      if (matches.length > 0) {
        plannedQty = matches.reduce((sum, m) => sum + (Number(m.plannedQty) || 0), 0);
        inBom = true;
      }
    }

    const priorUsages = await MaterialUsage.find({ projectId: pId });
    const previouslyUsed = computeIssuedQtyForMaterial(priorUsages, siteMaterial._id, decryptedName);
    const cumulativeActual = previouslyUsed + qty;
    const cumulativeVariance = cumulativeActual - plannedQty;

    if (inBom) {
      if (cumulativeActual > plannedQty) {
        const remainingPlan = Math.max(plannedQty - previouslyUsed, 0);
        return res.status(400).json({
          success: false,
          message: `Total issued quantity (${cumulativeActual} ${siteMaterial.unit}) exceeds BOM planned quantity (${plannedQty} ${siteMaterial.unit}). Remaining planned quantity: ${remainingPlan} ${siteMaterial.unit}.`
        });
      }
    } else {
      if (!notes || !String(notes).trim()) {
        return res.status(400).json({
          success: false,
          message: 'This material is not in the approved BOM. Notes are required.'
        });
      }
    }

    // Audited inventory deduction
    await recordMovement({
      materialDoc: siteMaterial,
      type: 'Usage',
      quantityChange: -qty,
      reference: minNumber,
      performedBy: issuedBy,
      reason: actStr,
      notes: notes || ''
    });

    let usage;
    try {
      usage = await MaterialUsage.create({
        minNumber,
        projectId: pId,
        project_id: pId,
        materialId: siteMaterial._id,
        projectName,
        materialName: decryptedName,
        unit: siteMaterial.unit,
        plannedQty,
        actualQty: qty,
        variance: cumulativeVariance,
        activity: actStr,
        purpose: actStr,
        notes: notes || '',
        outsideBom: !inBom,
        recordedBy: issuedBy,
        usageDate: effectiveDate
      });
    } catch (usageErr) {
      await recordMovement({
        materialDoc: siteMaterial,
        type: 'Adjustment',
        quantityChange: qty,
        reference: minNumber,
        performedBy: issuedBy,
        reason: 'Rollback: Material Issue & Usage record failed to save'
      });
      throw usageErr;
    }

    // Flag overuse the moment the project's cumulative consumption passes the
    // BOM plan (or the material was never planned at all), so wastage is
    // caught when it happens rather than only in a later report.
    const overuseQty = Math.max(cumulativeVariance, 0);
    const crossedPlan = overuseQty > 0 && previouslyUsed <= plannedQty;
    let warning = '';
    if (overuseQty > 0) {
      warning = inBom
        ? `${decryptedName} usage on ${projectName} is now ${cumulativeActual} ${siteMaterial.unit} against a BOM plan of ${plannedQty} ${siteMaterial.unit} (over by ${overuseQty} ${siteMaterial.unit}).`
        : `${decryptedName} is not in the approved BOM for ${projectName} - ${cumulativeActual} ${siteMaterial.unit} used with no planned quantity.`;
    }
    if (crossedPlan) {
      const msg = `Material overuse: ${warning}`;
      if (approvedBOM && approvedBOM.createdBy) {
        await createNotificationHelper(approvedBOM.createdBy, msg, 'USAGE_EXCEEDS_BOM', '/pm-dashboard');
      } else {
        await notifyRoles(['ProjectManager'], msg, 'USAGE_EXCEEDS_BOM', '/pm-dashboard');
      }
      await notifyRoles(['Director'], msg, 'USAGE_EXCEEDS_BOM', '/director-dashboard');
    }

    res.status(201).json({
      success: true,
      message: `Material issued and usage recorded successfully (${minNumber}).`,
      warning,
      summary: {
        plannedQty,
        previouslyUsed,
        cumulativeActual,
        variance: cumulativeVariance,
        remainingPlan: Math.max(plannedQty - cumulativeActual, 0),
        overuseQty,
        inBom
      },
      data: usage
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const logMaterialUsage = issueMaterialToProject;
