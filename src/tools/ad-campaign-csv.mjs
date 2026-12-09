/**
 * Tool 4: audit_ad_campaign_csv
 * Prototype-safe RFC-4180 CSV/TSV/semicolon auditor for Meta Ads, Google Ads, and TikTok Ads exports.
 * Computes exact BigInt integer-cent blended ROAS/CPA/CTR/CPC, flags wasted spend, creative fatigue,
 * and unprofitable ROAS vs break-even threshold, and outputs prioritized kill/fix/scale reallocation actions.
 */

import {
  DomainError,
  bigIntToSafeNumber,
  centsToUsd,
  divRoundHalfUp,
  formatUsd,
  maxBigInt,
  parseDecimalToScaled,
  parseMoneyToCents,
  pctNumber,
  ratioNumber,
} from '../lib/money.mjs';
import { parseCsvInteger, parseSafeCsv, resolveColumnAlias } from '../lib/csv.mjs';

const COLUMN_ALIASES = {
  campaign: ['campaign', 'campaign_name', 'campaign_title', 'campaigns', 'campaign_id'],
  ad_set: [
    'ad_set',
    'ad_set_name',
    'adset',
    'adset_name',
    'ad_group',
    'ad_group_name',
    'adgroup',
    'adgroup_name',
  ],
  ad_name: ['ad_name', 'ad', 'creative', 'creative_name', 'ad_title', 'ad_headline'],
  platform: ['platform', 'channel', 'source', 'network', 'ad_platform', 'publisher_platform'],
  spend: [
    'spend',
    'amount_spent',
    'amount_spent_usd',
    'cost',
    'cost_usd',
    'ad_spend',
    'total_cost',
    'total_spend',
  ],
  revenue: [
    'revenue',
    'conversion_value',
    'conv_value',
    'purchase_conversion_value',
    'purchases_conversion_value',
    'total_conversion_value',
    'website_purchase_conversion_value',
    'complete_payment_value',
    'sales',
    'order_value',
  ],
  impressions: ['impressions', 'impr', 'imps', 'total_impressions'],
  clicks: ['clicks', 'link_clicks', 'outbound_clicks', 'all_clicks', 'clicks_all'],
  conversions: [
    'conversions',
    'purchases',
    'website_purchases',
    'results',
    'orders',
    'conv',
    'complete_payment',
    'total_complete_payment',
  ],
  frequency: ['frequency', 'freq', 'avg_frequency'],
  reach: ['reach', 'unique_reach'],
};

function inferDefaultPlatform(normalizedHeaders) {
  const set = new Set(normalizedHeaders);
  if (set.has('ad_set_name') || set.has('amount_spent_usd') || set.has('purchases_conversion_value')) {
    return 'meta';
  }
  if (set.has('ad_group') || set.has('conv_value') || set.has('cost')) {
    return 'google';
  }
  if (set.has('complete_payment') || set.has('complete_payment_value') || set.has('ad_group_name')) {
    return 'tiktok';
  }
  return 'unknown';
}

function normalizePlatformValue(raw, fallback) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return fallback;
  if (s.includes('meta') || s.includes('facebook') || s.includes('instagram') || s === 'fb' || s === 'ig') {
    return 'meta';
  }
  if (s.includes('google') || s.includes('youtube') || s.includes('pmax') || s.includes('shopping')) {
    return 'google';
  }
  if (s.includes('tiktok') || s === 'tt') {
    return 'tiktok';
  }
  return s.replace(/[^a-z0-9_-]+/g, '-').slice(0, 40) || fallback;
}

function parseOptionalFrequencyMilli(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a' || s.toLowerCase() === 'null') return null;
  const val = parseDecimalToScaled(s, 3, 'frequency');
  return val >= 0n ? val : null;
}

function parseCsvMoney(raw, fieldName) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a' || s.toLowerCase() === 'null') return 0n;
  return parseMoneyToCents(s, fieldName);
}

const ACTION_PRIORITY_ORDER = { kill: 0, fix: 1, scale: 2, hold: 3 };

