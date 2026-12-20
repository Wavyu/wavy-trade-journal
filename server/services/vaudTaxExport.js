import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  buildCode128PageCode,
  buildEch0196Xml,
  buildMacroPdf417Segments,
  renderCode128Png,
  renderEch0196Pdf417Png,
} from './ech0196.js';

/**
 * Swiss Canton de Vaud (VaudTax) Year-End PDF & CSV Exporters.
 *
 * Uses pdf-lib standard Helvetica/HelveticaBold fonts (WinAnsi encoding), so every drawn
 * string passes through `toPdfText()` to preserve French accents while replacing symbols
 * outside WinAnsi (em-dashes, arrows, narrow spaces, checkmarks, etc.).
 */

const A4_PORTRAIT = [595.28, 841.89];
const A4_LANDSCAPE = [841.89, 595.28];
const MARGIN_X = 36;
const MARGIN_TOP = 38;
const MARGIN_BOTTOM = 42;

const COLORS = {
  navy: rgb(0.08, 0.16, 0.28),
  navyLight: rgb(0.14, 0.25, 0.4),
  slate: rgb(0.32, 0.37, 0.44),
  muted: rgb(0.48, 0.52, 0.58),
  ink: rgb(0.1, 0.12, 0.15),
  border: rgb(0.82, 0.85, 0.89),
  rowAlt: rgb(0.96, 0.97, 0.985),
  cardBg: rgb(0.95, 0.965, 0.985),
  emerald: rgb(0.06, 0.48, 0.26),
  emeraldBg: rgb(0.91, 0.97, 0.93),
  amber: rgb(0.65, 0.4, 0.03),
  amberBg: rgb(0.99, 0.95, 0.86),
  white: rgb(1, 1, 1),
  vdGreen: rgb(0.0, 0.46, 0.24),
};

export function toPdfText(input) {
  return String(input ?? '')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2192\u2794]/g, '->')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/[\u2022\u00B7]/g, '*')
    .replace(/[\u2713\u2714]/g, 'OK')
    .replace(/[\u2717\u2718]/g, 'X')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u00A0\u202F\u2009]/g, ' ')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

export function formatChf(amount) {
  const n = Number(amount);
  const safe = Number.isFinite(n) ? n : 0;
  const neg = safe < 0 ? '-' : '';
  const abs = Math.abs(safe).toFixed(2);
  const [intPart, decPart] = abs.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return `${neg}${grouped}.${decPart}`;
}

