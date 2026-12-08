import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatDateTime } from './dateUtils.js';

const COMPANY_NAME = 'ELS Construction (Pvt) Ltd';
const SYSTEM_TITLE = 'Construction Material Management System (CMMS)';
const FOOTER_CONFIDENTIAL = 'Confidential - for internal use of ELS Construction (Pvt) Ltd';

const COLORS = {
  navy: [13, 27, 75],
  navyLight: [30, 58, 138],
  navyTint: [238, 242, 255],
  slateDark: [30, 41, 59],
  slate: [100, 116, 139],
  border: [203, 213, 225],
  rowAlt: [248, 250, 252],
  white: [255, 255, 255],
  warn: [217, 119, 6],
  danger: [220, 38, 38],
  success: [46, 125, 50],
  info: [21, 101, 192]
};

const STATUS_TEXT_COLORS = {
  critical: COLORS.danger,
  overused: COLORS.danger,
  unplanned: COLORS.danger,
  damaged: COLORS.danger,
  rejected: COLORS.danger,
  failed: COLORS.danger,
  overdue: COLORS.danger,
  declined: COLORS.danger,
  inactive: COLORS.danger,
  'out of stock': COLORS.danger,

  reorder: COLORS.warn,
  short: COLORS.warn,
  pending: COLORS.warn,
  'pending approval': COLORS.warn,
  partial: COLORS.warn,
  low: COLORS.warn,
  'in transit': COLORS.warn,
  'on hold': COLORS.warn,
  draft: COLORS.slate,

  normal: COLORS.success,
  'within plan': COLORS.success,
  'on plan': COLORS.success,
  complete: COLORS.success,
  completed: COLORS.success,
  approved: COLORS.success,
  paid: COLORS.success,
  delivered: COLORS.success,
  verified: COLORS.success,
  received: COLORS.success,
  active: COLORS.success,
  good: COLORS.success,
  'po created': COLORS.success,

  sent: COLORS.info,
  issued: COLORS.info,
  planning: COLORS.info
};

let cachedLogoPromise = null;

const loadLogoDataUrl = (logoPath = '/els-logo.png') => {
  if (typeof window === 'undefined' || typeof fetch === 'undefined' || typeof FileReader === 'undefined') {
    return Promise.resolve(null);
  }
  if (!cachedLogoPromise) {
    cachedLogoPromise = fetch(logoPath)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob) return null;
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      })
      .catch(() => null);
  }
  return cachedLogoPromise;
};

const resolveCurrentUser = (report) => {
  if (report?.generatedBy && typeof report.generatedBy === 'object') {
    return {
      name: report.generatedBy.name || 'System User',
      role: report.generatedBy.role || 'User'
    };
  }
  if (report?.user && typeof report.user === 'object') {
    return {
      name: report.user.name || 'System User',
      role: report.user.role || 'User'
    };
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = JSON.parse(window.localStorage.getItem('user') || 'null');
      if (stored) {
        return {
          name: stored.name || stored.email || 'System User',
          role: stored.role || 'User'
        };
      }
    } catch {
      // ignore storage parse failure
    }
  }
  return { name: 'System User', role: 'User' };
};

const getCellValue = (col, row) => {
  if (typeof col.get === 'function') return col.get(row);
  if (col.key && row) return row[col.key];
  return '';
};

const resolveTotalsRow = (report, columns, rows) => {
  if (Array.isArray(report?.totalsRow) && report.totalsRow.length > 0) {
    return report.totalsRow.map((v) => String(v ?? ''));
  }
  if (Array.isArray(report?.totals) && report.totals.length > 0) {
    return report.totals.map((v) => String(v ?? ''));
  }
  if (report?.totals && typeof report.totals === 'object') {
    return columns.map((col, idx) => {
      if (col.key && report.totals[col.key] !== undefined) return String(report.totals[col.key]);
      if (report.totals[col.label] !== undefined) return String(report.totals[col.label]);
      return idx === 0 ? 'TOTAL' : '';
    });
  }
  const hasColumnTotal = columns.some((c) => c.total !== undefined);
  if (hasColumnTotal) {
    return columns.map((col, idx) => {
      if (typeof col.total === 'function') return String(col.total(rows) ?? '');
      if (col.total !== undefined) return String(col.total);
      return idx === 0 ? 'TOTAL' : '';
    });
  }
  return null;
};

