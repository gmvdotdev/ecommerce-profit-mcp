/**
 * Tool 1: calculate_unit_economics
 * Exact BigInt integer-cent per-unit & per-order P&L across 5 major e-commerce platforms:
 * shopify, amazon, tiktok-shop, woocommerce, etsy (2026 fee presets, fully overridable).
 */

import {
  DomainError,
  RATE_SCALE,
  applyPctToCents,
  bigIntToSafeNumber,
  centsToUsd,
  divCeilPositive,
  divRoundHalfUp,
  formatUsd,
  maxBigInt,
  parseMoneyToCents,
  parsePctToScaled,
  pctNumber,
} from '../lib/money.mjs';

export const SUPPORTED_PLATFORMS = [
  'shopify',
  'amazon',
  'tiktok-shop',
  'woocommerce',
  'etsy',
];

/**
 * 2026 US standard platform fee presets (percentage scaled by 10_000 per 1%, fixed fees in cents).
 */
export const PLATFORM_FEE_PRESETS_2026 = Object.freeze({
  shopify: {
    label: 'Shopify (Shopify Payments Basic US 2026)',
    referralFeePct: 0,
    minReferralFeePerUnitCents: 0n,
    paymentProcessingPct: 2.9,
    paymentFixedFeeCents: 30n,
    listingFeePerUnitCents: 0n,
    referralAppliesToShipping: true,
    notes: 'Shopify Basic US default: 0% platform referral, 2.9% + $0.30 payment processing.',
  },
  amazon: {
    label: 'Amazon US (Professional Seller 2026)',
    referralFeePct: 15.0,
    minReferralFeePerUnitCents: 30n,
    paymentProcessingPct: 0,
    paymentFixedFeeCents: 0n,
    listingFeePerUnitCents: 0n,
    referralAppliesToShipping: true,
    notes: 'Amazon US standard 15% referral fee with $0.30/unit minimum floor; payment processing included.',
  },
  'tiktok-shop': {
    label: 'TikTok Shop US (Standard 2026)',
    referralFeePct: 6.0,
    minReferralFeePerUnitCents: 0n,
    paymentProcessingPct: 0,
    paymentFixedFeeCents: 0n,
    listingFeePerUnitCents: 0n,
    referralAppliesToShipping: true,
    notes: 'TikTok Shop US standard 6% referral fee (inclusive of payment processing).',
  },
  woocommerce: {
    label: 'WooCommerce (WooPayments / Stripe US 2026)',
    referralFeePct: 0,
    minReferralFeePerUnitCents: 0n,
    paymentProcessingPct: 2.9,
    paymentFixedFeeCents: 30n,
    listingFeePerUnitCents: 0n,
    referralAppliesToShipping: true,
    notes: 'WooCommerce self-hosted: 0% platform referral, 2.9% + $0.30 standard US card processing.',
  },
  etsy: {
    label: 'Etsy US (Etsy Payments 2026)',
    referralFeePct: 6.5,
    minReferralFeePerUnitCents: 0n,
    paymentProcessingPct: 3.0,
    paymentFixedFeeCents: 25n,
    listingFeePerUnitCents: 20n,
    referralAppliesToShipping: true,
    notes: 'Etsy US: 6.5% transaction fee on item+shipping, 3.0% + $0.25 Etsy Payments, $0.20/unit listing fee.',
  },
});

function requireNonNegativeCents(value, fieldName) {
  const cents = parseMoneyToCents(value, fieldName);
  if (cents < 0n) {
    throw new DomainError('NEGATIVE_AMOUNT', `${fieldName} cannot be negative.`);
  }
  return cents;
}

function requirePctInRange(value, minPct, maxPct, fieldName, exclusiveMax = false) {
  const scaled = parsePctToScaled(value, fieldName);
  const minScaled = parsePctToScaled(minPct, fieldName);
  const maxScaled = parsePctToScaled(maxPct, fieldName);
  if (scaled < minScaled || (exclusiveMax ? scaled >= maxScaled : scaled > maxScaled)) {
    throw new DomainError(
      'INVALID_PERCENTAGE',
      `${fieldName} must be between ${minPct}% and ${exclusiveMax ? `< ${maxPct}%` : `${maxPct}%`}.`,
    );
  }
  return scaled;
}

