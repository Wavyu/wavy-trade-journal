import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../server/index.js';
import {
  buildCode128PageCode,
  buildEch0196Xml,
  buildMacroPdf417Segments,
  decodeMacroPdf417Segments,
  renderCode128Png,
  renderEch0196Pdf417Png,
} from '../server/services/ech0196.js';
import { buildVaudTaxCsv, generateVaudTaxReportPdf, toPdfText } from '../server/services/vaudTaxExport.js';
import {
  buildSampleVaudIbkrFlexXml,
  parseIbkrTaxFlexXml,
  recomputeVaudTaxStatement,
} from '../server/services/vaudTaxParser.js';

describe('Canton de Vaud (VaudTax / eCH-0196) Year-End Tax Statement Generator', () => {
  it('parses full-year IBKR Flex XML, reconstructs opening qty, classifies CH IA vs US DA-1, and flags accumulating ETFs', () => {
    const xml = buildSampleVaudIbkrFlexXml(2025);
    const stmt = parseIbkrTaxFlexXml(xml);

    assert.equal(stmt.taxYear, 2025);
    assert.equal(stmt.accountId, 'U12345678');
    assert.equal(stmt.canton, 'VD');
    assert.equal(stmt.bankAccounts.length, 2); // CHF + USD
    assert.equal(stmt.liabilities.length, 0);

    const bySymbol = Object.fromEntries(stmt.securities.map((s) => [s.symbol, s]));
    assert.ok(bySymbol.NESN);
    assert.ok(bySymbol.AAPL);
    assert.ok(bySymbol.CSPX);
    assert.ok(bySymbol.NVDA);

    // Jan 1 opening quantity reconstruction
    assert.equal(bySymbol.NESN.openQty, 100);
    assert.equal(bySymbol.NESN.endQty, 120);
    assert.equal(bySymbol.AAPL.openQty, 100);
    assert.equal(bySymbol.AAPL.endQty, 150);
    assert.equal(bySymbol.CSPX.openQty, 60);
    assert.equal(bySymbol.CSPX.endQty, 80);
    assert.equal(bySymbol.NVDA.openQty, 0);
    assert.equal(bySymbol.NVDA.endQty, 0);

    // Swiss NESN 35% Impôt anticipé -> Colonne A
    assert.equal(bySymbol.NESN.grossRevenueAChf, 360);
    assert.equal(bySymbol.NESN.grossRevenueBChf, 0);
    assert.equal(bySymbol.NESN.withHoldingTaxClaimChf, 126);

    // US AAPL 15% US WHT -> Colonne B + DA-1 credit
    assert.equal(bySymbol.AAPL.grossRevenueAChf, 0);
    assert.ok(bySymbol.AAPL.grossRevenueBChf > 0);
    assert.ok(bySymbol.AAPL.da1TaxCreditChf > 0);
    assert.equal(bySymbol.AAPL.rusAdditionalWithholdingChf, 0);

    // Accumulating Irish UCITS ETF detection
    assert.equal(bySymbol.CSPX.category, 'FUND');
    assert.equal(bySymbol.CSPX.country, 'IE');
    assert.equal(bySymbol.CSPX.likelyAccumulatingEtf, true);
    assert.equal(bySymbol.CSPX.needsIctaxCheck, true);
    assert.equal(stmt.summary.accumulatingEtfWarningCount, 1);

    // Circular 36 flags short-hold NVDA trade (<180d: Feb 10 to Oct 15 is >180d actually -> safe!)
    assert.equal(stmt.circular36.holdingPeriodSafe, true);
    assert.equal(stmt.circular36.noDerivativesSafe, true);
    assert.equal(stmt.circular36.turnoverSafe, true);
    assert.equal(stmt.circular36.allCriteriaSafe, true);
  });

  it('applies ICTax imputed dividend & FX overrides and clears accumulating ETF warning', () => {
    const stmt = parseIbkrTaxFlexXml(buildSampleVaudIbkrFlexXml(2025));
    const prevRevB = stmt.summary.totalGrossRevenueBChf;

    const updated = recomputeVaudTaxStatement(stmt, {
      fxRatesToChf: { CHF: 1, USD: 0.91 },
      fxSource: 'ESTV/BAZG',
      fxRateDate: '2025-12-31',
      overrides: {
        IE00B5BMR087: {
          valor: '10737617',
          imputedDividendChf: 420.5,
        },
      },
    });

    const cspx = updated.securities.find((s) => s.symbol === 'CSPX');
    assert.equal(cspx.valor, '10737617');
    assert.equal(cspx.imputedDividendChf, 420.5);
    assert.equal(cspx.needsIctaxCheck, false);
    assert.equal(updated.summary.accumulatingEtfWarningCount, 0);
    assert.equal(updated.summary.totalImputedDividendChf, 420.5);
    assert.ok(updated.summary.totalGrossRevenueBChf > prevRevB + 400);
    assert.equal(updated.fxSource, 'ESTV/BAZG');
  });

  it('records negative margin cash balance and debit interest as liabilities', () => {
    const marginXml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse>
  <FlexStatement accountId="U99999999" fromDate="20250101" toDate="20251231">
    <AccountInformation accountId="U99999999" currency="CHF" name="Test Margin" />
    <CashReport>
      <CashReportCurrency currency="CHF" fxRateToBase="1" endingCash="10000.00" brokerInterest="0" toDate="20251231" />
      <CashReportCurrency currency="USD" fxRateToBase="0.9000" endingCash="-2000.00" brokerInterest="-150.00" toDate="20251231" />
    </CashReport>
    <OpenPositions />
    <Trades />
    <CashTransactions>
      <CashTransaction currency="USD" fxRateToBase="0.9000" dateTime="20251215" amount="-150.00" type="Broker Interest Paid" description="USD Debit Interest" levelOfDetail="DETAIL" />
    </CashTransactions>
  </FlexStatement>
</FlexQueryResponse>`;

    const stmt = parseIbkrTaxFlexXml(marginXml);
    assert.equal(stmt.bankAccounts.length, 1);
    assert.equal(stmt.liabilities.length, 1);
    assert.equal(stmt.summary.totalCashTaxValueChf, 10000);
    assert.equal(stmt.summary.totalLiabilitiesChf, 1800);
    assert.equal(stmt.summary.netWealthChf, 8200);
    assert.equal(stmt.summary.totalDebitInterestChf, 135);
    assert.equal(stmt.circular36.noMarginFundingSafe, false);
  });

  it('serializes valid eCH-0196 v2.2.0 XML with escaping and round-trips Macro PDF417 segments losslessly', () => {
    const stmt = parseIbkrTaxFlexXml(buildSampleVaudIbkrFlexXml(2025));
    const xml = buildEch0196Xml(stmt);

    assert.match(xml, /xmlns="http:\/\/www\.ech\.ch\/xmlns\/eCH-0196\/2"/);
    assert.match(xml, /canton="VD"/);
    assert.match(xml, /minorVersion="22"/);
    assert.match(xml, /<listOfBankAccounts\b/);
    assert.match(xml, /<listOfSecurities\b/);
    assert.match(xml, /<depot depotNumber="U12345678">/);
    assert.match(xml, /S&amp;P 500/);
    assert.match(xml, /isin="CH0038863350"/);
    assert.match(xml, /withHoldingTaxClaim="126\.00"/);
    // US AAPL dividend must carry DA-1 foreign treaty withholding in nonRecoverableTax
    assert.match(xml, /paymentDate="2025-05-16"[^>]*exchangeRate="0\.9010"[^>]*nonRecoverableTax="5\.07"/);
    assert.match(xml, /paymentDate="2025-11-14"[^>]*exchangeRate="0\.8850"[^>]*nonRecoverableTax="4\.98"/);

    // Default chunk size (single/few segments)
    const defaultSegs = buildMacroPdf417Segments(xml);
    assert.ok(defaultSegs.length >= 1);
    for (const seg of defaultSegs) {
      assert.ok(seg.codewords.length <= 422, `segment ${seg.index} exceeds 422 codewords: ${seg.codewords.length}`);
      assert.ok(seg.codewords.includes(928));
    }
    assert.equal(defaultSegs[defaultSegs.length - 1].codewords.at(-1), 922);
    assert.equal(decodeMacroPdf417Segments(defaultSegs), xml);

    // Forced multi-segment round-trip
    const multiSegs = buildMacroPdf417Segments(xml, { maxChunkBytes: 120 });
    assert.ok(multiSegs.length >= 4, `expected >= 4 segments, got ${multiSegs.length}`);
    assert.equal(decodeMacroPdf417Segments([...multiSegs].reverse()), xml);
  });

  it('generates readable PDF, eCH-0196 barcode PDF (with extra landscape barcode page), and BOM CSV', async () => {
    const stmt = parseIbkrTaxFlexXml(buildSampleVaudIbkrFlexXml(2025));

    // Sanity check WinAnsi sanitizer preserves French accents & strips unsupported symbols
    assert.equal(toPdfText('Été à Vaud — ≥ 100 → OK ✓'), 'Été à Vaud - >= 100 -> OK OK');

    // Barcode PNG smoke tests + verify eCH-0196 wide 1:2 element aspect ratio
    const segs = buildMacroPdf417Segments(buildEch0196Xml(stmt));
    const pdf417Png = await renderEch0196Pdf417Png(segs[0].rawText);
    assert.ok(pdf417Png.length > 500);
    const pngW = pdf417Png.readUInt32BE(16);
    const pngH = pdf417Png.readUInt32BE(20);
    assert.ok(pngW / pngH >= 3.5, `expected wide eCH-0196 PDF417 ratio >= 3.5, got ${(pngW / pngH).toFixed(2)}`);
    const code128Png = await renderCode128Png(buildCode128PageCode(1, 2, false));
    assert.ok(code128Png.length > 200);

    const plainPdf = await generateVaudTaxReportPdf(stmt, { includeEch0196Barcodes: false });
    assert.equal(Buffer.from(plainPdf.pdfBytes.slice(0, 5)).toString('ascii'), '%PDF-');

    const echPdf = await generateVaudTaxReportPdf(stmt, { includeEch0196Barcodes: true });
    assert.equal(Buffer.from(echPdf.pdfBytes.slice(0, 5)).toString('ascii'), '%PDF-');
    assert.ok(echPdf.segmentCount >= 1);

    const plainDoc = await PDFDocument.load(plainPdf.pdfBytes);
    const echDoc = await PDFDocument.load(echPdf.pdfBytes);
    assert.ok(
      echDoc.getPageCount() > plainDoc.getPageCount(),
      `expected barcode PDF (${echDoc.getPageCount()}p) > plain PDF (${plainDoc.getPageCount()}p)`
    );

    const csv = buildVaudTaxCsv(stmt);
    assert.equal(csv.charCodeAt(0), 0xfeff);
    for (const section of ['RECAPITULATIF', 'COMPTES_ET_DETTES', 'ETAT_DES_TITRES', 'DIVIDENDES_ET_DA1', 'MUTATIONS']) {
      assert.ok(csv.includes(section), `missing CSV section ${section}`);
    }
  });

  it('serves /api/tax/parse and all 4 export endpoints over HTTP', async () => {
    const app = createApp();
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const parseRes = await fetch(`${base}/api/tax/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ demo: true, taxYear: 2025, fetchOfficialFx: false }),
      });
      assert.equal(parseRes.status, 200);
      const { statement } = await parseRes.json();
      assert.equal(statement.taxYear, 2025);

      const pdfRes = await fetch(`${base}/api/tax/export/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statement }),
      });
      assert.equal(pdfRes.status, 200);
      assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

      const echPdfRes = await fetch(`${base}/api/tax/export/ech0196-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statement }),
      });
      assert.equal(echPdfRes.status, 200);
      assert.ok(Number(echPdfRes.headers.get('x-ech0196-segments')) >= 1);
      const echBuf = Buffer.from(await echPdfRes.arrayBuffer());
      assert.equal(echBuf.subarray(0, 5).toString('ascii'), '%PDF-');

      const xmlRes = await fetch(`${base}/api/tax/export/ech0196-xml`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statement }),
      });
      assert.equal(xmlRes.status, 200);
      assert.match(xmlRes.headers.get('content-type') || '', /application\/xml/);
      const xmlText = await xmlRes.text();
      assert.ok(xmlText.includes('<taxStatement'));

      const csvRes = await fetch(`${base}/api/tax/export/csv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statement }),
      });
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('ETAT_DES_TITRES'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
