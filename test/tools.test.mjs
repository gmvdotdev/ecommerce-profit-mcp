import test from 'node:test';
import assert from 'node:assert/strict';

import { DomainError } from '../src/lib/money.mjs';
import { calculateUnitEconomics, SUPPORTED_PLATFORMS } from '../src/tools/unit-economics.mjs';
import { estimateAmazonFbaFees } from '../src/tools/amazon-fba-fees.mjs';
import { computeBreakevenRoasCpa } from '../src/tools/breakeven-roas-cpa.mjs';
import { auditAdCampaignCsv } from '../src/tools/ad-campaign-csv.mjs';
import { simulateBundleDiscountMargin } from '../src/tools/bundle-discount-margin.mjs';
import {
  CANONICAL_RFM_SEGMENTS,
  analyzeCohortRfmCsv,
  classifyRfmSegment,
} from '../src/tools/cohort-rfm-csv.mjs';

test('Tool 1 (calculate_unit_economics): exact penny reconciliation across all 5 platforms', () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const { structured, summaryText } = calculateUnitEconomics({
      platform,
      retailPriceUsd: 49.99,
      unitsPerOrder: 2,
      discountPct: 10,
      customerShippingPaidUsd: 5.0,
      cogsPerUnitUsd: 11.25,
      shippingFulfillmentPerOrderUsd: 6.5,
      packagingPerOrderUsd: 1.1,
      returnRatePct: 5,
      returnProcessingCostPerReturnUsd: 4.0,
      returnSalvageRatePct: 80,
      adSpendPerOrderUsd: 12.0,
      monthlyFixedCostsUsd: 5000,
    });

    assert.equal(structured.platform, platform);
    assert.ok(summaryText.includes('Unit Economics'));

    // Exact penny identity check: zero float drift
    const p = structured.orderPnl;
    assert.equal(p.grossMerchandiseCents, 9998);
    assert.equal(p.grossMerchandiseCents - p.totalDiscountCents, p.netProductRevenueCents);
    assert.equal(p.netProductRevenueCents + p.customerShippingPaidCents, p.grossCollectedRevenueCents);
    assert.equal(p.grossCollectedRevenueCents - p.refundAllowanceCents, p.netRecognizedRevenueCents);
    assert.equal(p.netRecognizedRevenueCents - p.effectiveCogsCents, p.grossProfitCents);
    assert.equal(
      p.grossProfitCents -
        p.shippingFulfillmentCents -
        p.packagingCents -
        p.totalPlatformFeesCents -
        p.returnHandlingCostCents,
      p.contributionBeforeAdsCents,
    );
    assert.equal(p.contributionBeforeAdsCents - p.adSpendPerOrderCents, p.netContributionCents);
    assert.equal(structured.breakEvenMonthly.achievable, true);
    assert.ok(structured.breakEvenMonthly.breakEvenOrders > 0);
  }
});

test('Tool 1 (calculate_unit_economics): Etsy listing fee & Amazon $0.30 minimum referral floor', () => {
  const etsy = calculateUnitEconomics({
    platform: 'etsy',
    retailPriceUsd: 25.0,
    unitsPerOrder: 3,
    cogsPerUnitUsd: 5.0,
  }).structured;
  assert.equal(etsy.orderPnl.listingFeeCents, 60); // 3 * $0.20
  assert.equal(etsy.orderPnl.platformReferralFeeCents, 488); // 6.5% of $75.00 = 4.875 -> 488c
  assert.equal(etsy.orderPnl.paymentProcessingFeeCents, 250); // 3.0% of $75.00 ($2.25) + $0.25 = 250c

  const cheapAmazon = calculateUnitEconomics({
    platform: 'amazon',
    retailPriceUsd: 1.5,
    unitsPerOrder: 1,
    cogsPerUnitUsd: 0.2,
  }).structured;
  assert.equal(cheapAmazon.feeAssumptions.minReferralFloorApplied, true);
  assert.equal(cheapAmazon.orderPnl.platformReferralFeeCents, 30); // $0.30 min floor instead of 15% ($0.23)

  assert.throws(
    () => calculateUnitEconomics({ platform: 'shopify', retailPriceUsd: 20, discountFixedUsd: 20 }),
    (err) => err instanceof DomainError && err.code === 'INVALID_DISCOUNT',
  );
  assert.throws(
    () => calculateUnitEconomics({ platform: 'shopify', retailPriceUsd: -5 }),
    (err) => err instanceof DomainError && err.code === 'INVALID_PRICE',
  );
});

