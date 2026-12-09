/**
 * Tool 5: simulate_bundle_discount_margin
 * Simulates baseline single-unit order vs tiered volume discounts, bundles, BOGO,
 * and free-shipping thresholds — computing exact BigInt integer-cent incremental
 * contribution profit per order, margin delta (percentage points), and required
 * conversion-rate lift to break even.
 */

import {
  DomainError,
  applyPctToCents,
  bigIntToSafeNumber,
  centsToUsd,
  divCeilPositive,
  divRoundHalfUp,
  formatUsd,
  maxBigInt,
  parseDecimalToScaled,
  parseMoneyToCents,
  parsePctToScaled,
  pctNumber,
  ratioNumber,
} from '../lib/money.mjs';

export const SUPPORTED_OFFER_TYPES = [
  'tiered_volume',
  'bundle',
  'bogo',
  'free_shipping_threshold',
];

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

function evaluateOrderScenario({
  units,
  grossMerchandiseCents,
  discountCents,
  customerShippingPaidCents,
  cogsCents,
  merchantShippingCents,
  packagingCents,
  platformFeePctScaled,
  paymentFixedFeeCents,
  adSpendPerOrderCents,
}) {
  const netProductRevenueCents = grossMerchandiseCents - discountCents;
  if (netProductRevenueCents <= 0n) {
    throw new DomainError(
      'INVALID_OFFER_DISCOUNT',
      `Discount (${formatUsd(discountCents)}) meets or exceeds gross retail value (${formatUsd(grossMerchandiseCents)}).`,
    );
  }
  const totalRevenueCents = netProductRevenueCents + customerShippingPaidCents;
  const platformFeesCents =
    applyPctToCents(totalRevenueCents, platformFeePctScaled) + paymentFixedFeeCents;
  const totalVariableCostsCents =
    cogsCents + merchantShippingCents + packagingCents + platformFeesCents + adSpendPerOrderCents;
  const contributionProfitCents = totalRevenueCents - totalVariableCostsCents;
  const contributionMarginBps = divRoundHalfUp(contributionProfitCents * 10_000n, totalRevenueCents);
  const contributionMarginPct = ratioNumber(contributionMarginBps, 100n, 2);
  const effectiveDiscountPct = pctNumber(discountCents, grossMerchandiseCents, 2);

  return {
    units: bigIntToSafeNumber(units),
    grossMerchandiseCents,
    discountCents,
    effectiveDiscountPct,
    netProductRevenueCents,
    customerShippingPaidCents,
    totalRevenueCents,
    cogsCents,
    merchantShippingCents,
    packagingCents,
    platformFeesCents,
    adSpendPerOrderCents,
    totalVariableCostsCents,
    contributionProfitCents,
    contributionMarginBps,
    contributionMarginPct,
  };
}

