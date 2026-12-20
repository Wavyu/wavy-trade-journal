import zlib from 'node:zlib';
import bwipjs from 'bwip-js';

/**
 * Swiss eCH-0196 v2.2.0 XML Serializer & Macro PDF417 / CODE 128C Barcode Encoder.
 *
 * Verified against bwip-js: when `raw: true` is passed to `bcid: 'pdf417'`,
 * bwip-js automatically prepends the Symbol Length Descriptor, adds 900 padding,
 * and computes Reed-Solomon error correction codewords. The raw string therefore
 * contains ONLY Byte Compaction data codewords + the Macro PDF417 control block.
 */

const ECH0196_NAMESPACE = 'http://www.ech.ch/xmlns/eCH-0196/2';
const PDF417_COLUMNS = 13;
const PDF417_ROWS = 35;
const PDF417_EC_LEVEL = 4;
const MAX_CHUNK_BYTES_DEFAULT = 480; // 480 / 6 * 5 = 400 + 1 latch + 11 macro = 412 <= 422 max

function escapeXmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmt2(n) {
  const num = Number(n);
  return Number.isFinite(num) ? num.toFixed(2) : '0.00';
}

function fmt4(n) {
  const num = Number(n);
  return Number.isFinite(num) ? num.toFixed(4) : '0.0000';
}

function fmtQty(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(4)));
}

function sanitizeCategory(cat) {
  const up = String(cat || 'SHARE').toUpperCase();
  if (up === 'SHARE' || up === 'FUND' || up === 'BOND' || up === 'OTHER') return up;
  return 'OTHER';
}