test('Tool 2 (estimate_amazon_fba_fees): classifies all 5 2026 US FBA size tiers & exact fees', () => {
  // 1. Small Standard + Low-Price FBA (<$10) + Beauty 8% <=$10 + $0.30 floor check
  const smallStd = estimateAmazonFbaFees({
    sellingPriceUsd: 8.99,
    lengthIn: 6,
    widthIn: 4,
    heightIn: 0.5,
    unitWeightOz: 4,
    category: 'beauty',
    season: 'off_peak',
  }).structured;
  assert.equal(smallStd.classification.sizeTier, 'small_standard');
  assert.equal(smallStd.classification.billableWeightSource, 'unit_weight');
  assert.equal(smallStd.fees.lowPriceDiscountApplied, true);
  assert.equal(smallStd.fees.lowPriceFbaDiscountCents, 77);
  assert.equal(smallStd.fees.fulfillmentFeeCents, 315 - 77);
  assert.equal(smallStd.fees.referralFeeCents, 72); // 8% of $8.99 = 71.92c -> 72c

  // 2. Large Standard where dimensional weight exceeds unit weight (peak vs off-peak)
  const largeStdOff = estimateAmazonFbaFees({
    sellingPriceUsd: 34.95,
    lengthIn: 4.2,
    widthIn: 10.5,
    heightIn: 4.2, // unsorted dims should auto-sort
    unitWeightLb: 0.95,
    category: 'home_kitchen',
    season: 'off_peak',
    monthsInStorage: 1,
  }).structured;
  const largeStdPeak = estimateAmazonFbaFees({
    sellingPriceUsd: 34.95,
    lengthIn: 10.5,
    widthIn: 4.2,
    heightIn: 4.2,
    unitWeightLb: 0.95,
    category: 'home_kitchen',
    season: 'peak',
    monthsInStorage: 1,
  }).structured;
  assert.equal(largeStdOff.classification.sizeTier, 'large_standard');
  assert.equal(largeStdOff.classification.sortedDimensionsIn.longest, 10.5);
  assert.equal(largeStdOff.classification.billableWeightSource, 'dimensional_weight');
  assert.ok(largeStdPeak.fees.fulfillmentFeeCents > largeStdOff.fees.fulfillmentFeeCents);
  assert.ok(largeStdPeak.fees.monthlyStorageFeeCents > largeStdOff.fees.monthlyStorageFeeCents);

  // 3. Small Bulky
  const smallBulky = estimateAmazonFbaFees({
    sellingPriceUsd: 79.0,
    lengthIn: 24,
    widthIn: 15,
    heightIn: 10,
    unitWeightLb: 8,
    category: 'sports_outdoors',
    season: 'off_peak',
  }).structured;
  assert.equal(smallBulky.classification.sizeTier, 'small_bulky');
  assert.equal(smallBulky.classification.billableWeightSource, 'dimensional_weight'); // 3600/139 = 25.899 lb

  // 4. Large Bulky
  const largeBulky = estimateAmazonFbaFees({
    sellingPriceUsd: 149.0,
    lengthIn: 45,
    widthIn: 20,
    heightIn: 15,
    unitWeightLb: 30,
    category: 'furniture',
    season: 'off_peak',
  }).structured;
  assert.equal(largeBulky.classification.sizeTier, 'large_bulky');
  assert.equal(largeBulky.fees.referralFeeCents, 2235); // 15% of $149

  // 5. Extra Large + minimum referral floor check on ultra-low item
  const extraLarge = estimateAmazonFbaFees({
    sellingPriceUsd: 499.0,
    lengthIn: 65,
    widthIn: 30,
    heightIn: 20,
    unitWeightLb: 55,
    category: 'furniture',
    season: 'off_peak',
  }).structured;
  assert.equal(extraLarge.classification.sizeTier, 'extra_large');
  // Furniture: 15% of $200 ($30) + 10% of $299 ($29.90) = $59.90 = 5990 cents
  assert.equal(extraLarge.fees.referralFeeCents, 5990);

  const floorItem = estimateAmazonFbaFees({
    sellingPriceUsd: 1.5,
    lengthIn: 5,
    widthIn: 4,
    heightIn: 0.5,
    unitWeightOz: 2,
    category: 'general',
  }).structured;
  assert.equal(floorItem.fees.referralMinFloorApplied, true);
  assert.equal(floorItem.fees.referralFeeCents, 30);

  // Missing weight returns DomainError
  assert.throws(
    () => estimateAmazonFbaFees({ sellingPriceUsd: 20, lengthIn: 5, widthIn: 5, heightIn: 5 }),
    (err) => err instanceof DomainError && err.code === 'MISSING_WEIGHT',
  );
});

