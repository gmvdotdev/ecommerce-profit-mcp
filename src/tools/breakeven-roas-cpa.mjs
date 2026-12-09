/**
 * Tool 3: compute_breakeven_roas_cpa
 * Exact BigInt integer-cent break-even ROAS, target-profit ROAS, max allowable CPA,
 * contribution-margin-adjusted MER (aMER), and LTV:CAC payback orders & months.
 */

import {
  DomainError,
  applyPctToCents,
  bigIntToSafeNumber,
  centsToUsd,
  divCeilPositive,
  divRoundHalfUp,
  formatUsd,
  parseDecimalToScaled,
  parseMoneyToCents,
  parsePctToScaled,
  pctNumber,
  ratioNumber,
} from '../lib/money.mjs';

function requireNonNegativeCents(value, fieldName) {
  const cents = parseMoneyToCents(value, fieldName);
  if (cents < 0n) {
    throw new DomainError('NEGATIVE_AMOUNT', `${fieldName} cannot be negative.`);
  }
  return cents;
}

function requirePctInRange(value, minPct, maxPct, fieldName, exclusiveMax = true) {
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

export function computeBreakevenRoasCpa(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const aovCents = parseMoneyToCents(input.aovUsd, 'aovUsd');
  if (aovCents <= 0n) {
    throw new DomainError('INVALID_AOV', 'aovUsd must be strictly greater than 0.');
  }

  const cogsCents = requireNonNegativeCents(input.cogsPerOrderUsd ?? 0, 'cogsPerOrderUsd');
  const shippingCents = requireNonNegativeCents(input.shippingFulfillmentUsd ?? 0, 'shippingFulfillmentUsd');
  const packagingCents = requireNonNegativeCents(input.packagingUsd ?? 0, 'packagingUsd');
  const otherVariableCents = requireNonNegativeCents(input.otherVariableCostUsd ?? 0, 'otherVariableCostUsd');
  const paymentFixedFeeCents = requireNonNegativeCents(input.paymentFixedFeeUsd ?? 0, 'paymentFixedFeeUsd');

  const platformFeePctScaled = requirePctInRange(input.platformFeePct ?? 0, 0, 100, 'platformFeePct', true);
  const returnRatePctScaled = requirePctInRange(input.returnRatePct ?? 0, 0, 100, 'returnRatePct', true);
  const targetNetMarginPctScaled = requirePctInRange(
    input.targetNetMarginPct ?? 0,
    0,
    100,
    'targetNetMarginPct',
    true,
  );
  const organicRevenueSharePctScaled = requirePctInRange(
    input.organicRevenueSharePct ?? 0,
    0,
    100,
    'organicRevenueSharePct',
    true,
  );

  const ltvOrdersMilli = parseDecimalToScaled(input.ltvOrders ?? 1, 3, 'ltvOrders');
  if (ltvOrdersMilli < 1000n || ltvOrdersMilli > 1_000_000n) {
    throw new DomainError('INVALID_LTV_ORDERS', 'ltvOrders must be between 1 and 1,000.');
  }

  const repeatOrderIntervalDaysMilli = parseDecimalToScaled(
    input.repeatOrderIntervalDays ?? 45,
    3,
    'repeatOrderIntervalDays',
  );
  if (repeatOrderIntervalDaysMilli < 1000n || repeatOrderIntervalDaysMilli > 3_650_000n) {
    throw new DomainError('INVALID_REPEAT_INTERVAL', 'repeatOrderIntervalDays must be between 1 and 3,650.');
  }

  const cacCents =
    input.cacUsd !== undefined && input.cacUsd !== null
      ? parseMoneyToCents(input.cacUsd, 'cacUsd')
      : null;
  if (cacCents !== null && cacCents <= 0n) {
    throw new DomainError('INVALID_CAC', 'cacUsd must be strictly greater than 0 when provided.');
  }

  const currentAdSpendCents =
    input.currentAdSpendUsd !== undefined && input.currentAdSpendUsd !== null
      ? requireNonNegativeCents(input.currentAdSpendUsd, 'currentAdSpendUsd')
      : null;
  const currentTotalStoreRevenueCents =
    input.currentTotalStoreRevenueUsd !== undefined && input.currentTotalStoreRevenueUsd !== null
      ? requireNonNegativeCents(input.currentTotalStoreRevenueUsd, 'currentTotalStoreRevenueUsd')
      : null;

  // 1. Exact Per-Order Contribution Economics
  const refundAllowanceCents = applyPctToCents(aovCents, returnRatePctScaled);
  const netRevenuePerOrderCents = aovCents - refundAllowanceCents;
  const platformFeeCents = applyPctToCents(aovCents, platformFeePctScaled) + paymentFixedFeeCents;
  const totalVariableCostsCents =
    cogsCents + shippingCents + packagingCents + platformFeeCents + otherVariableCents;
  const contributionProfitPerOrderCents = netRevenuePerOrderCents - totalVariableCostsCents;

  if (contributionProfitPerOrderCents <= 0n) {
    throw new DomainError(
      'NON_POSITIVE_CONTRIBUTION_MARGIN',
      `Per-order contribution profit is ${formatUsd(contributionProfitPerOrderCents)} (net revenue ${formatUsd(netRevenuePerOrderCents)} minus variable costs ${formatUsd(totalVariableCostsCents)}). Break-even ROAS is unachievable until contribution margin is positive.`,
      {
        netRevenuePerOrderCents: bigIntToSafeNumber(netRevenuePerOrderCents),
        totalVariableCostsCents: bigIntToSafeNumber(totalVariableCostsCents),
        contributionProfitPerOrderCents: bigIntToSafeNumber(contributionProfitPerOrderCents),
      },
    );
  }

  const contributionMarginPct = pctNumber(contributionProfitPerOrderCents, netRevenuePerOrderCents, 2);

  // 2. Break-Even ROAS & Max Allowable CPA
  const maxAllowableCpaCents = contributionProfitPerOrderCents;
  const breakEvenRoas = ratioNumber(netRevenuePerOrderCents, contributionProfitPerOrderCents, 2);
  const breakEvenRoasExact4 = ratioNumber(netRevenuePerOrderCents, contributionProfitPerOrderCents, 4);
  const breakEvenRoasOnGrossAov = ratioNumber(aovCents, contributionProfitPerOrderCents, 2);

  // 3. Target-Profit ROAS & Target CPA
  const targetProfitPerOrderCents = applyPctToCents(netRevenuePerOrderCents, targetNetMarginPctScaled);
  const targetMaxCpaCents = contributionProfitPerOrderCents - targetProfitPerOrderCents;
  const targetAchievable = targetMaxCpaCents > 0n;
  const targetProfitRoas = targetAchievable
    ? ratioNumber(netRevenuePerOrderCents, targetMaxCpaCents, 2)
    : null;
  const targetProfitRoasOnGrossAov = targetAchievable
    ? ratioNumber(aovCents, targetMaxCpaCents, 2)
    : null;

  // 4. Contribution-Margin-Adjusted MER (aMER)
  // Store-wide break-even MER equals breakEvenRoas on net revenue (total net revenue / total ad spend).
  // Contribution-Adjusted MER = Total Contribution Profit / Total Ad Spend (must be >= 1.00x to cover ads).
  // When organic share is > 0, paid-channel break-even ROAS on paid-only orders stays breakEvenRoas,
  // while store-wide blended MER at paid break-even = breakEvenRoas / (1 - organicShare).
  const paidShareScaled = 1_000_000n - organicRevenueSharePctScaled;
  const blendedBreakEvenMerAtOrganicMix = ratioNumber(
    netRevenuePerOrderCents * 1_000_000n,
    contributionProfitPerOrderCents * paidShareScaled,
    2,
  );

  let actualMerAnalysis = null;
  if (currentAdSpendCents !== null && currentTotalStoreRevenueCents !== null && currentAdSpendCents > 0n) {
    const actualMer = ratioNumber(currentTotalStoreRevenueCents, currentAdSpendCents, 2);
    const estimatedStoreContributionCents = divRoundHalfUp(
      currentTotalStoreRevenueCents * contributionProfitPerOrderCents,
      netRevenuePerOrderCents,
    );
    const contributionAdjustedMer = ratioNumber(estimatedStoreContributionCents, currentAdSpendCents, 2);
    const storeNetProfitAfterAdsCents = estimatedStoreContributionCents - currentAdSpendCents;
    actualMerAnalysis = {
      currentAdSpendCents: bigIntToSafeNumber(currentAdSpendCents),
      currentAdSpendUsd: centsToUsd(currentAdSpendCents),
      currentTotalStoreRevenueCents: bigIntToSafeNumber(currentTotalStoreRevenueCents),
      currentTotalStoreRevenueUsd: centsToUsd(currentTotalStoreRevenueCents),
      actualMer,
      estimatedStoreContributionCents: bigIntToSafeNumber(estimatedStoreContributionCents),
      estimatedStoreContributionUsd: centsToUsd(estimatedStoreContributionCents),
      contributionAdjustedMer,
      profitableOnAdSpend: storeNetProfitAfterAdsCents >= 0n,
      storeNetProfitAfterAdsCents: bigIntToSafeNumber(storeNetProfitAfterAdsCents),
      storeNetProfitAfterAdsUsd: centsToUsd(storeNetProfitAfterAdsCents),
    };
  }

  // 5. LTV:CAC & Payback Orders / Months
  const ltvNetRevenueCents = divRoundHalfUp(netRevenuePerOrderCents * ltvOrdersMilli, 1000n);
  const ltvContributionProfitCents = divRoundHalfUp(contributionProfitPerOrderCents * ltvOrdersMilli, 1000n);
  const evaluatedCacCents = cacCents ?? maxAllowableCpaCents;
  const evaluatedCacSource = cacCents !== null ? 'provided_cac' : 'first_order_breakeven_cpa';

  const ltvContributionToCacRatio = ratioNumber(ltvContributionProfitCents, evaluatedCacCents, 2);
  const ltvRevenueToCacRatio = ratioNumber(ltvNetRevenueCents, evaluatedCacCents, 2);
  const paybackOrdersExact = ratioNumber(evaluatedCacCents, contributionProfitPerOrderCents, 2);
  const paybackOrdersWhole = divCeilPositive(evaluatedCacCents, contributionProfitPerOrderCents);

  // First order happens on day 0; each additional order required takes repeatOrderIntervalDays
  const additionalOrdersNeeded = paybackOrdersWhole > 1n ? paybackOrdersWhole - 1n : 0n;
  const paybackDaysMilli = additionalOrdersNeeded * repeatOrderIntervalDaysMilli;
  // Continuous payback days based on fractional orders > 1:
  const continuousExtraNumerator =
    evaluatedCacCents > contributionProfitPerOrderCents
      ? evaluatedCacCents - contributionProfitPerOrderCents
      : 0n;
  const continuousPaybackDaysMilli = divRoundHalfUp(
    continuousExtraNumerator * repeatOrderIntervalDaysMilli,
    contributionProfitPerOrderCents,
  );
  const paybackDays = ratioNumber(paybackDaysMilli, 1000n, 1);
  const paybackMonths = ratioNumber(paybackDaysMilli, 30_000n, 2);
  const continuousPaybackMonths = ratioNumber(continuousPaybackDaysMilli, 30_000n, 2);

  const ltvBreakevenMaxCacCents = ltvContributionProfitCents;
  const ltv3xTargetMaxCacCents = divRoundHalfUp(ltvContributionProfitCents, 3n);
  const paysBackWithinLifetime = evaluatedCacCents <= ltvContributionProfitCents;

  const structured = {
    unitEconomics: {
      aovCents: bigIntToSafeNumber(aovCents),
      aovUsd: centsToUsd(aovCents),
      refundAllowanceCents: bigIntToSafeNumber(refundAllowanceCents),
      netRevenuePerOrderCents: bigIntToSafeNumber(netRevenuePerOrderCents),
      netRevenuePerOrderUsd: centsToUsd(netRevenuePerOrderCents),
      platformFeeCents: bigIntToSafeNumber(platformFeeCents),
      totalVariableCostsCents: bigIntToSafeNumber(totalVariableCostsCents),
      totalVariableCostsUsd: centsToUsd(totalVariableCostsCents),
      contributionProfitPerOrderCents: bigIntToSafeNumber(contributionProfitPerOrderCents),
      contributionProfitPerOrderUsd: centsToUsd(contributionProfitPerOrderCents),
      contributionMarginPct,
    },
    breakeven: {
      breakEvenRoas,
      breakEvenRoasExact4,
      breakEvenRoasOnGrossAov,
      maxAllowableCpaCents: bigIntToSafeNumber(maxAllowableCpaCents),
      maxAllowableCpaUsd: centsToUsd(maxAllowableCpaCents),
    },
    targetProfit: {
      targetNetMarginPct: Number(input.targetNetMarginPct ?? 0),
      achievable: targetAchievable,
      targetProfitPerOrderCents: bigIntToSafeNumber(targetProfitPerOrderCents),
      targetProfitPerOrderUsd: centsToUsd(targetProfitPerOrderCents),
      targetMaxCpaCents: targetAchievable ? bigIntToSafeNumber(targetMaxCpaCents) : null,
      targetMaxCpaUsd: targetAchievable ? centsToUsd(targetMaxCpaCents) : null,
      targetProfitRoas,
      targetProfitRoasOnGrossAov,
      ...(targetAchievable
        ? {}
        : {
            reason: `Target net margin (${Number(input.targetNetMarginPct ?? 0)}%) meets or exceeds pre-ad contribution margin (${contributionMarginPct}%).`,
          }),
    },
    mer: {
      breakEvenStoreMer: breakEvenRoas,
      organicRevenueSharePct: Number(input.organicRevenueSharePct ?? 0),
      blendedBreakEvenMerAtOrganicMix,
      requiredContributionAdjustedMer: 1.0,
      actual: actualMerAnalysis,
    },
    ltvCacPayback: {
      ltvOrders: ratioNumber(ltvOrdersMilli, 1000n, 2),
      repeatOrderIntervalDays: ratioNumber(repeatOrderIntervalDaysMilli, 1000n, 1),
      ltvNetRevenueCents: bigIntToSafeNumber(ltvNetRevenueCents),
      ltvNetRevenueUsd: centsToUsd(ltvNetRevenueCents),
      ltvContributionProfitCents: bigIntToSafeNumber(ltvContributionProfitCents),
      ltvContributionProfitUsd: centsToUsd(ltvContributionProfitCents),
      evaluatedCacCents: bigIntToSafeNumber(evaluatedCacCents),
      evaluatedCacUsd: centsToUsd(evaluatedCacCents),
      evaluatedCacSource,
      ltvContributionToCacRatio,
      ltvRevenueToCacRatio,
      paybackOrdersExact,
      paybackOrdersWhole: bigIntToSafeNumber(paybackOrdersWhole),
      paybackDays,
      paybackMonths,
      continuousPaybackMonths,
      paysBackWithinLifetime,
      ltvBreakevenMaxCacCents: bigIntToSafeNumber(ltvBreakevenMaxCacCents),
      ltvBreakevenMaxCacUsd: centsToUsd(ltvBreakevenMaxCacCents),
      ltv3xTargetMaxCacCents: bigIntToSafeNumber(ltv3xTargetMaxCacCents),
      ltv3xTargetMaxCacUsd: centsToUsd(ltv3xTargetMaxCacCents),
    },
  };

  const lines = [
    `Break-Even ROAS & CPA (AOV ${formatUsd(aovCents)}, CM ${contributionMarginPct}%):`,
    `- Contribution Profit/Order: ${formatUsd(contributionProfitPerOrderCents)} -> Max Allowable CPA: ${formatUsd(maxAllowableCpaCents)}`,
    `- Break-Even ROAS: ${breakEvenRoas}x (net revenue) / ${breakEvenRoasOnGrossAov}x (gross AOV)`,
  ];
  if (Number(input.targetNetMarginPct ?? 0) > 0) {
    lines.push(
      targetAchievable
        ? `- Target ${Number(input.targetNetMarginPct)}% Net Margin: Target ROAS ${targetProfitRoas}x | Target CPA ${formatUsd(targetMaxCpaCents)}`
        : `- Target ${Number(input.targetNetMarginPct)}% Net Margin: Unachievable (exceeds ${contributionMarginPct}% CM)`,
    );
  }
  lines.push(
    `- LTV:CAC (${structured.ltvCacPayback.ltvOrders} orders, CAC ${formatUsd(evaluatedCacCents)}): ${ltvContributionToCacRatio}x contribution LTV:CAC | Payback: ${paybackOrdersWhole} order${paybackOrdersWhole > 1n ? 's' : ''} (${paybackMonths} mo)`,
  );
  if (actualMerAnalysis) {
    lines.push(
      `- Actual MER: ${actualMerAnalysis.actualMer}x | Contribution-Adjusted MER (aMER): ${actualMerAnalysis.contributionAdjustedMer}x (${actualMerAnalysis.profitableOnAdSpend ? 'profitable' : 'unprofitable'})`,
    );
  }

  return { structured, summaryText: lines.join('\n') };
}