function sanitizeIdPart(value, fallback = '0000') {
  const clean = String(value || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean || fallback;
}

function splitClientName(client) {
  const explicitFirst = String(client?.firstName || '').trim();
  const explicitLast = String(client?.lastName || '').trim();
  if (explicitFirst || explicitLast) {
    return {
      firstName: explicitFirst || '',
      lastName: explicitLast || 'Contribuable',
    };
  }
  const full = String(client?.name || '').trim();
  if (!full) {
    return { firstName: '', lastName: 'Contribuable' };
  }
  const parts = full.split(/\s+/);
  if (parts.length === 1) {
    return { firstName: '', lastName: parts[0] };
  }
  return {
    firstName: parts.slice(0, -1).join(' '),
    lastName: parts[parts.length - 1],
  };
}

function formatCreationTimestamp(date = new Date()) {
  const pad = (v) => String(v).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

/**
 * Generates an eCH-0196 v2.2.0 compliant XML string from a recomputed VaudTax statement.
 */
export function buildEch0196Xml(statement) {
  const taxYear = Number(statement?.taxYear) || new Date().getFullYear() - 1;
  const periodFrom = statement?.periodFrom || `${taxYear}-01-01`;
  const periodTo = statement?.periodTo || `${taxYear}-12-31`;
  const canton = String(statement?.canton || 'VD').toUpperCase();
  const accountId = String(statement?.accountId || 'U0000000').trim();
  const statementId = `CH-IBKR-${sanitizeIdPart(accountId)}-${taxYear}1231-01`;
  const creationDate = formatCreationTimestamp(
    statement?.creationDate ? new Date(statement.creationDate) : new Date()
  );
  const summary = statement?.summary || {};
  const { firstName, lastName } = splitClientName(statement?.client);
  const clientNumber = String(statement?.client?.clientNumber || accountId).trim();

  const bankAccounts = statement?.bankAccounts || [];
  const securities = statement?.securities || [];
  const liabilities = statement?.liabilities || [];

  const cashTaxValue = bankAccounts.reduce((s, a) => s + Number(a.taxValueChf || 0), 0);
  const cashRevA = bankAccounts.reduce((s, a) => s + Number(a.grossRevenueAChf || 0), 0);
  const cashRevB = bankAccounts.reduce((s, a) => s + Number(a.grossRevenueBChf || 0), 0);
  const cashWht = bankAccounts.reduce((s, a) => s + Number(a.withHoldingTaxClaimChf || 0), 0);

  const secTaxValue = securities.reduce((s, x) => s + Number(x.taxValueChf || 0), 0);
  const secRevA = securities.reduce((s, x) => s + Number(x.grossRevenueAChf || 0), 0);
  const secRevB = securities.reduce((s, x) => s + Number(x.grossRevenueBChf || 0), 0);
  const secWht = securities.reduce((s, x) => s + Number(x.withHoldingTaxClaimChf || 0), 0);

  const totalTaxValue = Number(summary.totalTaxValueChf ?? cashTaxValue + secTaxValue);
  const totalGrossRevenueA = Number(summary.totalGrossRevenueAChf ?? cashRevA + secRevA);
  const totalGrossRevenueB = Number(summary.totalGrossRevenueBChf ?? cashRevB + secRevB);
  const totalWithHoldingTaxClaim = Number(summary.totalWithHoldingTaxClaimChf ?? cashWht + secWht);

  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<taxStatement xmlns="${ECH0196_NAMESPACE}"` +
      ` id="${escapeXmlAttr(statementId)}"` +
      ` creationDate="${escapeXmlAttr(creationDate)}"` +
      ` taxPeriod="${escapeXmlAttr(taxYear)}"` +
      ` periodFrom="${escapeXmlAttr(periodFrom)}"` +
      ` periodTo="${escapeXmlAttr(periodTo)}"` +
      ` country="CH"` +
      ` canton="${escapeXmlAttr(canton)}"` +
      ` minorVersion="22"` +
      ` totalTaxValue="${fmt2(totalTaxValue)}"` +
      ` totalGrossRevenueA="${fmt2(totalGrossRevenueA)}"` +
      ` totalGrossRevenueB="${fmt2(totalGrossRevenueB)}"` +
      ` totalWithHoldingTaxClaim="${fmt2(totalWithHoldingTaxClaim)}">`
  );

  // 1. Institution
  lines.push(
    `  <institution name="${escapeXmlAttr(statement?.institutionName || 'Interactive Brokers')}" />`
  );

  // 2. Client
  lines.push(
    `  <client clientNumber="${escapeXmlAttr(clientNumber)}"` +
      ` firstName="${escapeXmlAttr(firstName)}"` +
      ` lastName="${escapeXmlAttr(lastName)}" />`
  );

  // 3. List of Bank Accounts
  lines.push(
    `  <listOfBankAccounts` +
      ` totalTaxValue="${fmt2(cashTaxValue)}"` +
      ` totalGrossRevenueA="${fmt2(cashRevA)}"` +
      ` totalGrossRevenueB="${fmt2(cashRevB)}"` +
      ` totalWithHoldingTaxClaim="${fmt2(cashWht)}">`
  );
  for (const acc of bankAccounts) {
    lines.push(
      `    <bankAccount` +
        ` bankAccountNumber="${escapeXmlAttr(acc.id || `${accountId}-${acc.currency}`)}"` +
        ` bankAccountName="${escapeXmlAttr(acc.accountName || `Interactive Brokers - ${acc.currency}`)}"` +
        ` bankAccountCountry="US"` +
        ` bankAccountCurrency="${escapeXmlAttr(acc.currency)}"` +
        ` totalTaxValue="${fmt2(acc.taxValueChf)}"` +
        ` totalGrossRevenueA="${fmt2(acc.grossRevenueAChf)}"` +
        ` totalGrossRevenueB="${fmt2(acc.grossRevenueBChf)}"` +
        ` totalWithHoldingTaxClaim="${fmt2(acc.withHoldingTaxClaimChf)}">`
    );
    lines.push(
      `      <taxValue` +
        ` referenceDate="${escapeXmlAttr(periodTo)}"` +
        ` balanceCurrency="${escapeXmlAttr(acc.currency)}"` +
        ` balance="${fmt2(acc.endingBalanceNative)}"` +
        ` exchangeRate="${fmt4(acc.fxRateToChf)}"` +
        ` value="${fmt2(acc.taxValueChf)}" />`
    );
    if (Number(acc.creditInterestChf || 0) > 0) {
      lines.push(
        `      <payment` +
          ` paymentDate="${escapeXmlAttr(periodTo)}"` +
          ` amountCurrency="${escapeXmlAttr(acc.currency)}"` +
          ` amount="${fmt2(acc.creditInterestNative)}"` +
          ` exchangeRate="${fmt4(acc.fxRateToChf)}"` +
          ` grossRevenueA="0.00"` +
          ` grossRevenueB="${fmt2(acc.creditInterestChf)}"` +
          ` withHoldingTaxClaim="0.00"` +
          ` name="Intérêts créditeurs" />`
      );
    }
    lines.push('    </bankAccount>');
  }
  lines.push('  </listOfBankAccounts>');

  // 4. List of Securities
  lines.push(
    `  <listOfSecurities` +
      ` totalTaxValue="${fmt2(secTaxValue)}"` +
      ` totalGrossRevenueA="${fmt2(secRevA)}"` +
      ` totalGrossRevenueB="${fmt2(secRevB)}"` +
      ` totalWithHoldingTaxClaim="${fmt2(secWht)}">`
  );
  lines.push(`    <depot depotNumber="${escapeXmlAttr(accountId)}">`);

  securities.forEach((sec, idx) => {
    const positionId = idx + 1;
    const isin = /^[A-Z]{2}[A-Z0-9]{10}$/.test(String(sec.isin || '').trim().toUpperCase())
      ? String(sec.isin).trim().toUpperCase()
      : '';
    const valor = /^\d+$/.test(String(sec.valor || '').trim()) ? String(sec.valor).trim() : '';

    let secAttrs =
      ` positionId="${positionId}"` +
      ` country="${escapeXmlAttr(sec.country || 'US')}"` +
      ` currency="${escapeXmlAttr(sec.currency || 'USD')}"` +
      ` quotationType="PIECE"` +
      ` securityCategory="${sanitizeCategory(sec.category)}"` +
      ` securityName="${escapeXmlAttr(sec.name || sec.symbol)}"`;
    if (isin) secAttrs += ` isin="${escapeXmlAttr(isin)}"`;
    if (valor) secAttrs += ` valorNumber="${escapeXmlAttr(valor)}"`;
    secAttrs +=
      ` totalTaxValue="${fmt2(sec.taxValueChf)}"` +
      ` totalGrossRevenueA="${fmt2(sec.grossRevenueAChf)}"` +
      ` totalGrossRevenueB="${fmt2(sec.grossRevenueBChf)}"` +
      ` totalWithHoldingTaxClaim="${fmt2(sec.withHoldingTaxClaimChf)}"`;

    lines.push(`      <security${secAttrs}>`);

    if (Number(sec.endQty || 0) > 0) {
      lines.push(
        `        <taxValue` +
          ` referenceDate="${escapeXmlAttr(periodTo)}"` +
          ` quotationType="PIECE"` +
          ` quantity="${fmtQty(sec.endQty)}"` +
          ` balanceCurrency="${escapeXmlAttr(sec.currency || 'USD')}"` +
          ` unitPrice="${fmt4(sec.endUnitPrice)}"` +
          ` balance="${fmt2(sec.endMarketValueNative)}"` +
          ` exchangeRate="${fmt4(sec.fxRateToChf)}"` +
          ` value="${fmt2(sec.taxValueChf)}" />`
      );
    }

    if (Number(sec.openQty || 0) > 0) {
      lines.push(
        `        <stock` +
          ` referenceDate="${escapeXmlAttr(periodFrom)}"` +
          ` mutation="false"` +
          ` quotationType="PIECE"` +
          ` quantity="${fmtQty(sec.openQty)}"` +
          ` balanceCurrency="${escapeXmlAttr(sec.currency || 'USD')}"` +
          ` name="Solde initial" />`
      );
    }

    for (const m of sec.mutations || []) {
      lines.push(
        `        <stock` +
          ` referenceDate="${escapeXmlAttr(m.date)}"` +
          ` mutation="true"` +
          ` quotationType="PIECE"` +
          ` quantity="${fmtQty(m.quantity)}"` +
          ` balanceCurrency="${escapeXmlAttr(m.currency || sec.currency || 'USD')}"` +
          ` unitPrice="${fmt4(m.unitPrice)}"` +
          ` name="${escapeXmlAttr(m.description || m.type)}" />`
      );
    }

    for (const d of sec.dividends || []) {
      const exAttr = d.exDate ? ` exDate="${escapeXmlAttr(d.exDate)}"` : '';
      // In eCH-0196, foreign treaty withholding (which feeds Form DA-1) is carried in nonRecoverableTax.
      const echNonRecoverable = Number(d.da1TaxCredit || 0) + Number(d.nonRecoverableTax || 0);
      lines.push(
        `        <payment` +
          ` paymentDate="${escapeXmlAttr(d.date)}"${exAttr}` +
          ` quotationType="PIECE"` +
          ` quantity="${fmtQty(sec.endQty || sec.openQty || 0)}"` +
          ` amountCurrency="${escapeXmlAttr(d.currency || sec.currency || 'USD')}"` +
          ` amount="${fmt2(d.grossNative)}"` +
          ` exchangeRate="${fmt4(d.fxRateToChf)}"` +
          ` grossRevenueA="${fmt2(d.grossRevenueA)}"` +
          ` grossRevenueB="${fmt2(d.grossRevenueB)}"` +
          ` withHoldingTaxClaim="${fmt2(d.withHoldingTaxClaim)}"` +
          ` nonRecoverableTax="${fmt2(echNonRecoverable)}"` +
          ` additionalWithHoldingTaxUSA="${fmt2(d.rusAdditionalWithholding)}"` +
          ` name="${escapeXmlAttr(d.description || 'Dividende')}" />`
      );
    }

    lines.push('      </security>');
  });

  lines.push('    </depot>');
  lines.push('  </listOfSecurities>');

  // 5. List of Liabilities (only when margin debt or debit interest exists)
  if (liabilities.length > 0) {
    const liabTaxValue = liabilities.reduce((s, l) => s + Number(l.taxValueChf || 0), 0);
    const liabInterest = liabilities.reduce((s, l) => s + Number(l.interestChf || 0), 0);
    lines.push(
      `  <listOfLiabilities` +
        ` totalTaxValue="${fmt2(liabTaxValue)}"` +
        ` totalInterest="${fmt2(liabInterest)}">`
    );
    for (const liab of liabilities) {
      lines.push(
        `    <liabilityAccount` +
          ` bankAccountNumber="${escapeXmlAttr(liab.id)}"` +
          ` bankAccountName="${escapeXmlAttr(liab.name)}"` +
          ` bankAccountCountry="US"` +
          ` bankAccountCurrency="${escapeXmlAttr(liab.currency)}">`
      );
      lines.push(
        `      <taxValue` +
          ` referenceDate="${escapeXmlAttr(periodTo)}"` +
          ` balanceCurrency="${escapeXmlAttr(liab.currency)}"` +
          ` balance="${fmt2(liab.balanceNative)}"` +
          ` exchangeRate="${fmt4(liab.fxRateToChf)}"` +
          ` value="${fmt2(liab.taxValueChf)}" />`
      );
      if (Number(liab.interestChf || 0) > 0) {
        lines.push(
          `      <payment` +
            ` paymentDate="${escapeXmlAttr(periodTo)}"` +
            ` amountCurrency="${escapeXmlAttr(liab.currency)}"` +
            ` amount="${fmt2(liab.interestNative)}"` +
            ` exchangeRate="${fmt4(liab.fxRateToChf)}"` +
            ` grossRevenueA="0.00"` +
            ` grossRevenueB="0.00"` +
            ` withHoldingTaxClaim="0.00"` +
            ` name="Intérêts débiteurs" />`
        );
      }
      lines.push('    </liabilityAccount>');
    }
    lines.push('  </listOfLiabilities>');
  }

  lines.push('</taxStatement>');
  return lines.join('\n');
}

/**
 * ISO/IEC 15438 Byte Compaction mode encoder.
 * Uses latch 924 when length is an exact multiple of 6, else 901.
 * Every 6 bytes convert via BigInt base-256 -> base-900 into 5 codewords (MSB first).
 */
export function encodeBytesToPdf417Codewords(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const latch = bytes.length % 6 === 0 ? 924 : 901;
  const out = [latch];

  let offset = 0;
  while (offset + 6 <= bytes.length) {
    let val = 0n;
    for (let i = 0; i < 6; i += 1) {
      val = (val << 8n) + BigInt(bytes[offset + i]);
    }
    const chunk = new Array(5);
    for (let i = 4; i >= 0; i -= 1) {
      chunk[i] = Number(val % 900n);
      val /= 900n;
    }
    out.push(...chunk);
    offset += 6;
  }

  while (offset < bytes.length) {
    out.push(bytes[offset]);
    offset += 1;
  }

  return out;
}

/**
 * Exact inverse of `encodeBytesToPdf417Codewords` for round-trip verification.
 */
export function decodePdf417ByteCodewords(codewords) {
  if (!Array.isArray(codewords) || codewords.length === 0) {
    return Buffer.alloc(0);
  }
  const latch = codewords[0];
  if (latch !== 901 && latch !== 924) {
    throw new Error(`Expected Byte Compaction latch 901 or 924, got ${latch}`);
  }
  const data = codewords.slice(1);
  const out = [];

  let i = 0;
  while (i + 5 <= data.length) {
    let val = 0n;
    for (let k = 0; k < 5; k += 1) {
      val = val * 900n + BigInt(data[i + k]);
    }
    const six = new Array(6);
    for (let k = 5; k >= 0; k -= 1) {
      six[k] = Number(val & 0xffn);
      val >>= 8n;
    }
    out.push(...six);
    i += 5;
  }

  while (i < data.length) {
    out.push(data[i]);
    i += 1;
  }

  return Buffer.from(out);
}

/**
 * Compresses the XML with ZLIB (BEST_COMPRESSION) and splits it into Macro PDF417
 * structured-append codeword segments sized for 13 cols x 35 rows @ EC-Level 4.
 */
export function buildMacroPdf417Segments(
  xmlString,
  { fileIdCodewords = [196, 1, 1], maxChunkBytes = MAX_CHUNK_BYTES_DEFAULT } = {}
) {
  const utf8 = Buffer.from(String(xmlString || ''), 'utf8');
  const compressed = zlib.deflateSync(utf8, { level: zlib.constants.Z_BEST_COMPRESSION });

  const chunkSize = Math.max(6, Math.floor(maxChunkBytes / 6) * 6);
  const chunks = [];
  for (let offset = 0; offset < compressed.length; offset += chunkSize) {
    chunks.push(compressed.subarray(offset, Math.min(offset + chunkSize, compressed.length)));
  }
  if (chunks.length === 0) chunks.push(Buffer.alloc(0));

  const total = chunks.length;
  const totalEncoded = 100000 + total;
  const totalCw1 = Math.floor(totalEncoded / 900);
  const totalCw2 = totalEncoded % 900;

  return chunks.map((chunk, idx) => {
    const byteCodewords = encodeBytesToPdf417Codewords(chunk);
    const idxEncoded = 100000 + idx;
    const idxCw1 = Math.floor(idxEncoded / 900);
    const idxCw2 = idxEncoded % 900;

    const macroBlock = [
      928,
      idxCw1,
      idxCw2,
      ...fileIdCodewords,
      923,
      1,
      totalCw1,
      totalCw2,
      ...(idx === total - 1 ? [922] : []),
    ];

    const codewords = [...byteCodewords, ...macroBlock];
    const rawText = codewords.map((c) => `^${String(c).padStart(3, '0')}`).join('');
    return {
      index: idx,
      total,
      compressedBytes: chunk.length,
      codewords,
      rawText,
    };
  });
}

/**
 * Decodes Macro PDF417 segments produced by `buildMacroPdf417Segments` back into
 * the original UTF-8 XML string (used in unit tests to verify lossless round-trip).
 */
export function decodeMacroPdf417Segments(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error('No Macro PDF417 segments provided');
  }

  const parsed = segments.map((seg) => {
    const codewords = Array.isArray(seg)
      ? seg
      : Array.isArray(seg?.codewords)
      ? seg.codewords
      : String(seg?.rawText || seg || '')
          .split('^')
          .filter(Boolean)
          .map((s) => Number(s));

    const macroPos = codewords.indexOf(928);
    if (macroPos < 0) {
      throw new Error('Macro PDF417 marker (928) not found in segment');
    }

    const dataCodewords = codewords.slice(0, macroPos);
    const macro = codewords.slice(macroPos + 1);
    const idxVal = macro[0] * 900 + macro[1];
    const segmentIndex = idxVal - 100000;

    const optPos = macro.indexOf(923, 2);
    let expectedTotal = null;
    if (optPos >= 0 && macro[optPos + 1] === 1) {
      expectedTotal = macro[optPos + 2] * 900 + macro[optPos + 3] - 100000;
    }

    const isLast = macro[macro.length - 1] === 922;
    const chunkBuf = decodePdf417ByteCodewords(dataCodewords);
    return { segmentIndex, expectedTotal, isLast, chunkBuf };
  });

  parsed.sort((a, b) => a.segmentIndex - b.segmentIndex);

  if (parsed[0].expectedTotal !== null && parsed[0].expectedTotal !== parsed.length) {
    throw new Error(
      `Expected ${parsed[0].expectedTotal} Macro PDF417 segments, got ${parsed.length}`
    );
  }
  for (let i = 0; i < parsed.length; i += 1) {
    if (parsed[i].segmentIndex !== i) {
      throw new Error(`Missing or out-of-order segment index: expected ${i}, got ${parsed[i].segmentIndex}`);
    }
  }
  if (!parsed[parsed.length - 1].isLast) {
    throw new Error('Final Macro PDF417 segment is missing terminator codeword 922');
  }

  const combined = Buffer.concat(parsed.map((p) => p.chunkBuf));
  return zlib.inflateSync(combined).toString('utf8');
}

/**
 * Renders a single eCH-0196 Macro PDF417 barcode segment as a PNG buffer.
 */
export async function renderEch0196Pdf417Png(rawText) {
  // eCH-0196 Barcode Spec: 13 cols x 35 rows, EC-Level 4, 1:2 module aspect ratio (0.04cm x 0.08cm)
  return bwipjs.toBuffer({
    bcid: 'pdf417',
    text: rawText,
    raw: true,
    columns: PDF417_COLUMNS,
    rows: PDF417_ROWS,
    eclevel: PDF417_EC_LEVEL,
    rowmult: 2,
    scale: 2,
    paddingwidth: 6,
    paddingheight: 6,
    backgroundcolor: 'ffffff',
  });
}

/**
 * Builds the 16-digit eCH-0196 CODE 128C page tracking barcode value starting with "196".
 */
export function buildCode128PageCode(pageNumber, totalPages, isBarcodePage = false) {
  const p = String(Math.max(1, Math.min(999, Math.round(pageNumber)))).padStart(3, '0');
  const t = String(Math.max(1, Math.min(999, Math.round(totalPages)))).padStart(3, '0');
  const flag = isBarcodePage ? '1' : '0';
  return `19600000${flag}${p}${t}0`;
}

/**
 * Renders a 16-digit CODE 128C page barcode as a PNG buffer.
 */
export async function renderCode128Png(digits16) {
  return bwipjs.toBuffer({
    bcid: 'code128',
    text: String(digits16),
    scale: 2,
    height: 8,
    includetext: true,
    textsize: 8,
    paddingwidth: 4,
    paddingheight: 2,
    backgroundcolor: 'ffffff',
  });
}