export function formatQty(q) {
  const n = Number(q);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

function formatDateFr(iso) {
  const s = String(iso || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s || '-';
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function truncateToWidth(text, font, size, maxWidth) {
  const clean = toPdfText(text);
  if (font.widthOfTextAtSize(clean, size) <= maxWidth) return clean;
  let trimmed = clean;
  while (trimmed.length > 1 && font.widthOfTextAtSize(`${trimmed}...`, size) > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}...`;
}

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[;"\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function csvNum(val, decimals = 2) {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(decimals) : (0).toFixed(decimals);
}

/**
 * Generates a UTF-8 BOM semicolon-delimited CSV tailored for Swiss Excel / VaudTax verification.
 */
export function buildVaudTaxCsv(statement) {
  const sum = statement?.summary || {};
  const c36 = statement?.circular36 || {};
  const lines = [];
  const row = (cols) => lines.push(cols.map(csvEscape).join(';'));

  // Section 1: RECAPITULATIF
  row(['SECTION', 'CHAMP', 'VALEUR_CHF', 'NOTES']);
  row(['RECAPITULATIF', 'Annee fiscale', statement.taxYear, `Canton ${statement.canton || 'VD'}`]);
  row(['RECAPITULATIF', 'Periode', `${statement.periodFrom} - ${statement.periodTo}`, `Compte IBKR ${statement.accountId}`]);
  row(['RECAPITULATIF', 'Contribuable', statement.client?.name || '', `Source change: ${statement.fxSource || 'ibkr'} (${statement.fxRateDate || ''})`]);
  row(['RECAPITULATIF', 'Liquidites au 31.12 (CHF)', csvNum(sum.totalCashTaxValueChf), 'Comptes et liquidites']);
  row(['RECAPITULATIF', 'Titres au 31.12 (CHF)', csvNum(sum.totalSecTaxValueChf), `${sum.openSecuritiesCount || 0} position(s) ouverte(s)`]);
  row(['RECAPITULATIF', 'Fortune mobiliere brute au 31.12 (CHF)', csvNum(sum.totalTaxValueChf), 'Total actifs']);
  row(['RECAPITULATIF', 'Dettes au 31.12 (CHF)', csvNum(sum.totalLiabilitiesChf), 'Soldes debiteurs / marge']);
  row(['RECAPITULATIF', 'Fortune nette au 31.12 (CHF)', csvNum(sum.netWealthChf), 'Actifs - Dettes']);
  row(['RECAPITULATIF', 'Interets debiteurs (CHF)', csvNum(sum.totalDebitInterestChf), 'Deductibles en interets passifs']);
  row(['RECAPITULATIF', 'Rendements bruts Col. A (avec IA 35%)', csvNum(sum.totalGrossRevenueAChf), 'Titres suisses']);
  row(['RECAPITULATIF', 'Rendements bruts Col. B (sans IA)', csvNum(sum.totalGrossRevenueBChf), 'Titres etrangers, interets, ICTax']);
  row(['RECAPITULATIF', 'Total rendements bruts (CHF)', csvNum(sum.totalGrossRevenueChf), 'Col. A + Col. B']);
  row(['RECAPITULATIF', 'Impot anticipe recuperable 35% (CHF)', csvNum(sum.totalWithHoldingTaxClaimChf), 'A recuperer via VaudTax']);
  row(['RECAPITULATIF', 'Credit impot etranger DA-1 (CHF)', csvNum(sum.totalDa1TaxCreditChf), sum.da1Eligible ? 'Eligible (>= CHF 100)' : 'Sous le seuil de CHF 100']);
  row(['RECAPITULATIF', 'Retenue USA supplementaire R-US (CHF)', csvNum(sum.totalRusAdditionalChf), 'Retenue excedant 15%']);
  row(['RECAPITULATIF', 'Revenus imputes ICTax ETF capitalisants (CHF)', csvNum(sum.totalImputedDividendChf), 'Deja inclus en Col. B']);
  row(['RECAPITULATIF', 'Circulaire 36 - Rotation du portefeuille', csvNum(c36.turnoverMultiple), c36.turnoverSafe ? 'OK (<= 5x)' : 'A verifier (> 5x)']);
  lines.push('');

  // Section 2: COMPTES_ET_DETTES
  row(['COMPTES_ET_DETTES', 'TYPE', 'LIBELLE', 'DEVISE', 'SOLDE_DEVISE', 'TAUX_CHF', 'VALEUR_FISCALE_CHF', 'INTERETS_CRED_CHF', 'INTERETS_DEB_CHF']);
  for (const acc of statement.bankAccounts || []) {
    row([
      'COMPTES_ET_DETTES',
      'COMPTE_ACTIF',
      acc.accountName,
      acc.currency,
      csvNum(acc.endingBalanceNative),
      csvNum(acc.fxRateToChf, 4),
      csvNum(acc.taxValueChf),
      csvNum(acc.creditInterestChf),
      csvNum(acc.debitInterestChf),
    ]);
  }
  for (const liab of statement.liabilities || []) {
    row([
      'COMPTES_ET_DETTES',
      'DETTE_MARGE',
      liab.name,
      liab.currency,
      csvNum(-Math.abs(liab.balanceNative || 0)),
      csvNum(liab.fxRateToChf, 4),
      csvNum(-Math.abs(liab.taxValueChf || 0)),
      '0.00',
      csvNum(liab.interestChf),
    ]);
  }
  lines.push('');

  // Section 3: ETAT_DES_TITRES
  row([
    'ETAT_DES_TITRES',
    'ISIN',
    'VALOR',
    'SYMBOLE',
    'DESIGNATION',
    'PAYS',
    'CATEGORIE',
    'DEVISE',
    'QTE_01_01',
    'QTE_31_12',
    'COURS_31_12',
    'TAUX_CHF',
    'VALEUR_FISCALE_CHF',
    'COL_A_BRUT_CHF',
    'COL_B_BRUT_CHF',
    'IA_35_CHF',
    'DA1_CHF',
    'RUS_CHF',
    'ICTAX_IMPUTE_CHF',
  ]);
  for (const sec of statement.securities || []) {
    row([
      'ETAT_DES_TITRES',
      sec.isin || '',
      sec.valor || '',
      sec.symbol || '',
      sec.name || '',
      sec.country || '',
      sec.category || '',
      sec.currency || '',
      formatQty(sec.openQty),
      formatQty(sec.endQty),
      csvNum(sec.endUnitPrice, 4),
      csvNum(sec.fxRateToChf, 4),
      csvNum(sec.taxValueChf),
      csvNum(sec.grossRevenueAChf),
      csvNum(sec.grossRevenueBChf),
      csvNum(sec.withHoldingTaxClaimChf),
      csvNum(sec.da1TaxCreditChf),
      csvNum(sec.rusAdditionalWithholdingChf),
      csvNum(sec.imputedDividendChf),
    ]);
  }
  lines.push('');

  // Section 4: DIVIDENDES_ET_DA1
  row([
    'DIVIDENDES_ET_DA1',
    'DATE',
    'SYMBOLE',
    'ISIN',
    'PAYS',
    'TYPE',
    'DESCRIPTION',
    'COLONNE',
    'DEVISE',
    'BRUT_DEVISE',
    'RETENUE_DEVISE',
    'TAUX_CHF',
    'BRUT_CHF',
    'COL_A_CHF',
    'COL_B_CHF',
    'IA_35_CHF',
    'DA1_CHF',
    'RUS_CHF',
    'NON_RECUP_CHF',
  ]);
  for (const sec of statement.securities || []) {
    for (const d of sec.dividends || []) {
      row([
        'DIVIDENDES_ET_DA1',
        d.date,
        sec.symbol,
        sec.isin || '',
        sec.country || '',
        d.type || 'DIVIDEND',
        d.description || '',
        d.column || 'B',
        d.currency || sec.currency,
        csvNum(d.grossNative),
        csvNum(d.withholdingNative),
        csvNum(d.fxRateToChf, 4),
        csvNum(d.grossChf),
        csvNum(d.grossRevenueA),
        csvNum(d.grossRevenueB),
        csvNum(d.withHoldingTaxClaim),
        csvNum(d.da1TaxCredit),
        csvNum(d.rusAdditionalWithholding),
        csvNum(d.nonRecoverableTax),
      ]);
    }
  }
  lines.push('');

  // Section 5: MUTATIONS
  row(['MUTATIONS', 'DATE', 'TYPE', 'SYMBOLE', 'ISIN', 'QUANTITE', 'PRIX_UNIT', 'DEVISE', 'MONTANT_DEVISE', 'FRAIS_DEVISE', 'DESCRIPTION']);
  const allMutations = [];
  for (const sec of statement.securities || []) {
    for (const m of sec.mutations || []) {
      allMutations.push({ sec, m });
    }
  }
  allMutations.sort((a, b) => a.m.date.localeCompare(b.m.date));
  for (const { sec, m } of allMutations) {
    row([
      'MUTATIONS',
      m.date,
      m.type,
      sec.symbol,
      sec.isin || '',
      formatQty(m.quantity),
      csvNum(m.unitPrice, 4),
      m.currency || sec.currency,
      csvNum(m.grossAmountNative),
      csvNum(m.feeNative),
      m.description || '',
    ]);
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Generates the French-formatted Canton de Vaud (VaudTax) État des titres PDF.
 * When `includeEch0196Barcodes` is true, embeds CODE 128C page barcodes on every page
 * and appends Landscape A4 eCH-0196 Macro PDF417 barcode sheets.
 */
export async function generateVaudTaxReportPdf(statement, { includeEch0196Barcodes = false } = {}) {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const taxYear = Number(statement?.taxYear) || new Date().getFullYear() - 1;
  const sum = statement?.summary || {};
  const c36 = statement?.circular36 || {};
  const canton = String(statement?.canton || 'VD').toUpperCase();
  const contentWidth = A4_PORTRAIT[0] - MARGIN_X * 2;

  const xml = buildEch0196Xml(statement);
  const macroSegments = includeEch0196Barcodes ? buildMacroPdf417Segments(xml) : [];

  const portraitPages = [];
  let page = null;
  let cursorY = 0;

  const drawText = (p, text, x, y, opts = {}) => {
    p.drawText(toPdfText(text), {
      x,
      y,
      size: opts.size ?? 8.5,
      font: opts.bold ? fontBold : font,
      color: opts.color ?? COLORS.ink,
    });
  };

  const drawRight = (p, text, rightX, y, opts = {}) => {
    const clean = toPdfText(text);
    const sz = opts.size ?? 8.5;
    const f = opts.bold ? fontBold : font;
    const w = f.widthOfTextAtSize(clean, sz);
    p.drawText(clean, {
      x: rightX - w,
      y,
      size: sz,
      font: f,
      color: opts.color ?? COLORS.ink,
    });
  };

  const addPortraitPage = (isFirst = false) => {
    const p = pdfDoc.addPage(A4_PORTRAIT);
    portraitPages.push(p);

    // Top thin Vaud green accent bar
    p.drawRectangle({
      x: 0,
      y: A4_PORTRAIT[1] - 6,
      width: A4_PORTRAIT[0],
      height: 6,
      color: COLORS.vdGreen,
    });

    if (isFirst) {
      drawText(p, 'RELEVÉ FISCAL - CANTON DE VAUD (VAUDTAX)', MARGIN_X, A4_PORTRAIT[1] - 32, {
        size: 14,
        bold: true,
        color: COLORS.navy,
      });
      drawText(
        p,
        `État des titres, comptes, dettes et rendements - Période fiscale ${taxYear}`,
        MARGIN_X,
        A4_PORTRAIT[1] - 47,
        { size: 9, color: COLORS.slate }
      );
      if (includeEch0196Barcodes) {
        p.drawRectangle({
          x: A4_PORTRAIT[0] - MARGIN_X - 108,
          y: A4_PORTRAIT[1] - 64,
          width: 108,
          height: 15,
          color: COLORS.emeraldBg,
          borderColor: COLORS.vdGreen,
          borderWidth: 0.6,
        });
        drawText(p, 'eCH-0196 v2.2 PDF417', A4_PORTRAIT[0] - MARGIN_X - 100, A4_PORTRAIT[1] - 59.5, {
          size: 7,
          bold: true,
          color: COLORS.vdGreen,
        });
      }
      p.drawLine({
        start: { x: MARGIN_X, y: A4_PORTRAIT[1] - 72 },
        end: { x: A4_PORTRAIT[0] - MARGIN_X, y: A4_PORTRAIT[1] - 72 },
        thickness: 0.8,
        color: COLORS.border,
      });
      cursorY = A4_PORTRAIT[1] - 88;
    } else {
      drawText(
        p,
        `Relevé fiscal Canton de Vaud ${taxYear} - Interactive Brokers (${statement.accountId || ''})`,
        MARGIN_X,
        A4_PORTRAIT[1] - 28,
        { size: 8, bold: true, color: COLORS.navy }
      );
      p.drawLine({
        start: { x: MARGIN_X, y: A4_PORTRAIT[1] - 36 },
        end: { x: A4_PORTRAIT[0] - MARGIN_X, y: A4_PORTRAIT[1] - 36 },
        thickness: 0.5,
        color: COLORS.border,
      });
      cursorY = A4_PORTRAIT[1] - 52;
    }

    page = p;
    return p;
  };

  const ensureSpace = (neededHeight) => {
    if (!page || cursorY - neededHeight < MARGIN_BOTTOM) {
      addPortraitPage(false);
    }
  };

  const drawSectionTitle = (title) => {
    ensureSpace(34);
    cursorY -= 8;
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - 14,
      width: contentWidth,
      height: 17,
      color: COLORS.navy,
    });
    drawText(page, title, MARGIN_X + 7, cursorY - 9, {
      size: 8.5,
      bold: true,
      color: COLORS.white,
    });
    cursorY -= 20;
  };

  const drawTableHeader = (columns, rowHeight = 15) => {
    ensureSpace(rowHeight + 14);
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - rowHeight,
      width: contentWidth,
      height: rowHeight,
      color: COLORS.cardBg,
      borderColor: COLORS.border,
      borderWidth: 0.5,
    });
    let x = MARGIN_X;
    for (const col of columns) {
      if (col.align === 'right') {
        drawRight(page, col.label, x + col.width - 4, cursorY - rowHeight + 5, {
          size: 7,
          bold: true,
          color: COLORS.navyLight,
        });
      } else {
        drawText(page, col.label, x + 4, cursorY - rowHeight + 5, {
          size: 7,
          bold: true,
          color: COLORS.navyLight,
        });
      }
      x += col.width;
    }
    cursorY -= rowHeight;
  };

  const drawTableRow = (columns, values, idx, { bold = false, height = 13.5, bg = null } = {}) => {
    if (cursorY - height < MARGIN_BOTTOM) {
      addPortraitPage(false);
      drawTableHeader(columns);
    }
    const fill = bg || (idx % 2 === 1 ? COLORS.rowAlt : null);
    if (fill) {
      page.drawRectangle({
        x: MARGIN_X,
        y: cursorY - height,
        width: contentWidth,
        height,
        color: fill,
      });
    }
    let x = MARGIN_X;
    columns.forEach((col, ci) => {
      const val = values[ci] ?? '';
      const sz = bold ? 7.2 : 6.9;
      if (col.align === 'right') {
        drawRight(page, String(val), x + col.width - 4, cursorY - height + 4.2, {
          size: sz,
          bold,
          color: COLORS.ink,
        });
      } else {
        const clipped = truncateToWidth(String(val), bold ? fontBold : font, sz, col.width - 7);
        drawText(page, clipped, x + 4, cursorY - height + 4.2, {
          size: sz,
          bold,
          color: COLORS.ink,
        });
      }
      x += col.width;
    });
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY - height },
      end: { x: MARGIN_X + contentWidth, y: cursorY - height },
      thickness: 0.35,
      color: COLORS.border,
    });
    cursorY -= height;
  };

  // --- PAGE 1: METADATA, FX RATES, SUMMARY, CIRCULAR 36 ---
  addPortraitPage(true);

  const clientFullName =
    [statement.client?.firstName, statement.client?.lastName].filter(Boolean).join(' ').trim() ||
    statement.client?.name ||
    'Contribuable';

  // Metadata Box (left) & FX Box (right)
  const metaBoxH = 66;
  const leftW = contentWidth * 0.61;
  const rightW = contentWidth - leftW - 10;
  page.drawRectangle({
    x: MARGIN_X,
    y: cursorY - metaBoxH,
    width: leftW,
    height: metaBoxH,
    color: COLORS.cardBg,
    borderColor: COLORS.border,
    borderWidth: 0.5,
  });
  drawText(page, 'Contribuable / Dépôt', MARGIN_X + 8, cursorY - 14, {
    size: 7.5,
    bold: true,
    color: COLORS.navy,
  });
  drawText(page, `Nom : ${clientFullName}`, MARGIN_X + 8, cursorY - 27, { size: 8 });
  drawText(
    page,
    `Établissement : ${statement.institutionName || 'Interactive Brokers'} (Dépôt ${statement.accountId || '-'})`,
    MARGIN_X + 8,
    cursorY - 39,
    { size: 8 }
  );
  drawText(
    page,
    `Période : ${formatDateFr(statement.periodFrom)} au ${formatDateFr(statement.periodTo)}   |   Canton : ${canton}`,
    MARGIN_X + 8,
    cursorY - 51,
    { size: 8 }
  );

  // FX Rates Box
  const fxX = MARGIN_X + leftW + 10;
  page.drawRectangle({
    x: fxX,
    y: cursorY - metaBoxH,
    width: rightW,
    height: metaBoxH,
    color: COLORS.cardBg,
    borderColor: COLORS.border,
    borderWidth: 0.5,
  });
  drawText(
    page,
    `Taux de change au 31.12 (${statement.fxSource || 'IBKR'})`,
    fxX + 8,
    cursorY - 14,
    { size: 7.5, bold: true, color: COLORS.navy }
  );
  const usedCurrencies = Array.from(
    new Set([
      ...(statement.bankAccounts || []).map((a) => a.currency),
      ...(statement.securities || []).map((s) => s.currency),
      ...(statement.liabilities || []).map((l) => l.currency),
    ])
  )
    .filter((c) => c && c !== 'CHF')
    .sort();
  if (usedCurrencies.length === 0) {
    drawText(page, 'Portefeuille intégralement en CHF (1.0000)', fxX + 8, cursorY - 30, { size: 7.5 });
  } else {
    usedCurrencies.slice(0, 3).forEach((ccy, i) => {
      const rate = Number(statement.fxRatesToChf?.[ccy] ?? 1).toFixed(4);
      drawText(page, `1 ${ccy} = ${rate} CHF`, fxX + 8, cursorY - 27 - i * 10.5, { size: 7.8 });
    });
  }
  drawText(
    page,
    `Date de référence : ${formatDateFr(statement.fxRateDate || statement.periodTo)}`,
    fxX + 8,
    cursorY - 56,
    { size: 6.8, color: COLORS.muted }
  );
  cursorY -= metaBoxH + 12;

  // Récapitulatif VaudTax Box
  drawSectionTitle('RÉCAPITULATIF POUR LA DÉCLARATION VAUDTAX (EN CHF)');
  const recapRows = [
    ['Comptes et liquidités au 31.12 (Fortune mobilière)', formatChf(sum.totalCashTaxValueChf), false],
    [`État des titres au 31.12 (${sum.openSecuritiesCount || 0} positions ouvertes)`, formatChf(sum.totalSecTaxValueChf), false],
    ['TOTAL FORTUNE MOBILIÈRE BRUTE (31.12)', formatChf(sum.totalTaxValueChf), true],
    ['Dettes / Solde débiteur sur marge au 31.12', sum.totalLiabilitiesChf > 0 ? `-${formatChf(sum.totalLiabilitiesChf)}` : '0.00', false],
    ['FORTUNE MOBILIÈRE NETTE', formatChf(sum.netWealthChf), true],
    ['Rendements bruts Colonne A (soumis à l\'impôt anticipé 35%)', formatChf(sum.totalGrossRevenueAChf), false],
    ['Rendements bruts Colonne B (sans impôt anticipé, incl. intérêts & ICTax)', formatChf(sum.totalGrossRevenueBChf), false],
    ['TOTAL RENDEMENTS BRUTS IMPOSABLES (Col. A + B)', formatChf(sum.totalGrossRevenueChf), true],
    ['Impôt anticipé suisse récupérable (35%)', formatChf(sum.totalWithHoldingTaxClaimChf), false],
    [
      `Imputation forfaitaire d'impôt DA-1 (${sum.da1Eligible ? 'éligible >= CHF 100' : 'sous le seuil de CHF 100'})`,
      formatChf(sum.totalDa1TaxCreditChf),
      false,
    ],
    ['Retenue supplémentaire USA (Formulaire R-US)', formatChf(sum.totalRusAdditionalChf), false],
    ['Intérêts passifs déductibles (intérêts débiteurs de marge)', formatChf(sum.totalDebitInterestChf), false],
  ];
  recapRows.forEach(([label, val, bold], idx) => {
    const h = bold ? 15 : 13.5;
    ensureSpace(h + 2);
    if (bold) {
      page.drawRectangle({
        x: MARGIN_X,
        y: cursorY - h,
        width: contentWidth,
        height: h,
        color: COLORS.cardBg,
      });
    } else if (idx % 2 === 1) {
      page.drawRectangle({
        x: MARGIN_X,
        y: cursorY - h,
        width: contentWidth,
        height: h,
        color: COLORS.rowAlt,
      });
    }
    drawText(page, label, MARGIN_X + 6, cursorY - h + 4.3, {
      size: bold ? 8 : 7.8,
      bold,
      color: bold ? COLORS.navy : COLORS.ink,
    });
    drawRight(page, `${val} CHF`, MARGIN_X + contentWidth - 6, cursorY - h + 4.3, {
      size: bold ? 8 : 7.8,
      bold,
      color: bold ? COLORS.navy : COLORS.ink,
    });
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY - h },
      end: { x: MARGIN_X + contentWidth, y: cursorY - h },
      thickness: bold ? 0.6 : 0.3,
      color: COLORS.border,
    });
    cursorY -= h;
  });

  if (Number(sum.accumulatingEtfWarningCount || 0) > 0) {
    cursorY -= 6;
    ensureSpace(24);
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - 22,
      width: contentWidth,
      height: 22,
      color: COLORS.amberBg,
      borderColor: COLORS.amber,
      borderWidth: 0.5,
    });
    drawText(
      page,
      `Attention : ${sum.accumulatingEtfWarningCount} ETF capitalisant(s) sans revenu ICTax saisi. Vérifiez ictax.admin.ch pour les revenus imposables.`,
      MARGIN_X + 7,
      cursorY - 13.5,
      { size: 7.3, bold: true, color: COLORS.amber }
    );
    cursorY -= 24;
  }

  // Circulaire 36 Check Table
  cursorY -= 4;
  drawSectionTitle('INDICATEURS CIRCULAIRE AFC N° 36 (INVESTISSEUR PRIVÉ VS. PROFESSIONNEL)');
  const c36Cols = [
    { label: 'Critère AFC (Circulaire n° 36)', width: contentWidth * 0.48 },
    { label: 'Constat sur la période', width: contentWidth * 0.34 },
    { label: 'Statut', width: contentWidth * 0.18, align: 'right' },
  ];
  drawTableHeader(c36Cols);
  drawTableRow(
    c36Cols,
    [
      '1. Durée de détention (>= 6 mois)',
      c36.holdingPeriodSafe ? 'Aucune vente < 180 jours détectée' : `${c36.shortHoldCount} titre(s) acheté(s) et revendu(s) < 180 j`,
      c36.holdingPeriodSafe ? 'OK' : 'A VERIFIER',
    ],
    0
  );
  drawTableRow(
    c36Cols,
    [
      '2. Volume des transactions (<= 5x la fortune initiale)',
      `${formatChf(c36.totalTurnoverChf)} CHF (${Number(c36.turnoverMultiple || 0).toFixed(2)}x)`,
      c36.turnoverSafe ? 'OK' : 'A VERIFIER',
    ],
    1
  );
  drawTableRow(
    c36Cols,
    [
      '3. Financement (intérêts passifs <= rendements)',
      `Intérêts ${formatChf(c36.totalDebitInterestChf)} vs. rend. ${formatChf(sum.totalGrossRevenueChf)}`,
      c36.noMarginFundingSafe ? 'OK' : 'A VERIFIER',
    ],
    2
  );
  drawTableRow(
    c36Cols,
    [
      '4. Produits dérivés (hors couverture)',
      c36.noDerivativesSafe ? 'Aucun dérivé détecté' : 'Options / Futures / CFD présents',
      c36.noDerivativesSafe ? 'OK' : 'A VERIFIER',
    ],
    3
  );
  drawTableRow(
    c36Cols,
    [
      'Plus-value / moins-value réalisée (info privée)',
      `${formatChf(c36.realizedPnlChf)} CHF (commissions ${formatChf(c36.commissionsChf)} CHF)`,
      'INFO',
    ],
    4,
    { bold: true }
  );

  // --- SECTION 1: COMPTES & DETTES ---
  cursorY -= 6;
  drawSectionTitle('1. COMPTES ET LIQUIDITÉS AU 31.12');
  const cashCols = [
    { label: 'Compte / Libellé', width: contentWidth * 0.34 },
    { label: 'Dev.', width: contentWidth * 0.08 },
    { label: 'Solde devise', width: contentWidth * 0.16, align: 'right' },
    { label: 'Taux CHF', width: contentWidth * 0.12, align: 'right' },
    { label: 'Valeur fiscale CHF', width: contentWidth * 0.16, align: 'right' },
    { label: 'Intérêts CHF', width: contentWidth * 0.14, align: 'right' },
  ];
  drawTableHeader(cashCols);
  (statement.bankAccounts || []).forEach((acc, i) => {
    drawTableRow(
      cashCols,
      [
        acc.accountName,
        acc.currency,
        formatChf(acc.endingBalanceNative),
        Number(acc.fxRateToChf || 1).toFixed(4),
        formatChf(acc.taxValueChf),
        formatChf(acc.creditInterestChf),
      ],
      i
    );
  });
  drawTableRow(
    cashCols,
    ['TOTAL LIQUIDITÉS', 'CHF', '', '', formatChf(sum.totalCashTaxValueChf), formatChf((statement.bankAccounts || []).reduce((s, a) => s + Number(a.creditInterestChf || 0), 0))],
    0,
    { bold: true, bg: COLORS.cardBg }
  );

  if ((statement.liabilities || []).length > 0) {
    cursorY -= 6;
    drawSectionTitle('DETTES ET INTÉRÊTS PASSIFS (MARGE)');
    const liabCols = [
      { label: 'Libellé de la dette', width: contentWidth * 0.42 },
      { label: 'Dev.', width: contentWidth * 0.08 },
      { label: 'Solde devise', width: contentWidth * 0.16, align: 'right' },
      { label: 'Dette CHF', width: contentWidth * 0.17, align: 'right' },
      { label: 'Intérêts CHF', width: contentWidth * 0.17, align: 'right' },
    ];
    drawTableHeader(liabCols);
    statement.liabilities.forEach((l, i) => {
      drawTableRow(
        liabCols,
        [l.name, l.currency, formatChf(-Math.abs(l.balanceNative || 0)), formatChf(l.taxValueChf), formatChf(l.interestChf)],
        i
      );
    });
  }

  // --- SECTION 2: ÉTAT DES TITRES ---
  cursorY -= 6;
  drawSectionTitle('2. ÉTAT DES TITRES AU 31.12');
  const secCols = [
    { label: 'ISIN / Valor', width: contentWidth * 0.17 },
    { label: 'Désignation du titre', width: contentWidth * 0.23 },
    { label: 'Pays', width: contentWidth * 0.05 },
    { label: 'Qté 01.01', width: contentWidth * 0.08, align: 'right' },
    { label: 'Qté 31.12', width: contentWidth * 0.08, align: 'right' },
    { label: 'Cours 31.12', width: contentWidth * 0.13, align: 'right' },
    { label: 'Val. fisc. CHF', width: contentWidth * 0.1, align: 'right' },
    { label: 'Rend. brut', width: contentWidth * 0.08, align: 'right' },
    { label: 'IA / DA-1', width: contentWidth * 0.08, align: 'right' },
  ];
  drawTableHeader(secCols);
  (statement.securities || []).forEach((sec, i) => {
    const idLabel = sec.valor ? `${sec.isin || sec.symbol} / ${sec.valor}` : sec.isin || sec.symbol;
    const taxClaim = Number(sec.withHoldingTaxClaimChf || 0) + Number(sec.da1TaxCreditChf || 0);
    drawTableRow(
      secCols,
      [
        idLabel,
        `${sec.symbol} - ${sec.name}`,
        sec.country || '-',
        formatQty(sec.openQty),
        formatQty(sec.endQty),
        sec.endQty > 0 ? `${sec.currency || ''} ${formatChf(sec.endUnitPrice)}` : '-',
        formatChf(sec.taxValueChf),
        formatChf(sec.totalGrossRevenueChf),
        formatChf(taxClaim),
      ],
      i
    );
  });
  drawTableRow(
    secCols,
    [
      '',
      'TOTAL ÉTAT DES TITRES',
      '',
      '',
      '',
      '',
      formatChf(sum.totalSecTaxValueChf),
      formatChf((statement.securities || []).reduce((s, x) => s + Number(x.totalGrossRevenueChf || 0), 0)),
      formatChf(Number(sum.totalWithHoldingTaxClaimChf || 0) + Number(sum.totalDa1TaxCreditChf || 0)),
    ],
    0,
    { bold: true, bg: COLORS.cardBg }
  );

  // --- SECTION 3: DIVIDENDES, ICTAX & DA-1 ---
  const divRows = [];
  for (const sec of statement.securities || []) {
    for (const d of sec.dividends || []) {
      divRows.push({ sec, d });
    }
  }
  divRows.sort((a, b) => a.d.date.localeCompare(b.d.date));

  cursorY -= 6;
  drawSectionTitle('3. DÉTAIL DES DIVIDENDES, REVENUS ICTAX ET IMPÔTS À LA SOURCE');
  if (divRows.length === 0) {
    ensureSpace(18);
    drawText(page, 'Aucun dividende ni revenu ICTax enregistré sur la période.', MARGIN_X + 6, cursorY - 11, {
      size: 7.5,
      color: COLORS.muted,
    });
    cursorY -= 16;
  } else {
    const divCols = [
      { label: 'Date', width: contentWidth * 0.1 },
      { label: 'Titre / ISIN', width: contentWidth * 0.2 },
      { label: 'Libellé', width: contentWidth * 0.24 },
      { label: 'Col.', width: contentWidth * 0.05 },
      { label: 'Brut CHF', width: contentWidth * 0.11, align: 'right' },
      { label: 'IA 35%', width: contentWidth * 0.1, align: 'right' },
      { label: 'DA-1 (15%)', width: contentWidth * 0.1, align: 'right' },
      { label: 'R-US / Exc.', width: contentWidth * 0.1, align: 'right' },
    ];
    drawTableHeader(divCols);
    divRows.forEach(({ sec, d }, i) => {
      const cleanDesc = String(d.description || d.type || '')
        .replace(/^[A-Z0-9._-]+\([A-Z]{2}[A-Z0-9]{10}\)\s*/i, '')
        .trim();
      drawTableRow(
        divCols,
        [
          formatDateFr(d.date),
          `${sec.symbol} (${sec.country})`,
          cleanDesc || d.description || d.type,
          d.column || 'B',
          formatChf(d.grossChf),
          formatChf(d.withHoldingTaxClaim),
          formatChf(d.da1TaxCredit),
          formatChf(Number(d.rusAdditionalWithholding || 0) + Number(d.nonRecoverableTax || 0)),
        ],
        i
      );
    });
    drawTableRow(
      divCols,
      [
        '',
        'TOTAL DIVIDENDES / ICTAX',
        '',
        '',
        formatChf((statement.securities || []).reduce((s, x) => s + Number(x.totalGrossRevenueChf || 0), 0)),
        formatChf(sum.totalWithHoldingTaxClaimChf),
        formatChf(sum.totalDa1TaxCreditChf),
        formatChf(Number(sum.totalRusAdditionalChf || 0) + Number(sum.totalNonRecoverableTaxChf || 0)),
      ],
      0,
      { bold: true, bg: COLORS.cardBg }
    );
  }

  // --- SECTION 4: MUTATIONS ---
  const mutRows = [];
  for (const sec of statement.securities || []) {
    for (const m of sec.mutations || []) {
      mutRows.push({ sec, m });
    }
  }
  mutRows.sort((a, b) => a.m.date.localeCompare(b.m.date));

  cursorY -= 6;
  drawSectionTitle('4. MUTATIONS / TRANSACTIONS DE L\'ANNÉE');
  if (mutRows.length === 0) {
    ensureSpace(18);
    drawText(page, 'Aucune transaction enregistrée sur la période.', MARGIN_X + 6, cursorY - 11, {
      size: 7.5,
      color: COLORS.muted,
    });
    cursorY -= 16;
  } else {
    const mutCols = [
      { label: 'Date', width: contentWidth * 0.11 },
      { label: 'Type', width: contentWidth * 0.13 },
      { label: 'Titre / ISIN', width: contentWidth * 0.28 },
      { label: 'Quantité', width: contentWidth * 0.11, align: 'right' },
      { label: 'Prix unit.', width: contentWidth * 0.12, align: 'right' },
      { label: 'Dev.', width: contentWidth * 0.06 },
      { label: 'Montant', width: contentWidth * 0.12, align: 'right' },
      { label: 'Frais', width: contentWidth * 0.07, align: 'right' },
    ];
    drawTableHeader(mutCols);
    mutRows.forEach(({ sec, m }, i) => {
      drawTableRow(
        mutCols,
        [
          formatDateFr(m.date),
          m.description || m.type,
          `${sec.symbol}${sec.isin ? ` (${sec.isin})` : ''}`,
          formatQty(m.quantity),
          formatChf(m.unitPrice),
          m.currency || sec.currency,
          formatChf(m.grossAmountNative),
          formatChf(m.feeNative),
        ],
        i
      );
    });
  }

  // Disclaimer box at end of last portrait page
  cursorY -= 10;
  ensureSpace(34);
  page.drawRectangle({
    x: MARGIN_X,
    y: cursorY - 28,
    width: contentWidth,
    height: 28,
    color: COLORS.cardBg,
    borderColor: COLORS.border,
    borderWidth: 0.5,
  });
  drawText(
    page,
    'Document généré localement par Wavy Trade Journal (WTJ) à partir des données Interactive Brokers. Ce document ne constitue pas un relevé bancaire certifié.',
    MARGIN_X + 7,
    cursorY - 11.5,
    { size: 6.5, color: COLORS.slate }
  );
  drawText(
    page,
    'Vérifiez les valeurs fiscales et dividendes sur ictax.admin.ch (ESTV) et conservez le relevé annuel officiel IBKR comme pièce justificative pour l\'ACI.',
    MARGIN_X + 7,
    cursorY - 21.5,
    { size: 6.5, color: COLORS.slate }
  );

  // --- OPTIONAL LANDSCAPE eCH-0196 BARCODE PAGES (6 Macro PDF417 barcodes per page) ---
  const barcodePages = [];
  if (includeEch0196Barcodes && macroSegments.length > 0) {
    const perPage = 6;
    const cols = 2;
    const rows = 3;
    const padX = 28;
    const topBarY = A4_LANDSCAPE[1] - 48;
    const areaH = topBarY - 38;
    const areaW = A4_LANDSCAPE[0] - padX * 2;
    const cellW = (areaW - 22) / cols;
    const cellH = (areaH - 24) / rows;

    const renderedPngs = await Promise.all(
      macroSegments.map((seg) => renderEch0196Pdf417Png(seg.rawText))
    );

    for (let i = 0; i < macroSegments.length; i += perPage) {
      const bp = pdfDoc.addPage(A4_LANDSCAPE);
      barcodePages.push(bp);
      const sheetIdx = Math.floor(i / perPage) + 1;
      const totalSheets = Math.ceil(macroSegments.length / perPage);

      bp.drawRectangle({
        x: 0,
        y: A4_LANDSCAPE[1] - 6,
        width: A4_LANDSCAPE[0],
        height: 6,
        color: COLORS.vdGreen,
      });
      drawText(
        bp,
        `Annexe codes-barres eCH-0196 v2.2.0 (Feuille ${sheetIdx}/${totalSheets}) - VaudTax ${taxYear}`,
        padX,
        A4_LANDSCAPE[1] - 28,
        { size: 11, bold: true, color: COLORS.navy }
      );
      drawText(
        bp,
        `Dépôt IBKR ${statement.accountId || ''} | ${macroSegments.length} segment(s) PDF417 (ZLIB, 13x35, EC-4)`,
        padX,
        A4_LANDSCAPE[1] - 40,
        { size: 7.5, color: COLORS.muted }
      );

      for (let j = 0; j < perPage && i + j < macroSegments.length; j += 1) {
        const seg = macroSegments[i + j];
        const pngBuf = renderedPngs[i + j];
        const embedded = await pdfDoc.embedPng(pngBuf);

        const col = j % cols;
        const rowIdx = Math.floor(j / cols);
        const boxX = padX + col * (cellW + 22);
        const boxY = topBarY - (rowIdx + 1) * cellH - rowIdx * 12;

        bp.drawRectangle({
          x: boxX,
          y: boxY,
          width: cellW,
          height: cellH,
          borderColor: COLORS.border,
          borderWidth: 0.5,
          color: COLORS.white,
        });
        drawText(
          bp,
          `PDF417 Segment ${seg.index + 1} / ${seg.total} (${seg.compressedBytes} B zlib)`,
          boxX + 6,
          boxY + cellH - 12,
          { size: 6.5, bold: true, color: COLORS.slate }
        );

        const maxImgW = cellW - 14;
        const maxImgH = cellH - 22;
        const scale = Math.min(maxImgW / embedded.width, maxImgH / embedded.height);
        const drawW = embedded.width * scale;
        const drawH = embedded.height * scale;

        bp.drawImage(embedded, {
          x: boxX + (cellW - drawW) / 2,
          y: boxY + 6 + (maxImgH - drawH) / 2,
          width: drawW,
          height: drawH,
        });
      }
    }
  }

  // Footers & optional CODE 128C page barcodes across ALL pages
  const allPages = [...portraitPages, ...barcodePages];
  const totalPages = allPages.length;

  for (let i = 0; i < totalPages; i += 1) {
    const p = allPages[i];
    const { width, height } = p.getSize();
    const isBarcodePage = i >= portraitPages.length;

    if (includeEch0196Barcodes) {
      const code16 = buildCode128PageCode(i + 1, totalPages, isBarcodePage);
      const codePng = await renderCode128Png(code16);
      const codeImg = await pdfDoc.embedPng(codePng);
      const targetH = 22;
      const targetW = (codeImg.width / codeImg.height) * targetH;
      p.drawImage(codeImg, {
        x: width - MARGIN_X - targetW,
        y: height - 10 - targetH,
        width: targetW,
        height: targetH,
      });
    }

    p.drawLine({
      start: { x: MARGIN_X, y: 26 },
      end: { x: width - MARGIN_X, y: 26 },
      thickness: 0.4,
      color: COLORS.border,
    });
    drawText(
      p,
      `Wavy Trade Journal - Relevé fiscal Canton de Vaud ${taxYear}`,
      MARGIN_X,
      15,
      { size: 6.8, color: COLORS.muted }
    );
    drawRight(p, `Page ${i + 1} / ${totalPages}`, width - MARGIN_X, 15, {
      size: 6.8,
      color: COLORS.muted,
    });
  }

  const pdfBytes = await pdfDoc.save();
  return {
    pdfBytes,
    xml,
    segmentCount: macroSegments.length,
    pageCount: totalPages,
  };
}