test('Tool 3 (compute_breakeven_roas_cpa): exact ROAS, target CPA, aMER & LTV:CAC payback', () => {
  const { structured } = computeBreakevenRoasCpa({
    aovUsd: 100,
    cogsPerOrderUsd: 25,
    shippingFulfillmentUsd: 7,
    packagingUsd: 2,
    platformFeePct: 3,
    paymentFixedFeeUsd: 0.3,
    returnRatePct: 0,
    targetNetMarginPct: 15,
    currentAdSpendUsd: 10000,
    currentTotalStoreRevenueUsd: 35000,
    ltvOrders: 2.5,
    repeatOrderIntervalDays: 30,
    cacUsd: 80,
  });

  // Variable costs = 2500 + 700 + 200 + 300 + 30 = 3730 cents -> CM = 6270 cents (62.70%)
  assert.equal(structured.unitEconomics.contributionProfitPerOrderCents, 6270);
  assert.equal(structured.breakeven.maxAllowableCpaCents, 6270);
  assert.equal(structured.breakeven.breakEvenRoas, 1.59); // 10000 / 6270 = 1.59489 -> 1.59
  // Target 15% net margin -> 1500 cents profit -> targetMaxCpa = 4770 cents -> targetROAS = 10000/4770 = 2.10
  assert.equal(structured.targetProfit.achievable, true);
  assert.equal(structured.targetProfit.targetMaxCpaCents, 4770);
  assert.equal(structured.targetProfit.targetProfitRoas, 2.1);
  // Actual MER = 3.5x; aMER = (35000 * 0.627) / 10000 = 2.19x
  assert.equal(structured.mer.actual.actualMer, 3.5);
  assert.equal(structured.mer.actual.contributionAdjustedMer, 2.19);
  // LTV contribution = 6270 * 2.5 = 15675 cents; CAC = 8000 -> LTV:CAC = 1.96; paybackOrdersWhole = ceil(8000/6270) = 2 orders -> 30 days (1.0 mo)
  assert.equal(structured.ltvCacPayback.ltvContributionProfitCents, 15675);
  assert.equal(structured.ltvCacPayback.paybackOrdersWhole, 2);
  assert.equal(structured.ltvCacPayback.paybackMonths, 1);

  // Unachievable target margin > CM
  const highTarget = computeBreakevenRoasCpa({
    aovUsd: 50,
    cogsPerOrderUsd: 30,
    targetNetMarginPct: 50,
  }).structured;
  assert.equal(highTarget.targetProfit.achievable, false);

  // Non-positive contribution margin throws DomainError
  assert.throws(
    () => computeBreakevenRoasCpa({ aovUsd: 20, cogsPerOrderUsd: 25 }),
    (err) => err instanceof DomainError && err.code === 'NON_POSITIVE_CONTRIBUTION_MARGIN',
  );
});