export function auditAdCampaignCsv(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const delimiter = input.delimiter ?? 'auto';
  const breakEvenRoasScaled = parseDecimalToScaled(input.breakEvenRoas ?? 2.0, 4, 'breakEvenRoas');
  if (breakEvenRoasScaled <= 0n) {
    throw new DomainError('INVALID_ROAS_THRESHOLD', 'breakEvenRoas must be strictly greater than 0.');
  }

  const targetRoasScaled =
    input.targetRoas !== undefined && input.targetRoas !== null
      ? parseDecimalToScaled(input.targetRoas, 4, 'targetRoas')
      : divRoundHalfUp(breakEvenRoasScaled * 125n, 100n);
  if (targetRoasScaled < breakEvenRoasScaled) {
    throw new DomainError('INVALID_ROAS_THRESHOLD', 'targetRoas must be >= breakEvenRoas.');
  }

  const severeRoasFloorScaled = divRoundHalfUp(breakEvenRoasScaled * 70n, 100n); // < 70% of break-even = kill candidate
  const fatigueFreqMilli = parseDecimalToScaled(
    input.fatigueFrequencyThreshold ?? 3.5,
    3,
    'fatigueFrequencyThreshold',
  );
  if (fatigueFreqMilli <= 0n) {
    throw new DomainError('INVALID_THRESHOLD', 'fatigueFrequencyThreshold must be > 0.');
  }

  const fatigueCtrBps = parseDecimalToScaled(
    input.fatigueCtrPctThreshold ?? 1.0,
    2,
    'fatigueCtrPctThreshold',
  ); // 1.0% = 100n bps
  if (fatigueCtrBps < 0n) {
    throw new DomainError('INVALID_THRESHOLD', 'fatigueCtrPctThreshold cannot be negative.');
  }

  const minSpendForActionCents = parseMoneyToCents(
    input.minSpendForActionUsd ?? 25,
    'minSpendForActionUsd',
  );
  if (minSpendForActionCents < 0n) {
    throw new DomainError('NEGATIVE_AMOUNT', 'minSpendForActionUsd cannot be negative.');
  }

  const groupBy = String(input.groupBy ?? 'entity').trim().toLowerCase();
  if (!['entity', 'campaign', 'platform'].includes(groupBy)) {
    throw new DomainError('INVALID_GROUP_BY', 'groupBy must be one of: "entity", "campaign", "platform".');
  }

  const maxActions = input.maxActions ?? 50;
  if (!Number.isSafeInteger(maxActions) || maxActions < 1 || maxActions > 500) {
    throw new DomainError('INVALID_MAX_ACTIONS', 'maxActions must be an integer between 1 and 500.');
  }

  const parsed = parseSafeCsv(input.csvText, delimiter);
  const cols = {
    campaign: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.campaign),
    ad_set: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.ad_set),
    ad_name: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.ad_name),
    platform: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.platform),
    spend: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.spend),
    revenue: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.revenue),
    impressions: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.impressions),
    clicks: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.clicks),
    conversions: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.conversions),
    frequency: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.frequency),
    reach: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.reach),
  };

  if (!cols.spend) {
    throw new DomainError(
      'MISSING_REQUIRED_COLUMN',
      'CSV is missing a recognizable spend/cost column (e.g. "spend", "Amount spent (USD)", "cost").',
      { detectedHeaders: parsed.normalizedHeaders },
    );
  }
  if (!cols.campaign && !cols.ad_set && !cols.ad_name && !cols.platform) {
    throw new DomainError(
      'MISSING_REQUIRED_COLUMN',
      'CSV must contain at least one entity identifier column ("campaign", "ad_set", "ad_name", or "platform").',
      { detectedHeaders: parsed.normalizedHeaders },
    );
  }

  const fallbackPlatform = inferDefaultPlatform(parsed.normalizedHeaders);
  const entityMap = new Map();
  const platformMap = new Map();

  let rowsProcessed = 0;
  let skippedRows = 0;
  let totalSpendCents = 0n;
  let totalRevenueCents = 0n;
  let totalImpressions = 0n;
  let totalClicks = 0n;
  let totalConversions = 0n;

  for (let idx = 0; idx < parsed.rows.length; idx++) {
    const row = parsed.rows[idx];
    const campaignRaw = cols.campaign ? row[cols.campaign] : '';
    const adSetRaw = cols.ad_set ? row[cols.ad_set] : '';
    const adNameRaw = cols.ad_name ? row[cols.ad_name] : '';
    const platformVal = normalizePlatformValue(cols.platform ? row[cols.platform] : '', fallbackPlatform);

    // Skip export footer "Total" / "Summary" rows cleanly
    const campaignLower = campaignRaw.toLowerCase();
    if (
      (campaignLower === 'total' || campaignLower === 'grand total' || campaignLower === 'summary') &&
      !adSetRaw &&
      !adNameRaw
    ) {
      skippedRows++;
      continue;
    }

    const spendCents = parseCsvMoney(row[cols.spend], `row ${idx + 2} spend`);
    if (spendCents < 0n) {
      throw new DomainError('NEGATIVE_AMOUNT', `Row ${idx + 2} has negative spend (${row[cols.spend]}).`);
    }
    const revenueCents = cols.revenue ? parseCsvMoney(row[cols.revenue], `row ${idx + 2} revenue`) : 0n;
    const impressions = cols.impressions
      ? parseCsvInteger(row[cols.impressions], `row ${idx + 2} impressions`)
      : 0n;
    const clicks = cols.clicks ? parseCsvInteger(row[cols.clicks], `row ${idx + 2} clicks`) : 0n;
    const conversions = cols.conversions
      ? parseCsvInteger(row[cols.conversions], `row ${idx + 2} conversions`)
      : 0n;
    const reach = cols.reach ? parseCsvInteger(row[cols.reach], `row ${idx + 2} reach`) : 0n;
    const freqMilli = cols.frequency ? parseOptionalFrequencyMilli(row[cols.frequency]) : null;

    if (impressions < 0n || clicks < 0n || conversions < 0n || reach < 0n) {
      throw new DomainError('NEGATIVE_METRIC', `Row ${idx + 2} contains a negative impression/click/conversion/reach count.`);
    }

    rowsProcessed++;
    totalSpendCents += spendCents;
    totalRevenueCents += revenueCents;
    totalImpressions += impressions;
    totalClicks += clicks;
    totalConversions += conversions;

    // Platform roll-up
    let platAgg = platformMap.get(platformVal);
    if (!platAgg) {
      platAgg = {
        platform: platformVal,
        spendCents: 0n,
        revenueCents: 0n,
        impressions: 0n,
        clicks: 0n,
        conversions: 0n,
        wastedSpendCents: 0n,
        entityCount: 0,
      };
      platformMap.set(platformVal, platAgg);
    }
    platAgg.spendCents += spendCents;
    platAgg.revenueCents += revenueCents;
    platAgg.impressions += impressions;
    platAgg.clicks += clicks;
    platAgg.conversions += conversions;

    // Entity key based on groupBy
    const campaign = campaignRaw || '(unnamed campaign)';
    const adSet = groupBy === 'entity' ? adSetRaw : '';
    const adName = groupBy === 'entity' ? adNameRaw : '';
    const entityKey =
      groupBy === 'platform'
        ? platformVal
        : groupBy === 'campaign'
          ? `${platformVal}||${campaign}`
          : `${platformVal}||${campaign}||${adSet}||${adName}`;

    let agg = entityMap.get(entityKey);
    if (!agg) {
      agg = {
        entityKey,
        platform: platformVal,
        campaign: groupBy === 'platform' ? `All ${platformVal} campaigns` : campaign,
        adSet: adSet || null,
        adName: adName || null,
        rowCount: 0,
        spendCents: 0n,
        revenueCents: 0n,
        impressions: 0n,
        clicks: 0n,
        conversions: 0n,
        reach: 0n,
        weightedFreqNum: 0n,
        weightedFreqDen: 0n,
        simpleFreqSum: 0n,
        simpleFreqCount: 0n,
      };
      entityMap.set(entityKey, agg);
      platAgg.entityCount++;
    }

    agg.rowCount++;
    agg.spendCents += spendCents;
    agg.revenueCents += revenueCents;
    agg.impressions += impressions;
    agg.clicks += clicks;
    agg.conversions += conversions;
    agg.reach += reach;

    if (freqMilli !== null) {
      if (impressions > 0n) {
        agg.weightedFreqNum += freqMilli * impressions;
        agg.weightedFreqDen += impressions;
      }
      agg.simpleFreqSum += freqMilli;
      agg.simpleFreqCount += 1n;
    }
  }

  if (rowsProcessed === 0) {
    throw new DomainError('INSUFFICIENT_CSV_ROWS', 'No valid campaign rows remained after filtering summary rows.');
  }

  // Evaluate each aggregated entity with exact BigInt cross-multiplication
  let wastedSpendCents = 0n;
  let wastedEntityCount = 0;
  let fatiguedEntityCount = 0;
  let unprofitableEntityCount = 0;
  let scalableEntityCount = 0;
  let reclaimableBudgetCents = 0n;
  let atRiskBudgetCents = 0n;
  let scalableSpendCents = 0n;

  const evaluatedEntities = [];

  for (const agg of entityMap.values()) {
    const roas = agg.spendCents > 0n ? ratioNumber(agg.revenueCents, agg.spendCents, 2) : null;
    const cpaCents = agg.conversions > 0n ? divRoundHalfUp(agg.spendCents, agg.conversions) : null;
    const ctrPct = agg.impressions > 0n ? pctNumber(agg.clicks, agg.impressions, 2) : null;
    const cpcCents = agg.clicks > 0n ? divRoundHalfUp(agg.spendCents, agg.clicks) : null;

    // Derive exact frequency in milli-units
    let freqMilli = null;
    if (agg.weightedFreqDen > 0n) {
      freqMilli = divRoundHalfUp(agg.weightedFreqNum, agg.weightedFreqDen);
    } else if (agg.simpleFreqCount > 0n) {
      freqMilli = divRoundHalfUp(agg.simpleFreqSum, agg.simpleFreqCount);
    } else if (agg.reach > 0n && agg.impressions > 0n) {
      freqMilli = divRoundHalfUp(agg.impressions * 1000n, agg.reach);
    }
    const frequency = freqMilli !== null ? ratioNumber(freqMilli, 1000n, 2) : null;

    const flags = [];
    const reasons = [];

    const isWasted = agg.spendCents > 0n && agg.conversions === 0n;
    if (isWasted) {
      flags.push('WASTED_SPEND');
      wastedSpendCents += agg.spendCents;
      wastedEntityCount++;
      platformMap.get(agg.platform).wastedSpendCents += agg.spendCents;
      reasons.push(`Spent ${formatUsd(agg.spendCents)} with 0 conversions.`);
    }

    // Exact BigInt CTR check: clicks * 10_000 < impressions * fatigueCtrBps
    const isLowCtr = agg.impressions > 0n && agg.clicks * 10_000n < agg.impressions * fatigueCtrBps;
    const isFatigued = freqMilli !== null && freqMilli >= fatigueFreqMilli && isLowCtr;
    if (isFatigued) {
      flags.push('CREATIVE_FATIGUE');
      fatiguedEntityCount++;
      reasons.push(
        `Creative fatigue: frequency ${frequency} (>= ${ratioNumber(fatigueFreqMilli, 1000n, 2)}) with low CTR ${ctrPct}% (< ${ratioNumber(fatigueCtrBps, 100n, 2)}%).`,
      );
    }

    // Exact BigInt ROAS cross-multiplication (revenueCents * 10_000 vs spendCents * roasScaled)
    const isUnprofitable =
      agg.spendCents > 0n &&
      agg.conversions > 0n &&
      agg.revenueCents * 10_000n < agg.spendCents * breakEvenRoasScaled;
    const isSeverelyUnprofitable =
      isUnprofitable && agg.revenueCents * 10_000n < agg.spendCents * severeRoasFloorScaled;
    if (isUnprofitable) {
      flags.push('UNPROFITABLE_ROAS');
      unprofitableEntityCount++;
      reasons.push(
        `ROAS ${roas}x is below break-even ${ratioNumber(breakEvenRoasScaled, 10_000n, 2)}x.`,
      );
    }

    const meetsMinSpend = agg.spendCents >= minSpendForActionCents;
    const isHighPerformer =
      meetsMinSpend &&
      agg.conversions > 0n &&
      agg.revenueCents * 10_000n >= agg.spendCents * targetRoasScaled;

    let action = 'hold';
    let recommendation = 'Maintain current spend and monitor conversion trend.';

    if ((isWasted && meetsMinSpend) || (isSeverelyUnprofitable && meetsMinSpend)) {
      action = 'kill';
      reclaimableBudgetCents += agg.spendCents;
      recommendation = isWasted
        ? `Pause immediately and reallocate ${formatUsd(agg.spendCents)} to high-ROAS winners.`
        : `Pause or cut spend by 80%+; ROAS (${roas}x) is critically below break-even (${ratioNumber(breakEvenRoasScaled, 10_000n, 2)}x).`;
    } else if (isFatigued || isUnprofitable || isWasted) {
      action = 'fix';
      atRiskBudgetCents += agg.spendCents;
      if (isFatigued) {
        recommendation =
          'Rotate fresh creative hooks and expand audience to relieve frequency fatigue before scaling.';
      } else if (isUnprofitable) {
        recommendation =
          'Audit landing page, offer, or bid cap — ROAS is below break-even; tighten targeting or pause if unimproved.';
      } else {
        recommendation = `Zero conversions on ${formatUsd(agg.spendCents)} (below ${formatUsd(minSpendForActionCents)} kill cap); cap test budget or pause.`;
      }
    } else if (isHighPerformer) {
      action = 'scale';
      scalableEntityCount++;
      scalableSpendCents += agg.spendCents;
      flags.push('HIGH_PERFORMER');
      reasons.push(
        `ROAS ${roas}x meets/exceeds scale target ${ratioNumber(targetRoasScaled, 10_000n, 2)}x.`,
      );
      recommendation = `Increase budget by 20-30% incrementally using reclaimed wasted spend; ROAS ${roas}x beats ${ratioNumber(targetRoasScaled, 10_000n, 2)}x target.`;
    }

    // Impact score for deterministic prioritization (in cents)
    const impactCents =
      action === 'scale'
        ? maxBigInt(0n, agg.revenueCents - divRoundHalfUp(agg.spendCents * breakEvenRoasScaled, 10_000n))
        : agg.spendCents;

    evaluatedEntities.push({
      platform: agg.platform,
      campaign: agg.campaign,
      ...(agg.adSet ? { adSet: agg.adSet } : {}),
      ...(agg.adName ? { adName: agg.adName } : {}),
      action,
      flags,
      reasons,
      recommendation,
      spendCents: bigIntToSafeNumber(agg.spendCents),
      spendUsd: centsToUsd(agg.spendCents),
      revenueCents: bigIntToSafeNumber(agg.revenueCents),
      revenueUsd: centsToUsd(agg.revenueCents),
      impressions: bigIntToSafeNumber(agg.impressions),
      clicks: bigIntToSafeNumber(agg.clicks),
      conversions: bigIntToSafeNumber(agg.conversions),
      roas,
      cpaCents: cpaCents !== null ? bigIntToSafeNumber(cpaCents) : null,
      cpaUsd: cpaCents !== null ? centsToUsd(cpaCents) : null,
      ctrPct,
      cpcCents: cpcCents !== null ? bigIntToSafeNumber(cpcCents) : null,
      cpcUsd: cpcCents !== null ? centsToUsd(cpcCents) : null,
      frequency,
      _impactCents: impactCents,
      _entityKey: agg.entityKey,
    });
  }

  // Deterministic sorting: priority (kill -> fix -> scale -> hold), then descending impact, then entity key
  evaluatedEntities.sort((a, b) => {
    const pDiff = ACTION_PRIORITY_ORDER[a.action] - ACTION_PRIORITY_ORDER[b.action];
    if (pDiff !== 0) return pDiff;
    if (a._impactCents !== b._impactCents) return a._impactCents > b._impactCents ? -1 : 1;
    return a._entityKey < b._entityKey ? -1 : a._entityKey > b._entityKey ? 1 : 0;
  });

  const cleanEntity = ({ _impactCents, _entityKey, ...rest }) => rest;
  const actions = evaluatedEntities
    .filter((e) => e.action !== 'hold')
    .slice(0, maxActions)
    .map(cleanEntity);

  const byPlatform = [...platformMap.values()]
    .sort((a, b) => {
      if (a.spendCents !== b.spendCents) return a.spendCents > b.spendCents ? -1 : 1;
      return a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : 0;
    })
    .map((p) => {
      const cpaCents = p.conversions > 0n ? divRoundHalfUp(p.spendCents, p.conversions) : null;
      return {
        platform: p.platform,
        entityCount: p.entityCount,
        spendCents: bigIntToSafeNumber(p.spendCents),
        spendUsd: centsToUsd(p.spendCents),
        spendSharePct: pctNumber(p.spendCents, totalSpendCents, 2),
        revenueCents: bigIntToSafeNumber(p.revenueCents),
        revenueUsd: centsToUsd(p.revenueCents),
        conversions: bigIntToSafeNumber(p.conversions),
        roas: p.spendCents > 0n ? ratioNumber(p.revenueCents, p.spendCents, 2) : null,
        cpaCents: cpaCents !== null ? bigIntToSafeNumber(cpaCents) : null,
        cpaUsd: cpaCents !== null ? centsToUsd(cpaCents) : null,
        ctrPct: p.impressions > 0n ? pctNumber(p.clicks, p.impressions, 2) : null,
        wastedSpendCents: bigIntToSafeNumber(p.wastedSpendCents),
        wastedSpendUsd: centsToUsd(p.wastedSpendCents),
      };
    });

  const blendedRoas = totalSpendCents > 0n ? ratioNumber(totalRevenueCents, totalSpendCents, 2) : null;
  const blendedCpaCents = totalConversions > 0n ? divRoundHalfUp(totalSpendCents, totalConversions) : null;
  const blendedCtrPct = totalImpressions > 0n ? pctNumber(totalClicks, totalImpressions, 2) : null;
  const blendedCpcCents = totalClicks > 0n ? divRoundHalfUp(totalSpendCents, totalClicks) : null;
  const blendedCpmCents =
    totalImpressions > 0n ? divRoundHalfUp(totalSpendCents * 1000n, totalImpressions) : null;
  const wastedSpendSharePct =
    totalSpendCents > 0n ? pctNumber(wastedSpendCents, totalSpendCents, 2) : 0;

  const actionCounts = {
    kill: evaluatedEntities.filter((e) => e.action === 'kill').length,
    fix: evaluatedEntities.filter((e) => e.action === 'fix').length,
    scale: evaluatedEntities.filter((e) => e.action === 'scale').length,
    hold: evaluatedEntities.filter((e) => e.action === 'hold').length,
  };

  const structured = {
    meta: {
      delimiter: parsed.delimiter,
      rowsProcessed,
      skippedRows,
      uniqueEntities: evaluatedEntities.length,
      groupBy,
      blockedUnsafeHeaders: parsed.blockedHeaderCount,
      mappedColumns: cols,
      thresholds: {
        breakEvenRoas: ratioNumber(breakEvenRoasScaled, 10_000n, 2),
        targetRoas: ratioNumber(targetRoasScaled, 10_000n, 2),
        fatigueFrequencyThreshold: ratioNumber(fatigueFreqMilli, 1000n, 2),
        fatigueCtrPctThreshold: ratioNumber(fatigueCtrBps, 100n, 2),
        minSpendForActionCents: bigIntToSafeNumber(minSpendForActionCents),
      },
    },
    summary: {
      totalSpendCents: bigIntToSafeNumber(totalSpendCents),
      totalSpendUsd: centsToUsd(totalSpendCents),
      totalRevenueCents: bigIntToSafeNumber(totalRevenueCents),
      totalRevenueUsd: centsToUsd(totalRevenueCents),
      totalImpressions: bigIntToSafeNumber(totalImpressions),
      totalClicks: bigIntToSafeNumber(totalClicks),
      totalConversions: bigIntToSafeNumber(totalConversions),
      blendedRoas,
      blendedCpaCents: blendedCpaCents !== null ? bigIntToSafeNumber(blendedCpaCents) : null,
      blendedCpaUsd: blendedCpaCents !== null ? centsToUsd(blendedCpaCents) : null,
      blendedCtrPct,
      blendedCpcCents: blendedCpcCents !== null ? bigIntToSafeNumber(blendedCpcCents) : null,
      blendedCpcUsd: blendedCpcCents !== null ? centsToUsd(blendedCpcCents) : null,
      blendedCpmCents: blendedCpmCents !== null ? bigIntToSafeNumber(blendedCpmCents) : null,
      blendedCpmUsd: blendedCpmCents !== null ? centsToUsd(blendedCpmCents) : null,
      wastedSpendCents: bigIntToSafeNumber(wastedSpendCents),
      wastedSpendUsd: centsToUsd(wastedSpendCents),
      wastedSpendSharePct,
    },
    diagnostics: {
      wastedEntityCount,
      fatiguedEntityCount,
      unprofitableEntityCount,
      scalableEntityCount,
      actionCounts,
      reclaimableBudgetCents: bigIntToSafeNumber(reclaimableBudgetCents),
      reclaimableBudgetUsd: centsToUsd(reclaimableBudgetCents),
      atRiskBudgetCents: bigIntToSafeNumber(atRiskBudgetCents),
      atRiskBudgetUsd: centsToUsd(atRiskBudgetCents),
      scalableSpendCents: bigIntToSafeNumber(scalableSpendCents),
      scalableSpendUsd: centsToUsd(scalableSpendCents),
    },
    byPlatform,
    actions,
  };

  const summaryText = [
    `Ad Campaign Audit (${rowsProcessed} rows, ${evaluatedEntities.length} entities across ${byPlatform.length} platform${byPlatform.length === 1 ? '' : 's'}):`,
    `- Total Spend: ${formatUsd(totalSpendCents)} | Attributed Revenue: ${formatUsd(totalRevenueCents)} | Blended ROAS: ${blendedRoas ?? 'N/A'}x`,
    `- Blended CPA: ${blendedCpaCents !== null ? formatUsd(blendedCpaCents) : 'N/A'} | CTR: ${blendedCtrPct ?? 'N/A'}% | CPC: ${blendedCpcCents !== null ? formatUsd(blendedCpcCents) : 'N/A'}`,
    `- Wasted Spend (0 conversions): ${formatUsd(wastedSpendCents)} (${wastedSpendSharePct}% of total spend across ${wastedEntityCount} entities)`,
    `- Creative Fatigue Flags: ${fatiguedEntityCount} | Unprofitable ROAS Flags (< ${structured.meta.thresholds.breakEvenRoas}x): ${unprofitableEntityCount}`,
    `- Actions: ${actionCounts.kill} KILL (${formatUsd(reclaimableBudgetCents)} reclaimable), ${actionCounts.fix} FIX (${formatUsd(atRiskBudgetCents)} at risk), ${actionCounts.scale} SCALE, ${actionCounts.hold} HOLD`,
  ].join('\n');

  return { structured, summaryText };
}