const drawVectorBarChart = (doc, chart, startY, marginX, contentWidth, pageHeight) => {
  const items = Array.isArray(chart?.items) ? chart.items : (Array.isArray(chart?.data) ? chart.data : []);
  if (items.length === 0) return startY;

  const chartBlockHeight = 62;
  const footerReserve = 18;
  let y = startY;
  if (y + chartBlockHeight > pageHeight - footerReserve) {
    doc.addPage();
    y = 16;
  }

  // Container box
  doc.setDrawColor(...COLORS.border);
  doc.setFillColor(...COLORS.white);
  doc.roundedRect(marginX, y, contentWidth, chartBlockHeight, 2, 2, 'FD');

  // Chart header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...COLORS.navy);
  doc.text(chart.title || 'Chart Overview', marginX + 4, y + 6);

  if (chart.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLORS.slate);
    doc.text(String(chart.subtitle), marginX + 4, y + 10.5);
  }

  const plotLeft = marginX + 18;
  const plotRight = marginX + contentWidth - 8;
  const plotTop = y + (chart.subtitle ? 15 : 12);
  const plotBottom = y + chartBlockHeight - 12;
  const plotWidth = Math.max(plotRight - plotLeft, 20);
  const plotHeight = Math.max(plotBottom - plotTop, 16);

  const refLine = chart.referenceLine || chart.refLine || null;
  const refValue = refLine && Number.isFinite(Number(refLine.value)) ? Number(refLine.value) : null;

  const rawValues = items.map((item) => Math.max(Number(item.value) || 0, 0));
  const maxDataVal = Math.max(...rawValues, refValue ?? 0, 1);
  const yMax = maxDataVal * 1.15;
  const unit = chart.unit || '';

  const formatVal = (val) => {
    if (typeof chart.formatValue === 'function') return String(chart.formatValue(val));
    const rounded = Number.isInteger(val) ? val.toLocaleString() : val.toLocaleString(undefined, { maximumFractionDigits: 1 });
    return unit ? `${rounded}${unit}` : rounded;
  };

  // Horizontal gridlines & Y-axis ticks (4 steps)
  const ticks = 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  for (let i = 0; i <= ticks; i += 1) {
    const ratio = i / ticks;
    const tickY = plotBottom - ratio * plotHeight;
    const tickVal = Math.round(ratio * yMax);

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(plotLeft, tickY, plotRight, tickY);

    doc.setTextColor(...COLORS.slate);
    doc.text(formatVal(tickVal), plotLeft - 2, tickY + 1.5, { align: 'right' });
  }

  // Axes
  doc.setDrawColor(...COLORS.border);
  doc.setLineWidth(0.35);
  doc.line(plotLeft, plotTop, plotLeft, plotBottom);
  doc.line(plotLeft, plotBottom, plotRight, plotBottom);

  // Bars
  const visibleItems = items.slice(0, 16);
  const slotWidth = plotWidth / visibleItems.length;
  const barWidth = Math.min(Math.max(slotWidth * 0.56, 4), 22);

  visibleItems.forEach((item, idx) => {
    const val = Math.max(Number(item.value) || 0, 0);
    const barHeight = (val / yMax) * plotHeight;
    const centerX = plotLeft + slotWidth * idx + slotWidth / 2;
    const barX = centerX - barWidth / 2;
    const barY = plotBottom - barHeight;

    let fillColor = COLORS.navyLight;
    if (Array.isArray(item.color) && item.color.length === 3) {
      fillColor = item.color;
    } else if (item.danger || (refValue !== null && val > refValue)) {
      fillColor = COLORS.danger;
    } else if (item.warn) {
      fillColor = COLORS.warn;
    }

    doc.setFillColor(...fillColor);
    if (barHeight > 0.2) {
      doc.rect(barX, barY, barWidth, barHeight, 'F');
    }

    // Value label above bar
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLORS.slateDark);
    doc.text(formatVal(val), centerX, Math.max(barY - 1.5, plotTop + 2), { align: 'center' });

    // Category label below axis
    const rawLabel = String(item.label || '');
    const maxChars = Math.max(Math.floor(slotWidth / 1.7), 6);
    const shortLabel = rawLabel.length > maxChars ? `${rawLabel.slice(0, maxChars - 1)}…` : rawLabel;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLORS.slateDark);
    doc.text(shortLabel, centerX, plotBottom + 4.5, { align: 'center' });
  });

  // Optional dashed reference line (e.g. 100% BOM plan)
  if (refValue !== null) {
    const refY = plotBottom - (refValue / yMax) * plotHeight;
    const refColor = Array.isArray(refLine.color) && refLine.color.length === 3 ? refLine.color : COLORS.danger;
    doc.setDrawColor(...refColor);
    doc.setLineWidth(0.45);
    if (typeof doc.setLineDashPattern === 'function') {
      doc.setLineDashPattern([2, 1.5], 0);
    }
    doc.line(plotLeft, refY, plotRight, refY);
    if (typeof doc.setLineDashPattern === 'function') {
      doc.setLineDashPattern([], 0);
    }

    const refLabel = refLine.label || `Target: ${formatVal(refValue)}`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...refColor);
    doc.text(refLabel, plotRight - 1, Math.max(refY - 1.5, plotTop + 2.5), { align: 'right' });
  }

  return y + chartBlockHeight + 5;
};