test('Tool 4 (audit_ad_campaign_csv): detects wasted spend, creative fatigue, unprofitable ROAS & deterministic sorting', () => {
  const csv = [
    'Platform,Campaign Name,Ad Set Name,Ad Name,Amount spent (USD),Purchases conversion value,Impressions,Link clicks,Purchases,Frequency',
    'Meta,Scale Winners,Broad,Video 1,$500.00,$2000.00,50000,1200,40,1.8',
    'Meta,Fatigued Retarget,RTG 14d,Static 2,$300.00,$750.00,40000,200,12,4.5',
    'TikTok,Zero Conv Bleed,Interest,Clip 9,$180.40,$0.00,30000,300,0,2.0',
    'Google,Unprofitable PMax,All,Feed,$400.00,$600.00,60000,900,10,2.1',
    'Meta,Total,,,$1380.40,$3350.00,180000,2600,62,2.5',
  ].join('\n');

  const { structured } = auditAdCampaignCsv({
    csvText: csv,
    breakEvenRoas: 2.0,
    targetRoas: 3.0,
    fatigueFrequencyThreshold: 3.5,
    fatigueCtrPctThreshold: 1.0,
    minSpendForActionUsd: 50,
  });

  assert.equal(structured.meta.rowsProcessed, 4);
  assert.equal(structured.meta.skippedRows, 1); // Total row skipped
  assert.equal(structured.summary.totalSpendCents, 138040);
  assert.equal(structured.summary.totalRevenueCents, 335000);
  assert.equal(structured.summary.wastedSpendCents, 18040);
  assert.equal(structured.diagnostics.wastedEntityCount, 1);
  assert.equal(structured.diagnostics.fatiguedEntityCount, 1);
  assert.equal(structured.diagnostics.unprofitableEntityCount, 1);
  assert.equal(structured.actions[0].action, 'kill');
  assert.equal(structured.actions[0].campaign, 'Zero Conv Bleed');
  assert.equal(structured.actions.some((a) => a.flags.includes('CREATIVE_FATIGUE') && a.action === 'fix'), true);
  assert.equal(structured.actions.some((a) => a.campaign === 'Scale Winners' && a.action === 'scale'), true);

  // Determinism check: identical runs produce byte-identical JSON
  const run2 = auditAdCampaignCsv({
    csvText: csv,
    breakEvenRoas: 2.0,
    targetRoas: 3.0,
    fatigueFrequencyThreshold: 3.5,
    fatigueCtrPctThreshold: 1.0,
    minSpendForActionUsd: 50,
  }).structured;
  assert.deepEqual(structured, run2);
});

