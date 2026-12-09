/**
 * Tool 6: analyze_cohort_rfm_csv
 * Deterministic RFC-4180 order-log CSV RFM engine:
 * - Exact BigInt integer-cent customer spend aggregation
 * - Exact BigInt Hazen quintile scoring (1-5) with tie mid-ranking
 * - 11 canonical DTC segments:
 *   Champions, Loyal, Potential Loyalist, Recent Customers, Promising,
 *   Need Attention, About to Sleep, At Risk, Cannot Lose Them, Hibernating, Lost
 * - Outputs segment counts, revenue share %, and priority win-back customers.
 */

import {
  DomainError,
  bigIntToSafeNumber,
  centsToUsd,
  divRoundHalfUp,
  formatUsd,
  parseMoneyToCents,
  pctNumber,
  ratioNumber,
} from '../lib/money.mjs';
import { parseSafeCsv, resolveColumnAlias } from '../lib/csv.mjs';

export const CANONICAL_RFM_SEGMENTS = [
  'Champions',
  'Loyal',
  'Potential Loyalist',
  'Recent Customers',
  'Promising',
  'Need Attention',
  'About to Sleep',
  'At Risk',
  'Cannot Lose Them',
  'Hibernating',
  'Lost',
];

const SEGMENT_ACTIONS = Object.freeze({
  Champions: 'Reward with VIP early access, referral perks, and ambassador drops; avoid heavy discounting.',
  Loyal: 'Upsell higher-margin bundles, subscription tiers, and review/UGC requests.',
  'Potential Loyalist': 'Nurture into repeat habit with second-purchase bundle offers and loyalty enrollment.',
  'Recent Customers': 'Run post-purchase onboarding, usage education, and 21-day replenishment reminders.',
  Promising: 'Send brand story proof and curated best-seller cross-sell recommendations.',
  'Need Attention': 'Trigger personalized replenishment or limited-time bundle before recency slips further.',
  'About to Sleep': 'Send soft re-engagement flow featuring new arrivals and social proof.',
  'At Risk': 'Launch multi-step win-back sequence (email + SMS) with targeted incentive before churn.',
  'Cannot Lose Them': 'Priority VIP win-back outreach: personal concierge check-in + exclusive credit or gift-with-purchase.',
  Hibernating: 'Test low-cost reactivation offer or sunset from high-frequency campaigns to protect deliverability.',
  Lost: 'Suppress from paid retargeting and move to quarterly low-touch reactivation or list sunset.',
});

const WIN_BACK_PRIORITY = Object.freeze({
  'Cannot Lose Them': 1,
  'At Risk': 2,
  'Need Attention': 3,
  'About to Sleep': 4,
});

const COLUMN_ALIASES = {
  customer_id: [
    'customer_id',
    'customer',
    'email',
    'customer_email',
    'buyer_id',
    'user_id',
    'client_id',
    'account_id',
    'member_id',
  ],
  order_date: [
    'order_date',
    'date',
    'created_at',
    'order_created_at',
    'purchased_at',
    'transaction_date',
    'paid_at',
    'timestamp',
  ],
  order_amount: [
    'order_amount',
    'amount',
    'total',
    'order_total',
    'revenue',
    'net_sales',
    'total_price',
    'subtotal',
    'gross_sales',
    'sales',
    'value',
  ],
  order_id: ['order_id', 'order_number', 'order_name', 'transaction_id', 'id', 'invoice_id'],
  status: ['status', 'financial_status', 'order_status', 'fulfillment_status'],
};

const EXCLUDED_STATUSES = new Set([
  'cancelled',
  'canceled',
  'voided',
  'refunded',
  'failed',
  'declined',
]);

const MS_PER_DAY = 86_400_000;

/**
 * Parse ISO YYYY-MM-DD, ISO timestamp, or US MM/DD/YYYY into deterministic UTC day index.
 */