function moneyField(cents) {
  return {
    cents: bigIntToSafeNumber(cents),
    usd: centsToUsd(cents),
  };
}

export function calculateUnitEconomics(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const platform = String(input.platform ?? '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(PLATFORM_FEE_PRESETS_2026, platform)) {
    throw new DomainError(
      'INVALID_PLATFORM',
      `Unsupported platform "${input.platform}". Supported platforms: ${SUPPORTED_PLATFORMS.join(', ')}.`,
    );
  }
  const preset = PLATFORM_FEE_PRESETS_2026[platform];

  const retailPriceCents = parseMoneyToCents(input.retailPriceUsd, 'retailPriceUsd');
  if (retailPriceCents <= 0n) {
    throw new DomainError('INVALID_PRICE', 'retailPriceUsd must be strictly greater than 0.');
  }

  const unitsPerOrderNum = input.unitsPerOrder ?? 1;
  if (!Number.isSafeInteger(unitsPerOrderNum) || unitsPerOrderNum < 1 || unitsPerOrderNum > 100_000) {
    throw new DomainError('INVALID_UNITS', 'unitsPerOrder must be an integer between 1 and 100,000.');
  }
  const units = BigInt(unitsPerOrderNum);

  const discountPctScaled = requirePctInRange(input.discountPct ?? 0, 0, 100, 'discountPct', true);
  const discountFixedCents = requireNonNegativeCents(input.discountFixedUsd ?? 0, 'discountFixedUsd');
  const customerShippingPaidCents = requireNonNegativeCents(
    input.customerShippingPaidUsd ?? 0,
    'customerShippingPaidUsd',
  );
  const cogsPerUnitCents = requireNonNegativeCents(input.cogsPerUnitUsd ?? 0, 'cogsPerUnitUsd');
  const shippingFulfillmentCents = requireNonNegativeCents(
    input.shippingFulfillmentPerOrderUsd ?? 0,
    'shippingFulfillmentPerOrderUsd',
  );
  const packagingCents = requireNonNegativeCents(input.packagingPerOrderUsd ?? 0, 'packagingPerOrderUsd');
  const adSpendPerOrderCents = requireNonNegativeCents(input.adSpendPerOrderUsd ?? 0, 'adSpendPerOrderUsd');

  const returnRateScaled = requirePctInRange(input.returnRatePct ?? 0, 0, 100, 'returnRatePct', true);
  const returnProcessingPerReturnCents = requireNonNegativeCents(
    input.returnProcessingCostPerReturnUsd ?? 0,
    'returnProcessingCostPerReturnUsd',
  );
  const returnSalvageRateScaled = requirePctInRange(
    input.returnSalvageRatePct ?? 100,
    0,
    100,
    'returnSalvageRatePct',
    false,
  );

  const referralFeePctValue = input.platformReferralFeePct ?? preset.referralFeePct;
  const referralFeePctScaled = requirePctInRange(referralFeePctValue, 0, 100, 'platformReferralFeePct', true);

  const paymentPctValue = input.paymentProcessingPct ?? preset.paymentProcessingPct;
  const paymentPctScaled = requirePctInRange(paymentPctValue, 0, 100, 'paymentProcessingPct', true);

  const paymentFixedFeeCents =
    input.paymentFixedFeeUsd !== undefined
      ? requireNonNegativeCents(input.paymentFixedFeeUsd, 'paymentFixedFeeUsd')
      : preset.paymentFixedFeeCents;

  const listingFeePerUnitCents =
    input.listingFeePerUnitUsd !== undefined
      ? requireNonNegativeCents(input.listingFeePerUnitUsd, 'listingFeePerUnitUsd')
      : preset.listingFeePerUnitCents;

  const monthlyFixedCostsCents = requireNonNegativeCents(
    input.monthlyFixedCostsUsd ?? 0,
    'monthlyFixedCostsUsd',
  );

  const currency = String(input.currency ?? 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new DomainError('INVALID_CURRENCY', 'currency must be a 3-letter ISO-4217 code (e.g. "USD").');
  }

  // 1. Revenue Waterfall (exact integer cents)
  const grossMerchandiseCents = retailPriceCents * units;
  const pctDiscountCents = applyPctToCents(grossMerchandiseCents, discountPctScaled);
  const totalDiscountCents = pctDiscountCents + discountFixedCents;

  if (totalDiscountCents >= grossMerchandiseCents) {
    throw new DomainError(
      'INVALID_DISCOUNT',
      `Total discount (${formatUsd(totalDiscountCents, currency)}) must be less than gross merchandise value (${formatUsd(grossMerchandiseCents, currency)}).`,
    );
  }

  const netProductRevenueCents = grossMerchandiseCents - totalDiscountCents;
  const grossCollectedRevenueCents = netProductRevenueCents + customerShippingPaidCents;

  // 2. Returns & Refunds Expected-Value Allowance
  const refundAllowanceCents = applyPctToCents(grossCollectedRevenueCents, returnRateScaled);
  const netRecognizedRevenueCents = grossCollectedRevenueCents - refundAllowanceCents;

  if (netRecognizedRevenueCents <= 0n) {
    throw new DomainError('ZERO_NET_REVENUE', 'Net recognized revenue after returns must be greater than zero.');
  }

  const shippedCogsCents = cogsPerUnitCents * units;
  const returnedCogsGrossCents = applyPctToCents(shippedCogsCents, returnRateScaled);
  const returnedCogsRecoveredCents = applyPctToCents(returnedCogsGrossCents, returnSalvageRateScaled);
  const effectiveCogsCents = shippedCogsCents - returnedCogsRecoveredCents;
  const returnHandlingCostCents = applyPctToCents(returnProcessingPerReturnCents, returnRateScaled);

  // 3. Platform & Payment Processing Fees
  const referralBaseCents = preset.referralAppliesToShipping
    ? grossCollectedRevenueCents
    : netProductRevenueCents;
  let platformReferralFeeCents = applyPctToCents(referralBaseCents, referralFeePctScaled);
  const minReferralFloorCents =
    platform === 'amazon' && input.platformReferralFeePct === undefined
      ? preset.minReferralFeePerUnitCents * units
      : platform === 'amazon' && referralFeePctScaled > 0n
        ? preset.minReferralFeePerUnitCents * units
        : 0n;
  const minReferralFloorApplied =
    minReferralFloorCents > 0n && platformReferralFeeCents < minReferralFloorCents;
  if (minReferralFloorApplied) {
    platformReferralFeeCents = minReferralFloorCents;
  }

  const paymentVariableFeeCents = applyPctToCents(grossCollectedRevenueCents, paymentPctScaled);
  const paymentProcessingFeeCents = paymentVariableFeeCents + paymentFixedFeeCents;
  const listingFeeCents = listingFeePerUnitCents * units;
  const totalPlatformFeesCents =
    platformReferralFeeCents + paymentProcessingFeeCents + listingFeeCents;

  // 4. Gross Profit & Contribution Margin Waterfall (exact penny reconciliation)
  const grossProfitCents = netRecognizedRevenueCents - effectiveCogsCents;
  const totalFulfillmentAndFeesCents =
    shippingFulfillmentCents + packagingCents + totalPlatformFeesCents + returnHandlingCostCents;
  const contributionBeforeAdsCents = grossProfitCents - totalFulfillmentAndFeesCents;
  const netContributionCents = contributionBeforeAdsCents - adSpendPerOrderCents;

  // 5. Margin Percentages (relative to Net Recognized Revenue)
  const grossMarginPct = pctNumber(grossProfitCents, netRecognizedRevenueCents, 2);
  const contributionMarginBeforeAdsPct = pctNumber(
    contributionBeforeAdsCents,
    netRecognizedRevenueCents,
    2,
  );
  const netContributionMarginPct = pctNumber(netContributionCents, netRecognizedRevenueCents, 2);
  const platformFeeSharePct = pctNumber(totalPlatformFeesCents, grossCollectedRevenueCents, 2);

  // 6. Per-Unit Breakdown (rounded half-up to nearest cent)
  const perUnit = {
    retailPriceCents: bigIntToSafeNumber(retailPriceCents),
    retailPriceUsd: centsToUsd(retailPriceCents),
    netRecognizedRevenueCents: bigIntToSafeNumber(divRoundHalfUp(netRecognizedRevenueCents, units)),
    netRecognizedRevenueUsd: centsToUsd(divRoundHalfUp(netRecognizedRevenueCents, units)),
    effectiveCogsCents: bigIntToSafeNumber(divRoundHalfUp(effectiveCogsCents, units)),
    effectiveCogsUsd: centsToUsd(divRoundHalfUp(effectiveCogsCents, units)),
    grossProfitCents: bigIntToSafeNumber(divRoundHalfUp(grossProfitCents, units)),
    grossProfitUsd: centsToUsd(divRoundHalfUp(grossProfitCents, units)),
    totalPlatformFeesCents: bigIntToSafeNumber(divRoundHalfUp(totalPlatformFeesCents, units)),
    totalPlatformFeesUsd: centsToUsd(divRoundHalfUp(totalPlatformFeesCents, units)),
    contributionBeforeAdsCents: bigIntToSafeNumber(divRoundHalfUp(contributionBeforeAdsCents, units)),
    contributionBeforeAdsUsd: centsToUsd(divRoundHalfUp(contributionBeforeAdsCents, units)),
    netContributionCents: bigIntToSafeNumber(divRoundHalfUp(netContributionCents, units)),
    netContributionUsd: centsToUsd(divRoundHalfUp(netContributionCents, units)),
  };

  // 7. Monthly Fixed-Cost Break-Even
  let breakEvenMonthly = null;
  if (monthlyFixedCostsCents > 0n) {
    if (netContributionCents > 0n) {
      const breakEvenOrders = divCeilPositive(monthlyFixedCostsCents, netContributionCents);
      const breakEvenUnits = breakEvenOrders * units;
      const breakEvenRevenueCents = breakEvenOrders * netRecognizedRevenueCents;
      breakEvenMonthly = {
        achievable: true,
        monthlyFixedCostsCents: bigIntToSafeNumber(monthlyFixedCostsCents),
        monthlyFixedCostsUsd: centsToUsd(monthlyFixedCostsCents),
        breakEvenOrders: bigIntToSafeNumber(breakEvenOrders),
        breakEvenUnits: bigIntToSafeNumber(breakEvenUnits),
        breakEvenRevenueCents: bigIntToSafeNumber(breakEvenRevenueCents),
        breakEvenRevenueUsd: centsToUsd(breakEvenRevenueCents),
      };
    } else {
      breakEvenMonthly = {
        achievable: false,
        monthlyFixedCostsCents: bigIntToSafeNumber(monthlyFixedCostsCents),
        monthlyFixedCostsUsd: centsToUsd(monthlyFixedCostsCents),
        breakEvenOrders: null,
        breakEvenUnits: null,
        breakEvenRevenueCents: null,
        breakEvenRevenueUsd: null,
        reason:
          'Net contribution profit per order is zero or negative; fixed costs cannot be covered without lowering variable costs or raising price.',
      };
    }
  }

  // Exact net contribution check without float drift
  const exactMaxCpaCents = maxBigInt(0n, contributionBeforeAdsCents);

  const structured = {
    platform,
    platformLabel: preset.label,
    currency,
    unitsPerOrder: unitsPerOrderNum,
    feeAssumptions: {
      platformReferralFeePct: Number(referralFeePctValue),
      paymentProcessingPct: Number(paymentPctValue),
      paymentFixedFeeCents: bigIntToSafeNumber(paymentFixedFeeCents),
      listingFeePerUnitCents: bigIntToSafeNumber(listingFeePerUnitCents),
      minReferralFloorApplied,
      presetNotes: preset.notes,
    },
    orderPnl: {
      grossMerchandiseCents: bigIntToSafeNumber(grossMerchandiseCents),
      grossMerchandiseUsd: centsToUsd(grossMerchandiseCents),
      totalDiscountCents: bigIntToSafeNumber(totalDiscountCents),
      totalDiscountUsd: centsToUsd(totalDiscountCents),
      netProductRevenueCents: bigIntToSafeNumber(netProductRevenueCents),
      netProductRevenueUsd: centsToUsd(netProductRevenueCents),
      customerShippingPaidCents: bigIntToSafeNumber(customerShippingPaidCents),
      customerShippingPaidUsd: centsToUsd(customerShippingPaidCents),
      grossCollectedRevenueCents: bigIntToSafeNumber(grossCollectedRevenueCents),
      grossCollectedRevenueUsd: centsToUsd(grossCollectedRevenueCents),
      refundAllowanceCents: bigIntToSafeNumber(refundAllowanceCents),
      refundAllowanceUsd: centsToUsd(refundAllowanceCents),
      netRecognizedRevenueCents: bigIntToSafeNumber(netRecognizedRevenueCents),
      netRecognizedRevenueUsd: centsToUsd(netRecognizedRevenueCents),
      shippedCogsCents: bigIntToSafeNumber(shippedCogsCents),
      returnedCogsRecoveredCents: bigIntToSafeNumber(returnedCogsRecoveredCents),
      effectiveCogsCents: bigIntToSafeNumber(effectiveCogsCents),
      effectiveCogsUsd: centsToUsd(effectiveCogsCents),
      grossProfitCents: bigIntToSafeNumber(grossProfitCents),
      grossProfitUsd: centsToUsd(grossProfitCents),
      shippingFulfillmentCents: bigIntToSafeNumber(shippingFulfillmentCents),
      shippingFulfillmentUsd: centsToUsd(shippingFulfillmentCents),
      packagingCents: bigIntToSafeNumber(packagingCents),
      packagingUsd: centsToUsd(packagingCents),
      platformReferralFeeCents: bigIntToSafeNumber(platformReferralFeeCents),
      platformReferralFeeUsd: centsToUsd(platformReferralFeeCents),
      paymentProcessingFeeCents: bigIntToSafeNumber(paymentProcessingFeeCents),
      paymentProcessingFeeUsd: centsToUsd(paymentProcessingFeeCents),
      listingFeeCents: bigIntToSafeNumber(listingFeeCents),
      listingFeeUsd: centsToUsd(listingFeeCents),
      totalPlatformFeesCents: bigIntToSafeNumber(totalPlatformFeesCents),
      totalPlatformFeesUsd: centsToUsd(totalPlatformFeesCents),
      returnHandlingCostCents: bigIntToSafeNumber(returnHandlingCostCents),
      returnHandlingCostUsd: centsToUsd(returnHandlingCostCents),
      contributionBeforeAdsCents: bigIntToSafeNumber(contributionBeforeAdsCents),
      contributionBeforeAdsUsd: centsToUsd(contributionBeforeAdsCents),
      adSpendPerOrderCents: bigIntToSafeNumber(adSpendPerOrderCents),
      adSpendPerOrderUsd: centsToUsd(adSpendPerOrderCents),
      netContributionCents: bigIntToSafeNumber(netContributionCents),
      netContributionUsd: centsToUsd(netContributionCents),
    },
    perUnit,
    margins: {
      grossMarginPct,
      contributionMarginBeforeAdsPct,
      netContributionMarginPct,
      platformFeeSharePct,
      maxAllowableCpaCents: bigIntToSafeNumber(exactMaxCpaCents),
      maxAllowableCpaUsd: centsToUsd(exactMaxCpaCents),
    },
    breakEvenMonthly,
  };

  const lines = [
    `Unit Economics (${preset.label}, ${unitsPerOrderNum} unit${unitsPerOrderNum > 1 ? 's' : ''}/order):`,
    `- Net Recognized Revenue: ${formatUsd(netRecognizedRevenueCents, currency)} (${netRecognizedRevenueCents} cents)`,
    `- Gross Profit: ${formatUsd(grossProfitCents, currency)} (${grossMarginPct}% gross margin)`,
    `- Platform & Payment Fees: ${formatUsd(totalPlatformFeesCents, currency)} (${platformFeeSharePct}% of collected)`,
    `- Contribution Before Ads (CM2): ${formatUsd(contributionBeforeAdsCents, currency)} (${contributionMarginBeforeAdsPct}%)`,
    `- Net Contribution Profit (CM3): ${formatUsd(netContributionCents, currency)} (${netContributionMarginPct}% net margin)`,
  ];
  if (breakEvenMonthly) {
    lines.push(
      breakEvenMonthly.achievable
        ? `- Monthly Break-Even (${formatUsd(monthlyFixedCostsCents, currency)} fixed): ${breakEvenMonthly.breakEvenOrders.toLocaleString('en-US')} orders (${breakEvenMonthly.breakEvenUnits.toLocaleString('en-US')} units, ${formatUsd(BigInt(breakEvenMonthly.breakEvenRevenueCents), currency)} rev)`
        : `- Monthly Break-Even: Not achievable (${breakEvenMonthly.reason})`,
    );
  }

  return {
    structured,
    summaryText: lines.join('\n'),
  };
}