test('Tool 5 (simulate_bundle_discount_margin): exact incremental profit, margin delta & required CVR lift', () => {
  const { structured } = simulateBundleDiscountMargin({
    unitPriceUsd: 50,
    unitCogsUsd: 10,
    baseShippingCostUsd: 5,
    incrementalShippingPerExtraUnitUsd: 1,
    packagingCostUsd: 1,
    customerShippingPaidUsd: 5,
    platformFeePct: 0,
    paymentFixedFeeUsd: 0,
    baselineConversionRatePct: 2.0,
    offers: [
      { name: '20% Off Single', type: 'tiered_volume', quantity: 1, discountPct: 20, freeShipping: false },
      { name: '2-Pack Bundle $85', type: 'bundle', quantity: 2, bundlePriceUsd: 85, freeShipping: true },
      { name: 'BOGO Free', type: 'bogo', buyQuantity: 1, getQuantity: 1, getDiscountPct: 100, freeShipping: false },
      { name: 'Free Ship $80+', type: 'free_shipping_threshold', freeShippingThresholdUsd: 80 },
    ],
  });

  // Baseline: Rev = $50 + $5 = $55 (5500c); Costs = $10 + $5 + $1 = $16 (1600c); Profit = $39 (3900c)
  assert.equal(structured.baseline.contributionProfitCents, 3900);

  // 20% Off Single: Rev = $40 + $5 = $45 (4500c); Costs = $16 (1600c); Profit = $29 (2900c)
  // Delta = -1000c; Required CVR lift = (3900 - 2900) / 2900 = +34.48%
  const single20 = structured.offers[0];
  assert.equal(single20.contributionProfitCents, 2900);
  assert.equal(single20.incrementalProfitPerOrderCents, -1000);
  assert.equal(single20.requiredCvrLiftPct, 34.48);
  assert.equal(single20.requiredConversionRatePct, 2.69); // 2.0% * 3900/2900 = 2.6896 -> 2.69%

  // 2-Pack Bundle $85 free shipping: Rev = 8500c; Costs = 2000 + 600 + 100 = 2700c; Profit = 5800c (+1900c accretive!)
  const bundle2 = structured.offers[1];
  assert.equal(bundle2.contributionProfitCents, 5800);
  assert.equal(bundle2.incrementalProfitPerOrderCents, 1900);
  assert.equal(bundle2.verdict, 'accretive');
  assert.ok(bundle2.requiredCvrLiftPct < 0);

  // Free Ship $80+: auto-computes min 2 units ($100 >= $80) -> free shipping unlocked!
  const freeShip = structured.offers[3];
  assert.equal(freeShip.units, 2);
  assert.equal(freeShip.freeShippingApplied, true);
  assert.equal(freeShip.contributionProfitCents, 7300); // 10000 - 2000 - 600 - 100
  assert.equal(structured.bestOffer.name, 'Free Ship $80+');
});

test('Tool 6 (analyze_cohort_rfm_csv): Hazen quintiles, all 11 canonical DTC segments, deduplication & win-back priority', () => {
  // Verify all 11 canonical segments are reachable across the 5x5 RFM grid
  const reached = new Set();
  for (let r = 1; r <= 5; r++) {
    for (let f = 1; f <= 5; f++) {
      for (let m = 1; m <= 5; m++) {
        reached.add(classifyRfmSegment(r, f, m));
      }
    }
  }
  assert.equal(reached.size, 11);
  for (const seg of CANONICAL_RFM_SEGMENTS) {
    assert.ok(reached.has(seg), `Segment "${seg}" must be reachable`);
  }

  // Test order_id line-item deduplication + cancelled order exclusion + exact cents
  const csv = [
    'order_id,customer_id,order_date,order_amount,status',
    'O1,vip_active,2026-11-30,$100.10,paid',
    'O1,vip_active,2026-11-30,$49.90,paid', // same order_id O1 -> frequency 1, amount $150.00
    'O2,vip_active,2026-10-15,$200.00,paid',
    'O3,vip_active,2026-09-01,$180.00,paid',
    'O4,vip_churned,2025-11-01,$300.00,paid',
    'O5,vip_churned,2025-09-15,$250.00,paid',
    'O6,vip_churned,2025-08-01,$220.00,paid',
    'O7,new_buyer,2026-11-29,$35.00,paid',
    'O8,lost_buyer,2025-06-01,$25.00,paid',
    'O9,mid_buyer,2026-08-15,$90.00,paid',
    'O10,mid_buyer,2026-07-10,$85.00,paid',
    'O11,lost_buyer,2026-11-28,$500.00,refunded',
  ].join('\n');

  const { structured } = analyzeCohortRfmCsv({ csvText: csv, asOfDate: '2026-12-01' });
  assert.equal(structured.meta.asOfDate, '2026-12-01');
  assert.equal(structured.summary.uniqueCustomers, 5);
  assert.equal(structured.summary.totalOrdersProcessed, 10); // O1 deduped, O11 excluded
  assert.equal(structured.summary.excludedOrdersCount, 1);
  assert.equal(structured.summary.totalRevenueCents, 153500);
  assert.equal(structured.segments.length, 11);

  const totalSegCustomers = structured.segments.reduce((s, x) => s + x.customerCount, 0);
  const totalSegRevenue = structured.segments.reduce((s, x) => s + x.revenueCents, 0);
  assert.equal(totalSegCustomers, 5);
  assert.equal(totalSegRevenue, 153500);

  // vip_churned (high F & M, very stale R) must be #1 priority win-back ("Cannot Lose Them")
  assert.equal(structured.priorityWinBackCustomers[0].customerId, 'vip_churned');
  assert.equal(structured.priorityWinBackCustomers[0].segment, 'Cannot Lose Them');

  // Default asOfDate determinism (without passing asOfDate)
  const autoRun = analyzeCohortRfmCsv({ csvText: csv }).structured;
  assert.equal(autoRun.meta.asOfDate, '2026-12-01'); // max paid order date 2026-11-30 + 1 day
});