function parseDateToUtcDay(raw, fieldName) {
  const s = String(raw ?? '').trim();
  if (!s) {
    throw new DomainError('INVALID_DATE', `Missing date value in ${fieldName}.`);
  }

  let year;
  let month;
  let day;

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    year = Number.parseInt(isoMatch[1], 10);
    month = Number.parseInt(isoMatch[2], 10);
    day = Number.parseInt(isoMatch[3], 10);
  } else {
    const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/);
    if (!usMatch) {
      throw new DomainError('INVALID_DATE', `Unrecognized date format in ${fieldName}: "${raw}". Expected YYYY-MM-DD.`);
    }
    month = Number.parseInt(usMatch[1], 10);
    day = Number.parseInt(usMatch[2], 10);
    year = Number.parseInt(usMatch[3], 10);
  }

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1970 || year > 2100) {
    throw new DomainError('INVALID_DATE', `Out-of-range calendar date in ${fieldName}: "${raw}".`);
  }

  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new DomainError('INVALID_DATE', `Invalid calendar date in ${fieldName}: "${raw}".`);
  }

  return Math.floor(utcMs / MS_PER_DAY);
}

function utcDayToIso(dayIndex) {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Assign exact BigInt Hazen quintile scores (1..5) with mid-ranking for ties.
 * `items` must be sorted WORST-TO-BEST according to `getMetric(item)` (BigInt).
 */
function assignHazenQuintiles(sortedItems, getMetric, setScore) {
  const n = sortedItems.length;
  if (n === 0) return;
  const nBig = BigInt(n);
  const den = 2n * nBig;

  let i = 0;
  while (i < n) {
    const metricVal = getMetric(sortedItems[i]);
    let j = i;
    while (j + 1 < n && getMetric(sortedItems[j + 1]) === metricVal) {
      j++;
    }
    // Mid-rank Hazen cumulative probability: p = (i + j + 1) / (2 * N)
    // Exact quintile = min(5, floor(5 * p) + 1) = min(5, floor(5 * (i + j + 1) / (2 * N)) + 1)
    const num = 5n * BigInt(i + j + 1);
    const rawQuintile = Number(num / den) + 1;
    const score = rawQuintile < 1 ? 1 : rawQuintile > 5 ? 5 : rawQuintile;

    for (let k = i; k <= j; k++) {
      setScore(sortedItems[k], score);
    }
    i = j + 1;
  }
}

/**
 * Deterministic 11-segment DTC RFM matrix over R (1..5) and FM = floor((F + M) / 2) (1..5).
 * Covers all 25 (R, FM) cells cleanly with zero gaps.
 */
export function classifyRfmSegment(rScore, fScore, mScore) {
  const fm = Math.floor((fScore + mScore) / 2);

  if (rScore === 5) {
    if (fm >= 4) return 'Champions';
    if (fm >= 2) return 'Potential Loyalist';
    return 'Recent Customers';
  }
  if (rScore === 4) {
    if (fm === 5) return 'Champions';
    if (fm === 4) return 'Loyal';
    if (fm >= 2) return 'Potential Loyalist';
    return 'Promising';
  }
  if (rScore === 3) {
    if (fm >= 4) return 'Loyal';
    if (fm === 3) return 'Need Attention';
    if (fm === 2) return 'About to Sleep';
    return 'Promising';
  }
  if (rScore === 2) {
    if (fm === 5) return 'Cannot Lose Them';
    if (fm >= 3) return 'At Risk';
    if (fm === 2) return 'Hibernating';
    return 'About to Sleep';
  }
  // rScore === 1
  if (fm >= 4) return 'Cannot Lose Them';
  if (fm === 3) return 'At Risk';
  if (fm === 2) return 'Hibernating';
  return 'Lost';
}

export function analyzeCohortRfmCsv(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const delimiter = input.delimiter ?? 'auto';
  const maxWinBackCustomers = input.maxWinBackCustomers ?? 20;
  if (!Number.isSafeInteger(maxWinBackCustomers) || maxWinBackCustomers < 1 || maxWinBackCustomers > 100) {
    throw new DomainError('INVALID_LIMIT', 'maxWinBackCustomers must be an integer between 1 and 100.');
  }

  const explicitAsOfDay =
    input.asOfDate !== undefined && input.asOfDate !== null && String(input.asOfDate).trim() !== ''
      ? parseDateToUtcDay(input.asOfDate, 'asOfDate')
      : null;

  const parsed = parseSafeCsv(input.csvText, delimiter);
  const cols = {
    customer_id: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.customer_id),
    order_date: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.order_date),
    order_amount: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.order_amount),
    order_id: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.order_id),
    status: resolveColumnAlias(parsed.normalizedHeaders, COLUMN_ALIASES.status),
  };

  const missingCols = [];
  if (!cols.customer_id) missingCols.push('customer_id (or email)');
  if (!cols.order_date) missingCols.push('order_date (or date/created_at)');
  if (!cols.order_amount) missingCols.push('order_amount (or total/revenue)');
  if (missingCols.length > 0) {
    throw new DomainError(
      'MISSING_REQUIRED_COLUMN',
      `Order CSV is missing required column(s): ${missingCols.join(', ')}.`,
      { detectedHeaders: parsed.normalizedHeaders },
    );
  }

  const validRecords = [];
  let excludedOrdersCount = 0;
  let maxOrderDay = -Infinity;

  for (let idx = 0; idx < parsed.rows.length; idx++) {
    const row = parsed.rows[idx];
    const customerId = row[cols.customer_id];
    if (!customerId) {
      throw new DomainError('MISSING_CUSTOMER_ID', `Row ${idx + 2} is missing a customer identifier.`);
    }

    if (cols.status) {
      const statusLower = row[cols.status].toLowerCase();
      if (EXCLUDED_STATUSES.has(statusLower)) {
        excludedOrdersCount++;
        continue;
      }
    }

    const orderDay = parseDateToUtcDay(row[cols.order_date], `row ${idx + 2} order_date`);
    if (explicitAsOfDay !== null && orderDay > explicitAsOfDay) {
      excludedOrdersCount++;
      continue;
    }

    const amountCents = parseMoneyToCents(row[cols.order_amount], `row ${idx + 2} order_amount`);
    if (amountCents < 0n) {
      excludedOrdersCount++;
      continue;
    }

    const orderId = cols.order_id && row[cols.order_id] ? row[cols.order_id] : `__row_${idx}`;
    if (orderDay > maxOrderDay) maxOrderDay = orderDay;

    validRecords.push({
      customerId,
      orderDay,
      amountCents,
      orderId,
    });
  }

  if (validRecords.length === 0) {
    throw new DomainError(
      'NO_VALID_ORDERS',
      'No valid non-cancelled orders remained for RFM analysis (check order dates against asOfDate and status column).',
    );
  }

  // Deterministic default asOfDate = maxOrderDay + 1 (never depends on wall-clock time)
  const asOfDay = explicitAsOfDay !== null ? explicitAsOfDay : maxOrderDay + 1;

  // Aggregate per customer using Map (prototype-safe)
  const customerMap = new Map();
  for (const rec of validRecords) {
    let cust = customerMap.get(rec.customerId);
    if (!cust) {
      cust = {
        customerId: rec.customerId,
        lastOrderDay: rec.orderDay,
        firstOrderDay: rec.orderDay,
        orderIds: new Set(),
        monetaryCents: 0n,
        rScore: 3,
        fScore: 3,
        mScore: 3,
        segment: 'Need Attention',
      };
      customerMap.set(rec.customerId, cust);
    }
    if (rec.orderDay > cust.lastOrderDay) cust.lastOrderDay = rec.orderDay;
    if (rec.orderDay < cust.firstOrderDay) cust.firstOrderDay = rec.orderDay;
    cust.orderIds.add(rec.orderId);
    cust.monetaryCents += rec.amountCents;
  }

  const customers = [...customerMap.values()].map((c) => ({
    customerId: c.customerId,
    recencyDays: asOfDay - c.lastOrderDay,
    lastOrderDate: utcDayToIso(c.lastOrderDay),
    firstOrderDate: utcDayToIso(c.firstOrderDay),
    frequency: c.orderIds.size,
    monetaryCents: c.monetaryCents,
    rScore: 3,
    fScore: 3,
    mScore: 3,
    segment: 'Need Attention',
  }));

  // 1. Recency Hazen quintiles (WORST = highest recencyDays -> BEST = lowest recencyDays)
  const byRecency = [...customers].sort((a, b) => {
    if (b.recencyDays !== a.recencyDays) return b.recencyDays - a.recencyDays;
    return a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0;
  });
  assignHazenQuintiles(
    byRecency,
    (c) => BigInt(c.recencyDays),
    (c, score) => {
      c.rScore = score;
    },
  );

  // 2. Frequency Hazen quintiles (WORST = lowest frequency -> BEST = highest frequency)
  const byFrequency = [...customers].sort((a, b) => {
    if (a.frequency !== b.frequency) return a.frequency - b.frequency;
    return a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0;
  });
  assignHazenQuintiles(
    byFrequency,
    (c) => BigInt(c.frequency),
    (c, score) => {
      c.fScore = score;
    },
  );

  // 3. Monetary Hazen quintiles (WORST = lowest monetaryCents -> BEST = highest monetaryCents)
  const byMonetary = [...customers].sort((a, b) => {
    if (a.monetaryCents !== b.monetaryCents) return a.monetaryCents < b.monetaryCents ? -1 : 1;
    return a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0;
  });
  assignHazenQuintiles(
    byMonetary,
    (c) => c.monetaryCents,
    (c, score) => {
      c.mScore = score;
    },
  );

  // Classify customers into the 11 canonical DTC segments & roll up exact BigInt segment stats
  const segmentAggs = new Map();
  for (const segName of CANONICAL_RFM_SEGMENTS) {
    segmentAggs.set(segName, {
      segment: segName,
      customerCount: 0,
      revenueCents: 0n,
      recencyDaysSum: 0n,
      frequencySum: 0n,
    });
  }

  let totalRevenueCents = 0n;
  let totalOrdersCount = 0n;
  let repeatCustomerCount = 0n;

  for (const c of customers) {
    c.segment = classifyRfmSegment(c.rScore, c.fScore, c.mScore);
    const agg = segmentAggs.get(c.segment);
    agg.customerCount++;
    agg.revenueCents += c.monetaryCents;
    agg.recencyDaysSum += BigInt(c.recencyDays);
    agg.frequencySum += BigInt(c.frequency);

    totalRevenueCents += c.monetaryCents;
    totalOrdersCount += BigInt(c.frequency);
    if (c.frequency >= 2) repeatCustomerCount += 1n;
  }

  const totalCustomersBig = BigInt(customers.length);
  const averageCustomerLtvCents = divRoundHalfUp(totalRevenueCents, totalCustomersBig);
  const averageOrderValueCents =
    totalOrdersCount > 0n ? divRoundHalfUp(totalRevenueCents, totalOrdersCount) : 0n;
  const repeatCustomerRatePct = pctNumber(repeatCustomerCount, totalCustomersBig, 2);

  const segments = CANONICAL_RFM_SEGMENTS.map((segName) => {
    const agg = segmentAggs.get(segName);
    const countBig = BigInt(agg.customerCount);
    const avgMonetaryCents = countBig > 0n ? divRoundHalfUp(agg.revenueCents, countBig) : 0n;
    return {
      segment: segName,
      customerCount: agg.customerCount,
      customerSharePct: pctNumber(countBig, totalCustomersBig, 2),
      revenueCents: bigIntToSafeNumber(agg.revenueCents),
      revenueUsd: centsToUsd(agg.revenueCents),
      revenueSharePct: totalRevenueCents > 0n ? pctNumber(agg.revenueCents, totalRevenueCents, 2) : 0,
      avgRecencyDays: countBig > 0n ? ratioNumber(agg.recencyDaysSum, countBig, 1) : null,
      avgFrequency: countBig > 0n ? ratioNumber(agg.frequencySum, countBig, 2) : null,
      avgMonetaryCents: bigIntToSafeNumber(avgMonetaryCents),
      avgMonetaryUsd: centsToUsd(avgMonetaryCents),
      recommendedAction: SEGMENT_ACTIONS[segName],
    };
  });

  // Priority Win-Back Customers: Cannot Lose Them > At Risk > Need Attention > About to Sleep
  const priorityWinBackCustomers = customers
    .filter((c) => Object.prototype.hasOwnProperty.call(WIN_BACK_PRIORITY, c.segment))
    .sort((a, b) => {
      const pDiff = WIN_BACK_PRIORITY[a.segment] - WIN_BACK_PRIORITY[b.segment];
      if (pDiff !== 0) return pDiff;
      if (a.monetaryCents !== b.monetaryCents) return a.monetaryCents > b.monetaryCents ? -1 : 1;
      if (a.frequency !== b.frequency) return b.frequency - a.frequency;
      return a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0;
    })
    .slice(0, maxWinBackCustomers)
    .map((c) => ({
      customerId: c.customerId,
      segment: c.segment,
      rfmCode: `${c.rScore}${c.fScore}${c.mScore}`,
      rScore: c.rScore,
      fScore: c.fScore,
      mScore: c.mScore,
      recencyDays: c.recencyDays,
      lastOrderDate: c.lastOrderDate,
      frequency: c.frequency,
      monetaryCents: bigIntToSafeNumber(c.monetaryCents),
      monetaryUsd: centsToUsd(c.monetaryCents),
      recommendedAction: SEGMENT_ACTIONS[c.segment],
    }));

  const winBackRevenueCents = priorityWinBackCustomers.reduce(
    (sum, c) => sum + BigInt(c.monetaryCents),
    0n,
  );

  const structured = {
    meta: {
      delimiter: parsed.delimiter,
      asOfDate: utcDayToIso(asOfDay),
      asOfDateSource: explicitAsOfDay !== null ? 'provided' : 'max_order_date_plus_1_day',
      scoringMethod: 'hazen_quintile_1_to_5_bigint',
      segmentCount: CANONICAL_RFM_SEGMENTS.length,
      blockedUnsafeHeaders: parsed.blockedHeaderCount,
      mappedColumns: cols,
    },
    summary: {
      rowsProcessed: validRecords.length,
      totalOrdersProcessed: bigIntToSafeNumber(totalOrdersCount),
      excludedOrdersCount,
      uniqueCustomers: customers.length,
      repeatCustomerRatePct,
      totalRevenueCents: bigIntToSafeNumber(totalRevenueCents),
      totalRevenueUsd: centsToUsd(totalRevenueCents),
      averageCustomerLtvCents: bigIntToSafeNumber(averageCustomerLtvCents),
      averageCustomerLtvUsd: centsToUsd(averageCustomerLtvCents),
      averageOrderValueCents: bigIntToSafeNumber(averageOrderValueCents),
      averageOrderValueUsd: centsToUsd(averageOrderValueCents),
      priorityWinBackCount: priorityWinBackCustomers.length,
      priorityWinBackRevenueCents: bigIntToSafeNumber(winBackRevenueCents),
      priorityWinBackRevenueUsd: centsToUsd(winBackRevenueCents),
    },
    segments,
    priorityWinBackCustomers,
  };

  const activeSegments = segments.filter((s) => s.customerCount > 0);
  const topSegLines = activeSegments
    .slice()
    .sort((a, b) => b.revenueCents - a.revenueCents)
    .slice(0, 5)
    .map(
      (s) =>
        `  · ${s.segment}: ${s.customerCount} customers (${s.customerSharePct}%), ${formatUsd(BigInt(s.revenueCents))} (${s.revenueSharePct}% rev)`,
    );

  const summaryText = [
    `Cohort RFM Analysis (as of ${structured.meta.asOfDate}, ${customers.length} customers, ${structured.summary.totalOrdersProcessed} orders):`,
    `- Total Revenue: ${formatUsd(totalRevenueCents)} | Avg LTV: ${formatUsd(averageCustomerLtvCents)} | AOV: ${formatUsd(averageOrderValueCents)} | Repeat Rate: ${repeatCustomerRatePct}%`,
    `- Top Segments by Revenue:`,
    ...topSegLines,
    `- Priority Win-Back Queue: ${priorityWinBackCustomers.length} customer(s) representing ${formatUsd(winBackRevenueCents)} historical revenue`,
  ].join('\n');

  return { structured, summaryText };
}
