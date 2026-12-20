import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { DATA_DIR } from '../db.js';
import { buildEch0196Xml } from '../services/ech0196.js';
import { fetchFlexStatement } from '../services/ibkrFlex.js';
import { buildVaudTaxCsv, generateVaudTaxReportPdf } from '../services/vaudTaxExport.js';
import {
  buildSampleVaudIbkrFlexXml,
  fetchOfficialSwissYearEndFxRates,
  parseIbkrTaxFlexXml,
  recomputeVaudTaxStatement,
} from '../services/vaudTaxParser.js';
import { readRawIbkrConfig } from './ibkr.js';

const router = Router();
const TAX_CONFIG_PATH = path.join(DATA_DIR, 'vaud-tax-config.json');

function defaultTaxConfig() {
  return {
    taxQueryId: '',
    canton: 'VD',
    firstName: '',
    lastName: '',
    overrides: {},
  };
}

function readTaxConfig() {
  try {
    if (!fs.existsSync(TAX_CONFIG_PATH)) return defaultTaxConfig();
    const raw = JSON.parse(fs.readFileSync(TAX_CONFIG_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return defaultTaxConfig();
    return {
      taxQueryId: typeof raw.taxQueryId === 'string' ? raw.taxQueryId.trim() : '',
      canton:
        typeof raw.canton === 'string' && /^[A-Z]{2}$/i.test(raw.canton.trim())
          ? raw.canton.trim().toUpperCase()
          : 'VD',
      firstName: typeof raw.firstName === 'string' ? raw.firstName.trim() : '',
      lastName: typeof raw.lastName === 'string' ? raw.lastName.trim() : '',
      overrides:
        raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)
          ? raw.overrides
          : {},
    };
  } catch {
    return defaultTaxConfig();
  }
}

function writeTaxConfig(updates = {}) {
  const current = readTaxConfig();
  const next = {
    taxQueryId:
      updates.taxQueryId !== undefined ? String(updates.taxQueryId || '').trim() : current.taxQueryId,
    canton:
      updates.canton !== undefined && /^[A-Z]{2}$/i.test(String(updates.canton).trim())
        ? String(updates.canton).trim().toUpperCase()
        : current.canton,
    firstName:
      updates.firstName !== undefined ? String(updates.firstName || '').trim() : current.firstName,
    lastName:
      updates.lastName !== undefined ? String(updates.lastName || '').trim() : current.lastName,
    overrides:
      updates.overrides && typeof updates.overrides === 'object' && !Array.isArray(updates.overrides)
        ? { ...current.overrides, ...updates.overrides }
        : current.overrides,
  };

  fs.mkdirSync(path.dirname(TAX_CONFIG_PATH), { recursive: true });
  const tmpPath = `${TAX_CONFIG_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpPath, TAX_CONFIG_PATH);
  return next;
}

function extractOverridesFromStatement(statement) {
  const map = {};
  for (const sec of statement?.securities || []) {
    const key = sec.isin || sec.key;
    if (!key) continue;
    const entry = {};
    if (sec.valor) entry.valor = String(sec.valor).trim();
    if (sec.country) entry.country = String(sec.country).trim().toUpperCase();
    if (sec.category) entry.category = String(sec.category).trim().toUpperCase();
    if (Number.isFinite(Number(sec.endUnitPrice)) && Number(sec.endUnitPrice) > 0) {
      entry.endUnitPrice = Number(sec.endUnitPrice);
    }
    if (Number.isFinite(Number(sec.imputedDividendChf)) && Number(sec.imputedDividendChf) > 0) {
      entry.imputedDividendChf = Number(sec.imputedDividendChf);
    }
    if (Object.keys(entry).length > 0) {
      map[key] = entry;
    }
  }
  return map;
}

router.get('/config', async (_req, res) => {
  try {
    const config = readTaxConfig();
    const ibkr = await readRawIbkrConfig();
    res.json({
      ...config,
      hasSavedIbkrToken: Boolean(ibkr && ibkr.token && !ibkr.portableLocked && !ibkr.tokenDecryptFailed),
      ibkrLocked: Boolean(ibkr?.portableLocked),
    });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to read Vaud Tax configuration.' });
  }
});

router.put('/config', (req, res) => {
  try {
    const updated = writeTaxConfig(req.body || {});
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Failed to save Vaud Tax configuration.' });
  }
});

router.post('/fx-rates', async (req, res) => {
  try {
    const taxYear = Number(req.body?.taxYear) || new Date().getFullYear() - 1;
    const fx = await fetchOfficialSwissYearEndFxRates(taxYear);
    res.json(fx);
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to fetch official Swiss FX rates.' });
  }
});

router.post('/parse', async (req, res) => {
  try {
    const {
      xml: uploadedXml,
      useSavedIbkr = false,
      queryId = '',
      demo = false,
      taxYear,
      fetchOfficialFx = true,
    } = req.body || {};

    const savedCfg = readTaxConfig();
    let xml = '';

    if (demo) {
      xml = buildSampleVaudIbkrFlexXml(Number(taxYear) || new Date().getFullYear() - 1);
    } else if (useSavedIbkr) {
      const ibkr = await readRawIbkrConfig();
      if (!ibkr || !ibkr.token) {
        return res.status(400).json({
          error: ibkr?.portableLocked
            ? 'Your IBKR Flex token is locked. Unlock it first in Settings -> IBKR Sync.'
            : 'No saved IBKR Flex token found. Save it in Settings -> IBKR Sync or upload an XML file instead.',
        });
      }
      const effectiveQueryId = String(queryId || savedCfg.taxQueryId || '').trim();
      if (!effectiveQueryId) {
        return res.status(400).json({
          error: 'Please enter your Full-Year IBKR Tax Flex Query ID.',
        });
      }
      xml = await fetchFlexStatement(ibkr.token, effectiveQueryId);
      if (effectiveQueryId !== savedCfg.taxQueryId) {
        writeTaxConfig({ taxQueryId: effectiveQueryId });
      }
    } else if (typeof uploadedXml === 'string' && uploadedXml.trim()) {
      xml = uploadedXml;
    } else {
      return res.status(400).json({
        error: 'Provide an IBKR Flex XML file, use your saved IBKR token, or load the sample year.',
      });
    }

    const parsedBase = parseIbkrTaxFlexXml(xml, {
      taxYear,
      canton: savedCfg.canton,
      firstName: savedCfg.firstName,
      lastName: savedCfg.lastName,
      overrides: demo ? {} : savedCfg.overrides,
    });

    let fxRatesToChf = parsedBase.inferredRatesToChf;
    let fxSource = 'ibkr';
    let fxRateDate = parsedBase.periodTo;

    if (fetchOfficialFx !== false) {
      const official = await fetchOfficialSwissYearEndFxRates(parsedBase.taxYear);
      if (official && official.source === 'ESTV/BAZG') {
        fxRatesToChf = {
          ...parsedBase.inferredRatesToChf,
          ...official.rates,
          CHF: 1,
        };
        fxSource = official.source;
        fxRateDate = official.rateDate;
      }
    }

    const statement = recomputeVaudTaxStatement(parsedBase, {
      fxRatesToChf,
      fxSource,
      fxRateDate,
      overrides: demo ? {} : savedCfg.overrides,
      client:
        savedCfg.firstName || savedCfg.lastName
          ? {
              firstName: savedCfg.firstName,
              lastName: savedCfg.lastName,
              name: [savedCfg.firstName, savedCfg.lastName].filter(Boolean).join(' '),
            }
          : null,
      canton: savedCfg.canton,
    });

    res.json({
      statement,
      rawXmlLength: xml.length,
      isDemo: Boolean(demo),
    });
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Failed to parse IBKR Flex XML for VaudTax.' });
  }
});

router.post('/recompute', (req, res) => {
  try {
    const {
      statement,
      fxRatesToChf,
      fxSource,
      fxRateDate,
      overrides = {},
      client,
      canton,
      saveOverrides = false,
    } = req.body || {};

    if (!statement || typeof statement !== 'object') {
      return res.status(400).json({ error: 'statement payload is required' });
    }

    const recomputed = recomputeVaudTaxStatement(statement, {
      fxRatesToChf,
      fxSource,
      fxRateDate,
      overrides,
      client,
      canton,
    });

    if (saveOverrides) {
      const updates = {};
      if (canton) updates.canton = canton;
      if (client && typeof client === 'object') {
        if (client.firstName !== undefined) updates.firstName = client.firstName;
        if (client.lastName !== undefined) updates.lastName = client.lastName;
      }
      updates.overrides = {
        ...extractOverridesFromStatement(recomputed),
        ...(overrides && typeof overrides === 'object' ? overrides : {}),
      };
      writeTaxConfig(updates);
    }

    res.json({ statement: recomputed });
  } catch (err) {
    res.status(400).json({ error: err?.message || 'Failed to recompute VaudTax statement.' });
  }
});

router.post('/export/pdf', async (req, res) => {
  try {
    const { statement } = req.body || {};
    if (!statement || typeof statement !== 'object') {
      return res.status(400).json({ error: 'statement payload is required' });
    }
    const clean = recomputeVaudTaxStatement(statement);
    const { pdfBytes } = await generateVaudTaxReportPdf(clean, { includeEch0196Barcodes: false });
    const filename = `VaudTax-Etat-des-Titres-${clean.taxYear}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to generate VaudTax PDF report.' });
  }
});