test('Tool 2 (estimate_amazon_fba_fees): apparel surcharge, dangerous goods storage, and Extra-Large 150+ lb unit-weight rule', () => {
  const apparelStd = estimateAmazonFbaFees({
    sellingPriceUsd: 24.99,
    lengthIn: 12,
    widthIn: 9,
    heightIn: 0.6,
    unitWeightOz: 6,
    category: 'apparel',
    season: 'off_peak',
  }).structured;
  assert.equal(apparelStd.isApparel, true);
  assert.equal(apparelStd.classification.sizeTier, 'small_standard');
  assert.equal(apparelStd.fees.fulfillmentFeeCents, 342); // Apparel 6oz rate
  assert.equal(apparelStd.fees.referralFeeCents, 425); // 17% of $24.99 = 424.83 -> 425c

  const hazmatPeak = estimateAmazonFbaFees({
    sellingPriceUsd: 29.0,
    lengthIn: 16,
    widthIn: 13.5,
    heightIn: 8, // 16 * 13.5 * 8 = 1728 cu in = 1.0000 cu ft exact, Large Standard
    unitWeightLb: 2,
    category: 'beauty',
    isDangerousGoods: true,
    season: 'peak',
    monthsInStorage: 1,
  }).structured;
  assert.equal(hazmatPeak.classification.sizeTier, 'large_standard');
  assert.equal(hazmatPeak.classification.cubicFeet, 1);
  assert.equal(hazmatPeak.fees.monthlyStorageFeeCents, 363); // $3.63/cu ft standard dangerous goods peak

  const hazmatBulkyPeak = estimateAmazonFbaFees({
    sellingPriceUsd: 49.0,
    lengthIn: 12,
    widthIn: 12,
    heightIn: 12, // 1728 cu in = 1.0000 cu ft, shortest > 8" => Small Bulky
    unitWeightLb: 4,
    category: 'automotive',
    isDangerousGoods: true,
    season: 'peak',
    monthsInStorage: 1,
  }).structured;
  assert.equal(hazmatBulkyPeak.classification.sizeTier, 'small_bulky');
  assert.equal(hazmatBulkyPeak.fees.monthlyStorageFeeCents, 243); // $2.43/cu ft bulky dangerous goods peak

  const xlHeavy = estimateAmazonFbaFees({
    sellingPriceUsd: 899.0,
    lengthIn: 72,
    widthIn: 40,
    heightIn: 30,
    unitWeightLb: 160,
    category: 'furniture',
    season: 'off_peak',
  }).structured;
  assert.equal(xlHeavy.classification.sizeTier, 'extra_large');
  assert.equal(xlHeavy.classification.billableWeightSource, 'unit_weight'); // >150 lb uses unit weight only
  assert.equal(xlHeavy.fees.fulfillmentFeeCents, 19495 + 9 * 19); // 194.95 + 9 * 0.19 = 196.66
});