export function simulateBundleDiscountMargin(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const unitPriceCents = parseMoneyToCents(input.unitPriceUsd, 'unitPriceUsd');
  if (unitPriceCents <= 0n) {
    throw new DomainError('INVALID_PRICE', 'unitPriceUsd must be strictly greater than 0.');
  }
  const unitCogsCents = requireNonNegativeCents(input.unitCogsUsd ?? 0, 'unitCogsUsd');
  const baseShippingCostCents = requireNonNegativeCents(
    input.baseShippingCostUsd ?? 0,
    'baseShippingCostUsd',
  );
  const incrementalShippingCents = requireNonNegativeCents(
    input.incrementalShippingPerExtraUnitUsd ?? 0,
    'incrementalShippingPerExtraUnitUsd',
  );
  const packagingCostCents = requireNonNegativeCents(input.packagingCostUsd ?? 0, 'packagingCostUsd');
  const customerShippingPaidCents = requireNonNegativeCents(
    input.customerShippingPaidUsd ?? 0,
    'customerShippingPaidUsd',
  );
  const platformFeePctScaled = requirePctInRange(
    input.platformFeePct ?? 2.9,
    0,
    100,
    'platformFeePct',
    true,
  );
  const paymentFixedFeeCents = requireNonNegativeCents(
    input.paymentFixedFeeUsd ?? 0.3,
    'paymentFixedFeeUsd',
  );
  const adSpendPerOrderCents = requireNonNegativeCents(
    input.adSpendPerOrderUsd ?? 0,
    'adSpendPerOrderUsd',
  );

  let baselineCvrBps = null;
  if (input.baselineConversionRatePct !== undefined && input.baselineConversionRatePct !== null) {
    baselineCvrBps = parseDecimalToScaled(input.baselineConversionRatePct, 2, 'baselineConversionRatePct');
    if (baselineCvrBps <= 0n || baselineCvrBps > 10_000n) {
      throw new DomainError(
        'INVALID_CONVERSION_RATE',
        'baselineConversionRatePct must be > 0 and <= 100.',
      );
    }
  }

  if (!Array.isArray(input.offers) || input.offers.length === 0) {
    throw new DomainError('MISSING_OFFERS', 'offers must be a non-empty array of 1 to 25 promo scenarios.');
  }
  if (input.offers.length > 25) {
    throw new DomainError('TOO_MANY_OFFERS', 'offers cannot exceed 25 scenarios per simulation.');
  }

  // 1. Baseline 1-unit order
  const baseline = evaluateOrderScenario({
    units: 1n,
    grossMerchandiseCents: unitPriceCents,
    discountCents: 0n,
    customerShippingPaidCents,
    cogsCents: unitCogsCents,
    merchantShippingCents: baseShippingCostCents,
    packagingCents: packagingCostCents,
    platformFeePctScaled,
    paymentFixedFeeCents,
    adSpendPerOrderCents,
  });

  // 2. Simulate every promotional offer
  const simulatedOffers = input.offers.map((offer, idx) => {
    if (!offer || typeof offer !== 'object') {
      throw new DomainError('INVALID_OFFER', `Offer at index ${idx} must be an object.`);
    }
    const name = String(offer.name ?? '').trim();
    if (!name) {
      throw new DomainError('INVALID_OFFER', `Offer at index ${idx} is missing a non-empty "name".`);
    }
    const type = String(offer.type ?? '').trim().toLowerCase();
    if (!SUPPORTED_OFFER_TYPES.includes(type)) {
      throw new DomainError(
        'INVALID_OFFER_TYPE',
        `Offer "${name}" has unsupported type "${offer.type}". Supported: ${SUPPORTED_OFFER_TYPES.join(', ')}.`,
      );
    }

    const extraPackagingCents = requireNonNegativeCents(
      offer.extraPackagingUsd ?? 0,
      `offer "${name}" extraPackagingUsd`,
    );
    const extraCogsCents = requireNonNegativeCents(
      offer.extraCogsUsd ?? 0,
      `offer "${name}" extraCogsUsd`,
    );

    let units;
    let grossMerchandiseCents;
    let discountCents = 0n;
    let cogsCents;
    let freeShippingApplied = Boolean(offer.freeShipping ?? false);
    let thresholdCents = null;

    if (type === 'bogo') {
      const buyQty = offer.buyQuantity ?? 1;
      const getQty = offer.getQuantity ?? 1;
      if (!Number.isSafeInteger(buyQty) || buyQty < 1 || !Number.isSafeInteger(getQty) || getQty < 1) {
        throw new DomainError(
          'INVALID_OFFER',
          `BOGO offer "${name}" requires positive integers buyQuantity and getQuantity.`,
        );
      }
      const getDiscountPctScaled = requirePctInRange(
        offer.getDiscountPct ?? 100,
        1,
        100,
        `offer "${name}" getDiscountPct`,
        false,
      );
      units = BigInt(buyQty + getQty);
      grossMerchandiseCents = unitPriceCents * units;
      discountCents = applyPctToCents(unitPriceCents * BigInt(getQty), getDiscountPctScaled);
      cogsCents = unitCogsCents * units + extraCogsCents;
    } else if (type === 'free_shipping_threshold') {
      thresholdCents = parseMoneyToCents(
        offer.freeShippingThresholdUsd,
        `offer "${name}" freeShippingThresholdUsd`,
      );
      if (thresholdCents <= 0n) {
        throw new DomainError(
          'INVALID_OFFER',
          `Offer "${name}" requires freeShippingThresholdUsd > 0.`,
        );
      }
      const minUnitsForThreshold = maxBigInt(1n, divCeilPositive(thresholdCents, unitPriceCents));
      const requestedQty = offer.quantity !== undefined ? BigInt(offer.quantity) : minUnitsForThreshold;
      if (requestedQty < 1n) {
        throw new DomainError('INVALID_OFFER', `Offer "${name}" quantity must be >= 1.`);
      }
      units = requestedQty;
      grossMerchandiseCents = unitPriceCents * units;
      if (offer.discountPct !== undefined) {
        const dScaled = requirePctInRange(offer.discountPct, 0, 100, `offer "${name}" discountPct`, true);
        discountCents += applyPctToCents(grossMerchandiseCents, dScaled);
      }
      if (offer.discountFixedUsd !== undefined) {
        discountCents += requireNonNegativeCents(
          offer.discountFixedUsd,
          `offer "${name}" discountFixedUsd`,
        );
      }
      const netMerch = grossMerchandiseCents - discountCents;
      freeShippingApplied = netMerch >= thresholdCents;
      cogsCents = unitCogsCents * units + extraCogsCents;
    } else if (type === 'bundle') {
      if (Array.isArray(offer.bundleItems) && offer.bundleItems.length > 0) {
        let totalUnits = 0n;
        let totalGross = 0n;
        let totalCogs = 0n;
        for (const item of offer.bundleItems) {
          const q = BigInt(item.quantity ?? 1);
          if (q < 1n) throw new DomainError('INVALID_OFFER', `Bundle item quantity must be >= 1.`);
          const p = parseMoneyToCents(item.unitPriceUsd, 'bundleItem.unitPriceUsd');
          const c = requireNonNegativeCents(item.unitCogsUsd ?? 0, 'bundleItem.unitCogsUsd');
          if (p <= 0n) throw new DomainError('INVALID_PRICE', 'bundleItem.unitPriceUsd must be > 0.');
          totalUnits += q;
          totalGross += p * q;
          totalCogs += c * q;
        }
        units = totalUnits;
        grossMerchandiseCents = totalGross;
        cogsCents = totalCogs + extraCogsCents;
      } else {
        const qty = offer.quantity ?? 2;
        if (!Number.isSafeInteger(qty) || qty < 1) {
          throw new DomainError('INVALID_OFFER', `Bundle offer "${name}" requires integer quantity >= 1.`);
        }
        units = BigInt(qty);
        grossMerchandiseCents = unitPriceCents * units;
        cogsCents = unitCogsCents * units + extraCogsCents;
      }

      if (offer.bundlePriceUsd !== undefined && offer.bundlePriceUsd !== null) {
        const bundlePriceCents = parseMoneyToCents(
          offer.bundlePriceUsd,
          `offer "${name}" bundlePriceUsd`,
        );
        if (bundlePriceCents <= 0n) {
          throw new DomainError('INVALID_PRICE', `Offer "${name}" bundlePriceUsd must be > 0.`);
        }
        if (bundlePriceCents > grossMerchandiseCents) {
          throw new DomainError(
            'INVALID_OFFER',
            `Offer "${name}" bundlePriceUsd (${formatUsd(bundlePriceCents)}) exceeds combined retail value (${formatUsd(grossMerchandiseCents)}).`,
          );
        }
        discountCents = grossMerchandiseCents - bundlePriceCents;
      } else {
        if (offer.discountPct !== undefined) {
          const dScaled = requirePctInRange(offer.discountPct, 0, 100, `offer "${name}" discountPct`, true);
          discountCents += applyPctToCents(grossMerchandiseCents, dScaled);
        }
        if (offer.discountFixedUsd !== undefined) {
          discountCents += requireNonNegativeCents(
            offer.discountFixedUsd,
            `offer "${name}" discountFixedUsd`,
          );
        }
      }
    } else {
      // tiered_volume
      const qty = offer.quantity ?? 2;
      if (!Number.isSafeInteger(qty) || qty < 1) {
        throw new DomainError(
          'INVALID_OFFER',
          `Tiered volume offer "${name}" requires integer quantity >= 1.`,
        );
      }
      units = BigInt(qty);
      grossMerchandiseCents = unitPriceCents * units;
      if (offer.discountPct !== undefined) {
        const dScaled = requirePctInRange(offer.discountPct, 0, 100, `offer "${name}" discountPct`, true);
        discountCents += applyPctToCents(grossMerchandiseCents, dScaled);
      }
      if (offer.discountFixedUsd !== undefined) {
        discountCents += requireNonNegativeCents(
          offer.discountFixedUsd,
          `offer "${name}" discountFixedUsd`,
        );
      }
      cogsCents = unitCogsCents * units + extraCogsCents;
    }

    const offerCustomerShippingCents = freeShippingApplied ? 0n : customerShippingPaidCents;
    const merchantShippingCents =
      baseShippingCostCents + (units > 1n ? (units - 1n) * incrementalShippingCents : 0n);
    const offerPackagingCents = packagingCostCents + extraPackagingCents;

    const evaluated = evaluateOrderScenario({
      units,
      grossMerchandiseCents,
      discountCents,
      customerShippingPaidCents: offerCustomerShippingCents,
      cogsCents,
      merchantShippingCents,
      packagingCents: offerPackagingCents,
      platformFeePctScaled,
      paymentFixedFeeCents,
      adSpendPerOrderCents,
    });

    const incrementalProfitCents = evaluated.contributionProfitCents - baseline.contributionProfitCents;
    const marginDeltaPts = ratioNumber(
      evaluated.contributionMarginBps - baseline.contributionMarginBps,
      100n,
      2,
    );

    // Required CVR lift to match baseline contribution profit per visitor:
    // CVR_new * Profit_offer = CVR_base * Profit_base => lift% = ((Profit_base - Profit_offer) / Profit_offer) * 100
    let breakevenAchievable = true;
    let requiredCvrMultiplier = null;
    let requiredCvrLiftPct = null;
    let requiredConversionRatePct = null;
    let verdict = 'neutral';

    if (evaluated.contributionProfitCents <= 0n) {
      breakevenAchievable = false;
      verdict = 'margin_negative';
    } else if (baseline.contributionProfitCents <= 0n) {
      breakevenAchievable = true;
      requiredCvrMultiplier = 0;
      requiredCvrLiftPct = -100;
      verdict = 'accretive';
    } else {
      requiredCvrMultiplier = ratioNumber(
        baseline.contributionProfitCents,
        evaluated.contributionProfitCents,
        4,
      );
      requiredCvrLiftPct = pctNumber(
        baseline.contributionProfitCents - evaluated.contributionProfitCents,
        evaluated.contributionProfitCents,
        2,
      );
      if (baselineCvrBps !== null) {
        const reqCvrBps = divRoundHalfUp(
          baselineCvrBps * baseline.contributionProfitCents,
          evaluated.contributionProfitCents,
        );
        requiredConversionRatePct = ratioNumber(reqCvrBps, 100n, 2);
      }
      if (incrementalProfitCents > 0n) {
        verdict = 'accretive';
      } else if (incrementalProfitCents === 0n) {
        verdict = 'breakeven';
      } else {
        verdict = 'requires_cvr_lift';
      }
    }

    return {
      name,
      type,
      units: evaluated.units,
      freeShippingApplied,
      ...(thresholdCents !== null
        ? { freeShippingThresholdCents: bigIntToSafeNumber(thresholdCents) }
        : {}),
      grossMerchandiseCents: bigIntToSafeNumber(evaluated.grossMerchandiseCents),
      grossMerchandiseUsd: centsToUsd(evaluated.grossMerchandiseCents),
      discountCents: bigIntToSafeNumber(evaluated.discountCents),
      discountUsd: centsToUsd(evaluated.discountCents),
      effectiveDiscountPct: evaluated.effectiveDiscountPct,
      totalRevenueCents: bigIntToSafeNumber(evaluated.totalRevenueCents),
      totalRevenueUsd: centsToUsd(evaluated.totalRevenueCents),
      cogsCents: bigIntToSafeNumber(evaluated.cogsCents),
      merchantShippingCents: bigIntToSafeNumber(evaluated.merchantShippingCents),
      platformFeesCents: bigIntToSafeNumber(evaluated.platformFeesCents),
      contributionProfitCents: bigIntToSafeNumber(evaluated.contributionProfitCents),
      contributionProfitUsd: centsToUsd(evaluated.contributionProfitCents),
      contributionMarginPct: evaluated.contributionMarginPct,
      incrementalProfitPerOrderCents: bigIntToSafeNumber(incrementalProfitCents),
      incrementalProfitPerOrderUsd: centsToUsd(incrementalProfitCents),
      marginDeltaPts,
      breakevenAchievable,
      requiredCvrMultiplier,
      requiredCvrLiftPct,
      ...(requiredConversionRatePct !== null ? { requiredConversionRatePct } : {}),
      verdict,
    };
  });

  // Identify highest-profit offer deterministically
  const ranked = [...simulatedOffers].sort((a, b) => {
    if (b.contributionProfitCents !== a.contributionProfitCents) {
      return b.contributionProfitCents - a.contributionProfitCents;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const bestOffer = ranked[0];

  const structured = {
    baseline: {
      units: baseline.units,
      grossMerchandiseCents: bigIntToSafeNumber(baseline.grossMerchandiseCents),
      grossMerchandiseUsd: centsToUsd(baseline.grossMerchandiseCents),
      customerShippingPaidCents: bigIntToSafeNumber(baseline.customerShippingPaidCents),
      totalRevenueCents: bigIntToSafeNumber(baseline.totalRevenueCents),
      totalRevenueUsd: centsToUsd(baseline.totalRevenueCents),
      cogsCents: bigIntToSafeNumber(baseline.cogsCents),
      merchantShippingCents: bigIntToSafeNumber(baseline.merchantShippingCents),
      packagingCents: bigIntToSafeNumber(baseline.packagingCents),
      platformFeesCents: bigIntToSafeNumber(baseline.platformFeesCents),
      adSpendPerOrderCents: bigIntToSafeNumber(baseline.adSpendPerOrderCents),
      contributionProfitCents: bigIntToSafeNumber(baseline.contributionProfitCents),
      contributionProfitUsd: centsToUsd(baseline.contributionProfitCents),
      contributionMarginPct: baseline.contributionMarginPct,
      ...(baselineCvrBps !== null
        ? { baselineConversionRatePct: ratioNumber(baselineCvrBps, 100n, 2) }
        : {}),
    },
    offers: simulatedOffers,
    bestOffer: {
      name: bestOffer.name,
      type: bestOffer.type,
      contributionProfitCents: bestOffer.contributionProfitCents,
      contributionProfitUsd: bestOffer.contributionProfitUsd,
      incrementalProfitPerOrderCents: bestOffer.incrementalProfitPerOrderCents,
      incrementalProfitPerOrderUsd: bestOffer.incrementalProfitPerOrderUsd,
      requiredCvrLiftPct: bestOffer.requiredCvrLiftPct,
      verdict: bestOffer.verdict,
    },
  };

  const lines = [
    `Bundle & Discount Simulation (Baseline 1-unit profit: ${formatUsd(baseline.contributionProfitCents)}, ${baseline.contributionMarginPct}% CM):`,
    ...simulatedOffers.map((o) => {
      const liftLabel = !o.breakevenAchievable
        ? 'UNPROFITABLE (cannot break even)'
        : o.requiredCvrLiftPct <= 0
          ? `accretive (tolerates up to ${Math.abs(o.requiredCvrLiftPct)}% CVR drop)`
          : `needs +${o.requiredCvrLiftPct}% CVR lift`;
      const deltaSign = o.incrementalProfitPerOrderCents >= 0 ? '+' : '';
      return `- ${o.name} [${o.type}, ${o.units}u]: Profit ${formatUsd(BigInt(o.contributionProfitCents))} (${deltaSign}${formatUsd(BigInt(o.incrementalProfitPerOrderCents))}/order, ${o.marginDeltaPts >= 0 ? '+' : ''}${o.marginDeltaPts} pts) -> ${liftLabel}`;
    }),
    `- Best Offer by Contribution Profit/Order: ${bestOffer.name} (${formatUsd(BigInt(bestOffer.contributionProfitCents))}/order)`,
  ];

  return { structured, summaryText: lines.join('\n') };
}