router.post('/export/ech0196-pdf', async (req, res) => {
  try {
    const { statement } = req.body || {};
    if (!statement || typeof statement !== 'object') {
      return res.status(400).json({ error: 'statement payload is required' });
    }
    const clean = recomputeVaudTaxStatement(statement);
    const { pdfBytes, segmentCount } = await generateVaudTaxReportPdf(clean, {
      includeEch0196Barcodes: true,
    });
    const filename = `eCH-0196-VaudTax-${clean.taxYear}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-ECH0196-Segments', String(segmentCount));
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to generate eCH-0196 barcode PDF.' });
  }
});

router.post('/export/ech0196-xml', (req, res) => {
  try {
    const { statement } = req.body || {};
    if (!statement || typeof statement !== 'object') {
      return res.status(400).json({ error: 'statement payload is required' });
    }
    const clean = recomputeVaudTaxStatement(statement);
    const xml = buildEch0196Xml(clean);
    const filename = `eCH-0196-VaudTax-${clean.taxYear}.xml`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(xml);
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to generate eCH-0196 XML.' });
  }
});

router.post('/export/csv', (req, res) => {
  try {
    const { statement } = req.body || {};
    if (!statement || typeof statement !== 'object') {
      return res.status(400).json({ error: 'statement payload is required' });
    }
    const clean = recomputeVaudTaxStatement(statement);
    const csv = buildVaudTaxCsv(clean);
    const filename = `VaudTax-Etat-des-Titres-${clean.taxYear}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to generate VaudTax CSV.' });
  }
});

export default router;