test('Tool 5 (simulate_bundle_discount_margin): multi-SKU bundleItems and margin-negative BOGO edge case', () => {
  const { structured } = simulateBundleDiscountMargin({
    unitPriceUsd: 30,
    unitCogsUsd: 16,
    baseShippingCostUsd: 6,
    incrementalShippingPerExtraUnitUsd: 1,
    packagingCostUsd: 1,
    customerShippingPaidUsd: 0,
    platformFeePct: 3,
    paymentFixedFeeUsd: 0.3,
    offers: [
      {
        name: 'Custom Trio Kit',
        type: 'bundle',
        bundlePriceUsd: 78,
        bundleItems: [
          { quantity: 1, unitPriceUsd: 30, unitCogsUsd: 10 },
          { quantity: 1, unitPriceUsd: 35, unitCogsUsd: 11 },
          { quantity: 1, unitPriceUsd: 25, unitCogsUsd: 7 },
        ],
      },
      {
        name: 'Deep BOGO Loss Leader',
        type: 'bogo',
        buyQuantity: 1,
        getQuantity: 1,
        getDiscountPct: 100,
      },
    ],
  });

  // Custom Trio Kit: Rev 7800c, COGS 2800c, Ship 800c, Pack 100c, Fees 264c -> Profit 3836c
  assert.equal(structured.offers[0].units, 3);
  assert.equal(structured.offers[0].cogsCents, 2800);
  assert.equal(structured.offers[0].contributionProfitCents, 3836);
  assert.equal(structured.offers[0].verdict, 'accretive');

  // Deep BOGO Loss Leader: Rev 3000c, COGS 3200c + Ship 700c + Pack 100c + Fees 120c -> negative!
  assert.equal(structured.offers[1].breakevenAchievable, false);
  assert.equal(structured.offers[1].requiredCvrLiftPct, null);
  assert.equal(structured.offers[1].verdict, 'margin_negative');
});

test('Tool 4 & Tool 6: TSV/semicolon inputs, prototype-polluting headers, and single-customer RFM', () => {
  const tsvAds = [
    '__proto__\tcampaign\tcost\tconv_value\timpressions\tclicks\tconversions\treach',
    'hack\tSearch Core\t$100.00\t$450.00\t20000\t600\t12\t5000',
  ].join('\n');
  const adRes = auditAdCampaignCsv({ csvText: tsvAds, delimiter: 'auto', breakEvenRoas: 2.0 }).structured;
  assert.equal(adRes.meta.delimiter, '\t');
  assert.equal(adRes.meta.blockedUnsafeHeaders, 1);
  assert.equal(adRes.summary.blendedRoas, 4.5);
  // Frequency derived from impressions / reach = 20000 / 5000 = 4.0, CTR = 3% (not fatigued)
  assert.equal(adRes.diagnostics.fatiguedEntityCount, 0);
  assert.equal(adRes.actions[0].action, 'scale');

  const singleRfm = 'constructor;email;date;total\nevil;solo@example.com;2026-11-15;89,50';
  const rfmRes = analyzeCohortRfmCsv({ csvText: singleRfm, delimiter: 'auto' }).structured;
  assert.equal(rfmRes.meta.delimiter, ';');
  assert.equal(rfmRes.meta.blockedUnsafeHeaders, 1);
  assert.equal(rfmRes.summary.uniqueCustomers, 1);
  assert.equal(rfmRes.summary.totalRevenueCents, 8950);
  assert.equal(rfmRes.meta.asOfDate, '2026-11-16');
});