/**
 * Builds and returns a jsPDF document styled to the ELS CMMS Reports specification.
 */
export const buildReportPdf = async (report = {}) => {
  const orientation = report.orientation || 'landscape';
  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;

  const user = resolveCurrentUser(report);
  const generatedAt = report.generatedAt ? new Date(report.generatedAt) : new Date();
  const generatedStr = formatDateTime(generatedAt);

  // 1. Letterhead with ELS logo
  const logoDataUrl = report.logoDataUrl || (await loadLogoDataUrl(report.logoPath || '/els-logo.png'));
  const logoSize = 14;
  const headerTop = 10;

  if (logoDataUrl) {
    try {
      doc.addImage(logoDataUrl, 'PNG', marginX, headerTop, logoSize, logoSize);
    } catch {
      doc.setFillColor(...COLORS.navy);
      doc.roundedRect(marginX, headerTop, logoSize, logoSize, 2, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...COLORS.white);
      doc.text('ELS', marginX + logoSize / 2, headerTop + 8.5, { align: 'center' });
    }
  } else {
    doc.setFillColor(...COLORS.navy);
    doc.roundedRect(marginX, headerTop, logoSize, logoSize, 2, 2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.white);
    doc.text('ELS', marginX + logoSize / 2, headerTop + 8.5, { align: 'center' });
  }

  const textStartX = marginX + logoSize + 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...COLORS.navy);
  doc.text(COMPANY_NAME, textStartX, headerTop + 5.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...COLORS.slate);
  doc.text(SYSTEM_TITLE, textStartX, headerTop + 10.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...COLORS.slate);
  doc.text(`Generated ${generatedStr} by ${user.name} (${user.role})`, pageWidth - marginX, headerTop + 5.5, {
    align: 'right'
  });

  let cursorY = headerTop + logoSize + 3;
  doc.setDrawColor(...COLORS.navy);
  doc.setLineWidth(0.6);
  doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  cursorY += 6;

  // 2. Report title, subtitle, and active filter text
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...COLORS.navy);
  doc.text(String(report.title || 'Report'), marginX, cursorY);
  cursorY += 5;

  if (report.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...COLORS.slateDark);
    doc.text(String(report.subtitle), marginX, cursorY);
    cursorY += 4.5;
  }

  const filterText = report.filterText || report.filtersText || '';
  if (filterText) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.slate);
    const wrappedFilters = doc.splitTextToSize(`Filters: ${filterText}`, contentWidth);
    doc.text(wrappedFilters, marginX, cursorY);
    cursorY += wrappedFilters.length * 3.8 + 1.5;
  } else {
    cursorY += 1.5;
  }

  // 3. Summary KPI cards (with amber/red left border highlights for warn/danger)
  const summaryItems = Array.isArray(report.summary) ? report.summary : [];
  if (summaryItems.length > 0) {
    const gap = 3.5;
    const perRow = Math.min(summaryItems.length, 5);
    const cardHeight = 16;
    const cardWidth = (contentWidth - gap * (perRow - 1)) / perRow;

    summaryItems.forEach((kpi, idx) => {
      const colIdx = idx % perRow;
      if (colIdx === 0 && idx > 0) {
        cursorY += cardHeight + gap;
      }
      const x = marginX + colIdx * (cardWidth + gap);
      const isDanger = Boolean(kpi.danger || kpi.tone === 'danger');
      const isWarn = !isDanger && Boolean(kpi.warn || kpi.tone === 'warn');
      const accentColor = isDanger ? COLORS.danger : isWarn ? COLORS.warn : COLORS.navy;

      doc.setFillColor(...COLORS.rowAlt);
      doc.setDrawColor(...COLORS.border);
      doc.setLineWidth(0.25);
      doc.roundedRect(x, cursorY, cardWidth, cardHeight, 1.5, 1.5, 'FD');

      // Left highlight bar
      doc.setFillColor(...accentColor);
      doc.rect(x, cursorY, 1.8, cardHeight, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(...accentColor);
      doc.text(String(kpi.value ?? ''), x + 4.5, cursorY + 7.2, { maxWidth: cardWidth - 6 });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(...COLORS.slate);
      doc.text(String(kpi.label ?? ''), x + 4.5, cursorY + 12.6, { maxWidth: cardWidth - 6 });
    });

    cursorY += cardHeight + 5;
  }

  // 4. Optional native jsPDF vector bar chart
  if (report.chart) {
    cursorY = drawVectorBarChart(doc, report.chart, cursorY, marginX, contentWidth, pageHeight);
  }

  // 5. Navy-header table with right-aligned numeric columns, colored status text, and optional bold TOTAL row
  const columns = Array.isArray(report.columns) ? report.columns : [];
  const rows = Array.isArray(report.rows) ? report.rows : [];
  const bodyRows = rows.map((row) => columns.map((col) => String(getCellValue(col, row) ?? '')));
  const totalsRow = resolveTotalsRow(report, columns, rows);
  const totalRowIndex = totalsRow ? bodyRows.length : -1;
  if (totalsRow) {
    bodyRows.push(totalsRow);
  }

  const columnStyles = {};
  columns.forEach((col, idx) => {
    if (col.numeric || col.align === 'right') {
      columnStyles[idx] = { halign: 'right' };
    } else if (col.align === 'center') {
      columnStyles[idx] = { halign: 'center' };
    }
  });

  if (columns.length > 0) {
    autoTable(doc, {
      startY: cursorY,
      margin: { left: marginX, right: marginX, bottom: 18 },
      head: [columns.map((c) => c.label || '')],
      body: bodyRows,
      styles: {
        font: 'helvetica',
        fontSize: 8,
        cellPadding: 2.3,
        textColor: COLORS.slateDark,
        lineColor: [226, 232, 240],
        lineWidth: 0.15
      },
      headStyles: {
        fillColor: COLORS.navy,
        textColor: COLORS.white,
        fontStyle: 'bold'
      },
      alternateRowStyles: {
        fillColor: COLORS.rowAlt
      },
      columnStyles,
      didParseCell: (hookData) => {
        const col = columns[hookData.column.index];
        if (!col) return;

        // Right-align numeric column headers too
        if (hookData.section === 'head' && (col.numeric || col.align === 'right')) {
          hookData.cell.styles.halign = 'right';
        }

        if (hookData.section !== 'body') return;

        // Bold TOTAL row
        if (totalRowIndex >= 0 && hookData.row.index === totalRowIndex) {
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.fillColor = COLORS.navyTint;
          hookData.cell.styles.textColor = COLORS.navy;
          return;
        }

        // Colored status text
        const isStatusCol = Boolean(
          col.status ||
            col.badge ||
            /status|condition/i.test(String(col.label || ''))
        );
        if (isStatusCol) {
          const valKey = String(hookData.cell.raw ?? '').trim().toLowerCase();
          const statusColor = STATUS_TEXT_COLORS[valKey];
          if (statusColor) {
            hookData.cell.styles.textColor = statusColor;
            hookData.cell.styles.fontStyle = 'bold';
          }
        }
      }
    });

    cursorY = (doc.lastAutoTable?.finalY || cursorY) + 10;
  }

  // 6. Signature lines at the bottom
  const signatures =
    Array.isArray(report.signatures) && report.signatures.length > 0
      ? report.signatures
      : ['Prepared By', 'Reviewed By', 'Approved By'];

  const sigBlockHeight = 22;
  const footerReserve = 16;
  if (cursorY + sigBlockHeight > pageHeight - footerReserve) {
    doc.addPage();
    cursorY = 24;
  }

  const sigGap = 14;
  const sigWidth = (contentWidth - sigGap * (signatures.length - 1)) / signatures.length;
  const lineY = cursorY + 10;

  signatures.forEach((label, idx) => {
    const x = marginX + idx * (sigWidth + sigGap);
    doc.setDrawColor(...COLORS.slate);
    doc.setLineWidth(0.35);
    doc.line(x, lineY, x + sigWidth, lineY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...COLORS.navy);
    doc.text(String(label), x, lineY + 4.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...COLORS.slate);
    doc.text('Signature / Date', x, lineY + 8.5);
  });

  // 7. Confidential & Page X of Y footer on EVERY page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    const footerY = pageHeight - 9;

    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.25);
    doc.line(marginX, footerY - 3.5, pageWidth - marginX, footerY - 3.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLORS.slate);
    doc.text(FOOTER_CONFIDENTIAL, marginX, footerY);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, footerY, { align: 'right' });
  }

  return doc;
};

/**
 * Convenience wrapper that builds and triggers browser download of the PDF.
 */
export const exportReportPdf = async (report, filename) => {
  const doc = await buildReportPdf(report);
  const safeStem = (report?.title || 'Report').replace(/[^A-Za-z0-9]+/g, '_');
  const outName = filename || `ELS_${safeStem}_${new Date().toISOString().split('T')[0]}.pdf`;
  doc.save(outName.endsWith('.pdf') ? outName : `${outName}.pdf`);
  return doc;
};

export default buildReportPdf;
