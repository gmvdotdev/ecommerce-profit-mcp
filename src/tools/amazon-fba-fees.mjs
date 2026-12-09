/**
 * Tool 2: estimate_amazon_fba_fees
 * 2026 US Amazon FBA size-tier classifier, exact BigInt dimensional weight (L*W*H/139),
 * billable shipping weight, FBA fulfillment fee, category referral fee ($0.30 floor),
 * Jan-Sep off-peak vs Oct-Dec peak monthly storage fee, and net seller payout & margin.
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
  minBigInt,
  parseDecimalToScaled,
  parseMoneyToCents,
  parsePctToScaled,
  pctNumber,
  ratioNumber,
} from '../lib/money.mjs';

const MILLI = 1_000n;
const MICRO_OZ_PER_OZ = 1_000_000n;
const MICRO_OZ_PER_LB = 16_000_000n;
const DIM_WEIGHT_DIVISOR = 139n;
const CUBIC_INCHES_PER_CUBIC_FOOT = 1728n;
const MIN_REFERRAL_FEE_CENTS = 30n;
const LOW_PRICE_FBA_THRESHOLD_CENTS = 1000n; // < $10.00
const LOW_PRICE_FBA_DISCOUNT_CENTS = 77n; // -$0.77

export const AMAZON_FBA_CATEGORIES = [
  'general',
  'home_kitchen',
  'beauty',
  'health_personal_care',
  'baby',
  'apparel',
  'shoes_handbags',
  'consumer_electronics',
  'computers',
  'electronics_accessories',
  'toys_games',
  'sports_outdoors',
  'pet_supplies',
  'office_products',
  'automotive',
  'grocery_gourmet',
  'furniture',
  'jewelry',
  'watches',
  'custom',
];

// 2026 US Small Standard fulfillment fees (2 oz brackets up to 16 oz), in exact cents
const SMALL_STANDARD_NON_APPAREL = [
  { maxOz: 2n, offPeak: 306n, peak: 325n },
  { maxOz: 4n, offPeak: 315n, peak: 334n },
  { maxOz: 6n, offPeak: 324n, peak: 344n },
  { maxOz: 8n, offPeak: 333n, peak: 353n },
  { maxOz: 10n, offPeak: 343n, peak: 364n },
  { maxOz: 12n, offPeak: 353n, peak: 374n },
  { maxOz: 14n, offPeak: 360n, peak: 382n },
  { maxOz: 16n, offPeak: 365n, peak: 387n },
];

const SMALL_STANDARD_APPAREL = [
  { maxOz: 2n, offPeak: 327n, peak: 348n },
  { maxOz: 4n, offPeak: 334n, peak: 356n },
  { maxOz: 6n, offPeak: 342n, peak: 365n },
  { maxOz: 8n, offPeak: 349n, peak: 372n },
  { maxOz: 10n, offPeak: 357n, peak: 380n },
  { maxOz: 12n, offPeak: 365n, peak: 389n },
  { maxOz: 14n, offPeak: 373n, peak: 397n },
  { maxOz: 16n, offPeak: 381n, peak: 406n },
];

// 2026 US Large Standard fulfillment fees (4 oz brackets up to 3 lb = 48 oz), in exact cents
const LARGE_STANDARD_NON_APPAREL = [
  { maxOz: 4n, offPeak: 368n, peak: 392n },
  { maxOz: 8n, offPeak: 390n, peak: 416n },
  { maxOz: 12n, offPeak: 415n, peak: 443n },
  { maxOz: 16n, offPeak: 455n, peak: 484n },
  { maxOz: 20n, offPeak: 499n, peak: 529n },
  { maxOz: 24n, offPeak: 537n, peak: 568n },
  { maxOz: 28n, offPeak: 552n, peak: 584n },
  { maxOz: 32n, offPeak: 577n, peak: 610n },
  { maxOz: 36n, offPeak: 587n, peak: 626n },
  { maxOz: 40n, offPeak: 605n, peak: 645n },
  { maxOz: 44n, offPeak: 621n, peak: 662n },
  { maxOz: 48n, offPeak: 662n, peak: 704n },
];

const LARGE_STANDARD_APPAREL_SURCHARGE_CENTS = 40n;

// 2026 US Monthly Storage Fee Rates per cubic foot (cents)
const STORAGE_RATE_CENTS_PER_CUFT = {
  standard: {
    regular: { off_peak: 78n, peak: 240n },
    dangerous: { off_peak: 99n, peak: 363n },
  },
  bulky_or_xl: {
    regular: { off_peak: 56n, peak: 140n },
    dangerous: { off_peak: 78n, peak: 243n },
  },
};

function classifySizeTier({ longestMilliIn, medianMilliIn, shortestMilliIn, lengthPlusGirthMilliIn, unitWeightMicroOz }) {
  // Small Standard: <= 1 lb (16 oz), <= 15" x 12" x 0.75"
  if (
    unitWeightMicroOz <= 16n * MICRO_OZ_PER_OZ &&
    longestMilliIn <= 15_000n &&
    medianMilliIn <= 12_000n &&
    shortestMilliIn <= 750n
  ) {
    return 'small_standard';
  }

  // Large Standard: <= 20 lb, <= 18" x 14" x 8"
  if (
    unitWeightMicroOz <= 20n * MICRO_OZ_PER_LB &&
    longestMilliIn <= 18_000n &&
    medianMilliIn <= 14_000n &&
    shortestMilliIn <= 8_000n
  ) {
    return 'large_standard';
  }

  // Small Bulky: <= 50 lb, <= 37" x 28" x 20", L + Girth <= 130"
  if (
    unitWeightMicroOz <= 50n * MICRO_OZ_PER_LB &&
    longestMilliIn <= 37_000n &&
    medianMilliIn <= 28_000n &&
    shortestMilliIn <= 20_000n &&
    lengthPlusGirthMilliIn <= 130_000n
  ) {
    return 'small_bulky';
  }

  // Large Bulky: <= 50 lb, <= 59" x 33" x 33", L + Girth <= 130"
  if (
    unitWeightMicroOz <= 50n * MICRO_OZ_PER_LB &&
    longestMilliIn <= 59_000n &&
    medianMilliIn <= 33_000n &&
    shortestMilliIn <= 33_000n &&
    lengthPlusGirthMilliIn <= 130_000n
  ) {
    return 'large_bulky';
  }

  return 'extra_large';
}

function computeFulfillmentFeeCents({ sizeTier, billableWeightMicroOz, isApparel, season }) {
  const isPeak = season === 'peak';

  if (sizeTier === 'small_standard') {
    const billableOzCeil = maxBigInt(1n, divCeilPositive(billableWeightMicroOz, MICRO_OZ_PER_OZ));
    const table = isApparel ? SMALL_STANDARD_APPAREL : SMALL_STANDARD_NON_APPAREL;
    const row = table.find((r) => billableOzCeil <= r.maxOz) ?? table[table.length - 1];
    return {
      feeCents: isPeak ? row.peak : row.offPeak,
      weightBracket: `<= ${row.maxOz} oz (${isApparel ? 'Apparel' : 'Non-Apparel'})`,
    };
  }

  if (sizeTier === 'large_standard') {
    if (billableWeightMicroOz <= 48n * MICRO_OZ_PER_OZ) {
      const billableOzCeil = maxBigInt(1n, divCeilPositive(billableWeightMicroOz, MICRO_OZ_PER_OZ));
      const row =
        LARGE_STANDARD_NON_APPAREL.find((r) => billableOzCeil <= r.maxOz) ??
        LARGE_STANDARD_NON_APPAREL[LARGE_STANDARD_NON_APPAREL.length - 1];
      const base = isPeak ? row.peak : row.offPeak;
      const surcharge = isApparel ? LARGE_STANDARD_APPAREL_SURCHARGE_CENTS : 0n;
      return {
        feeCents: base + surcharge,
        weightBracket: `<= ${row.maxOz} oz (${isApparel ? 'Apparel' : 'Non-Apparel'})`,
      };
    }

    // 3+ lb to 20 lb: base + $0.08 per 4 oz interval above 3 lb
    const extra4OzIntervals = divCeilPositive(
      billableWeightMicroOz - 48n * MICRO_OZ_PER_OZ,
      4n * MICRO_OZ_PER_OZ,
    );
    const base = isPeak ? 746n : 692n;
    const surcharge = isApparel ? LARGE_STANDARD_APPAREL_SURCHARGE_CENTS : 0n;
    return {
      feeCents: base + extra4OzIntervals * 8n + surcharge,
      weightBracket: `3+ lb (+${extra4OzIntervals} x 4 oz intervals)`,
    };
  }

  const billableLbCeil = maxBigInt(1n, divCeilPositive(billableWeightMicroOz, MICRO_OZ_PER_LB));

  if (sizeTier === 'small_bulky') {
    const extraLb = billableLbCeil > 1n ? billableLbCeil - 1n : 0n;
    const base = isPeak ? 755n : 678n;
    return {
      feeCents: base + extraLb * 38n,
      weightBracket: `Small Bulky ${billableLbCeil} lb`,
    };
  }

  if (sizeTier === 'large_bulky') {
    const extraLb = billableLbCeil > 1n ? billableLbCeil - 1n : 0n;
    const base = isPeak ? 1065n : 961n;
    return {
      feeCents: base + extraLb * 38n,
      weightBracket: `Large Bulky ${billableLbCeil} lb`,
    };
  }

  // Extra Large (4 weight sub-tiers)
  if (billableLbCeil <= 50n) {
    const extraLb = billableLbCeil > 1n ? billableLbCeil - 1n : 0n;
    const base = isPeak ? 2929n : 2633n;
    return {
      feeCents: base + extraLb * 38n,
      weightBracket: `Extra-Large 0-50 lb (${billableLbCeil} lb)`,
    };
  }
  if (billableLbCeil <= 70n) {
    const extraLb = billableLbCeil > 51n ? billableLbCeil - 51n : 0n;
    const base = isPeak ? 4376n : 4012n;
    return {
      feeCents: base + extraLb * 75n,
      weightBracket: `Extra-Large 50-70 lb (${billableLbCeil} lb)`,
    };
  }
  if (billableLbCeil <= 150n) {
    const extraLb = billableLbCeil > 71n ? billableLbCeil - 71n : 0n;
    const base = isPeak ? 5973n : 5481n;
    return {
      feeCents: base + extraLb * 75n,
      weightBracket: `Extra-Large 70-150 lb (${billableLbCeil} lb)`,
    };
  }
  const extraLb = billableLbCeil > 151n ? billableLbCeil - 151n : 0n;
  const base = isPeak ? 20346n : 19495n;
  return {
    feeCents: base + extraLb * 19n,
    weightBracket: `Extra-Large 150+ lb (${billableLbCeil} lb)`,
  };
}

function computeCategoryReferralFeeCents(sellingPriceCents, category, customReferralFeePct) {
  let rawFeeCents = 0n;
  let ruleDescription = '';

  if (category === 'custom') {
    if (customReferralFeePct === undefined) {
      throw new DomainError(
        'MISSING_CUSTOM_REFERRAL_PCT',
        'customReferralFeePct is required when category is "custom".',
      );
    }
    const pctScaled = parsePctToScaled(customReferralFeePct, 'customReferralFeePct');
    if (pctScaled < 0n || pctScaled >= 1_000_000n) {
      throw new DomainError('INVALID_PERCENTAGE', 'customReferralFeePct must be between 0% and < 100%.');
    }
    rawFeeCents = applyPctToCents(sellingPriceCents, pctScaled);
    ruleDescription = `Custom ${customReferralFeePct}% (min $0.30)`;
  } else if (category === 'beauty' || category === 'health_personal_care' || category === 'baby') {
    const pct = sellingPriceCents <= 1000n ? 8 : 15;
    rawFeeCents = applyPctToCents(sellingPriceCents, parsePctToScaled(pct));
    ruleDescription = `${pct}% (${category}: 8% <= $10, 15% > $10; min $0.30)`;
  } else if (category === 'grocery_gourmet') {
    const pct = sellingPriceCents <= 1500n ? 8 : 15;
    rawFeeCents = applyPctToCents(sellingPriceCents, parsePctToScaled(pct));
    ruleDescription = `${pct}% (Grocery: 8% <= $15, 15% > $15; min $0.30)`;
  } else if (category === 'apparel') {
    const pct = sellingPriceCents <= 1500n ? 5 : sellingPriceCents <= 2000n ? 10 : 17;
    rawFeeCents = applyPctToCents(sellingPriceCents, parsePctToScaled(pct));
    ruleDescription = `${pct}% (Apparel: 5% <= $15, 10% $15.01-$20, 17% > $20; min $0.30)`;
  } else if (category === 'consumer_electronics' || category === 'computers') {
    rawFeeCents = applyPctToCents(sellingPriceCents, parsePctToScaled(8));
    ruleDescription = '8% flat (min $0.30)';
  } else if (category === 'electronics_accessories') {
    const firstPortion = minBigInt(sellingPriceCents, 10_000n);
    const excessPortion = maxBigInt(0n, sellingPriceCents - 10_000n);
    rawFeeCents =
      applyPctToCents(firstPortion, parsePctToScaled(15)) +
      applyPctToCents(excessPortion, parsePctToScaled(8));
    ruleDescription = '15% up to $100 + 8% above $100 (min $0.30)';
  } else if (category === 'furniture') {
    const firstPortion = minBigInt(sellingPriceCents, 20_000n);
    const excessPortion = maxBigInt(0n, sellingPriceCents - 20_000n);
    rawFeeCents =
      applyPctToCents(firstPortion, parsePctToScaled(15)) +
      applyPctToCents(excessPortion, parsePctToScaled(10));
    ruleDescription = '15% up to $200 + 10% above $200 (min $0.30)';
  } else if (category === 'jewelry') {
    const firstPortion = minBigInt(sellingPriceCents, 25_000n);
    const excessPortion = maxBigInt(0n, sellingPriceCents - 25_000n);
    rawFeeCents =
      applyPctToCents(firstPortion, parsePctToScaled(20)) +
      applyPctToCents(excessPortion, parsePctToScaled(5));
    ruleDescription = '20% up to $250 + 5% above $250 (min $0.30)';
  } else if (category === 'watches') {
    const firstPortion = minBigInt(sellingPriceCents, 150_000n);
    const excessPortion = maxBigInt(0n, sellingPriceCents - 150_000n);
    rawFeeCents =
      applyPctToCents(firstPortion, parsePctToScaled(16)) +
      applyPctToCents(excessPortion, parsePctToScaled(3));
    ruleDescription = '16% up to $1,500 + 3% above $1,500 (min $0.30)';
  } else {
    // Standard 15% categories (general, home_kitchen, toys_games, sports_outdoors, pet_supplies, office_products, automotive, shoes_handbags)
    rawFeeCents = applyPctToCents(sellingPriceCents, parsePctToScaled(15));
    ruleDescription = '15% standard category rate (min $0.30)';
  }

  const minFloorApplied = rawFeeCents < MIN_REFERRAL_FEE_CENTS;
  const referralFeeCents = minFloorApplied ? MIN_REFERRAL_FEE_CENTS : rawFeeCents;
  return { referralFeeCents, minFloorApplied, ruleDescription };
}

export function estimateAmazonFbaFees(input) {
  if (!input || typeof input !== 'object') {
    throw new DomainError('INVALID_INPUT', 'Input object is required.');
  }

  const sellingPriceCents = parseMoneyToCents(input.sellingPriceUsd, 'sellingPriceUsd');
  if (sellingPriceCents <= 0n) {
    throw new DomainError('INVALID_PRICE', 'sellingPriceUsd must be strictly greater than 0.');
  }

  const lengthMilliIn = parseDecimalToScaled(input.lengthIn, 3, 'lengthIn');
  const widthMilliIn = parseDecimalToScaled(input.widthIn, 3, 'widthIn');
  const heightMilliIn = parseDecimalToScaled(input.heightIn, 3, 'heightIn');
  if (lengthMilliIn <= 0n || widthMilliIn <= 0n || heightMilliIn <= 0n) {
    throw new DomainError('INVALID_DIMENSIONS', 'lengthIn, widthIn, and heightIn must all be strictly > 0.');
  }
  const maxDimMilliIn = 500_000n; // 500 inches sanity cap
  if (lengthMilliIn > maxDimMilliIn || widthMilliIn > maxDimMilliIn || heightMilliIn > maxDimMilliIn) {
    throw new DomainError('INVALID_DIMENSIONS', 'Package dimensions exceed 500 inches maximum supported size.');
  }

  let unitWeightMicroOz;
  if (input.unitWeightLb !== undefined && input.unitWeightLb !== null) {
    const lbMicro = parseDecimalToScaled(input.unitWeightLb, 6, 'unitWeightLb');
    if (lbMicro <= 0n) {
      throw new DomainError('INVALID_WEIGHT', 'unitWeightLb must be strictly greater than 0.');
    }
    unitWeightMicroOz = lbMicro * 16n;
  } else if (input.unitWeightOz !== undefined && input.unitWeightOz !== null) {
    unitWeightMicroOz = parseDecimalToScaled(input.unitWeightOz, 6, 'unitWeightOz');
    if (unitWeightMicroOz <= 0n) {
      throw new DomainError('INVALID_WEIGHT', 'unitWeightOz must be strictly greater than 0.');
    }
  } else {
    throw new DomainError('MISSING_WEIGHT', 'Provide either unitWeightLb or unitWeightOz (> 0).');
  }

  const category = String(input.category ?? 'general').trim().toLowerCase();
  if (!AMAZON_FBA_CATEGORIES.includes(category)) {
    throw new DomainError(
      'INVALID_CATEGORY',
      `Unsupported Amazon category "${input.category}". Supported: ${AMAZON_FBA_CATEGORIES.join(', ')}.`,
    );
  }

  const season = String(input.season ?? 'off_peak').trim().toLowerCase();
  if (season !== 'off_peak' && season !== 'peak') {
    throw new DomainError('INVALID_SEASON', 'season must be "off_peak" (Jan-Sep) or "peak" (Oct-Dec).');
  }

  const monthsMilli = parseDecimalToScaled(input.monthsInStorage ?? 1, 3, 'monthsInStorage');
  if (monthsMilli < 0n || monthsMilli > 60_000n) {
    throw new DomainError('INVALID_STORAGE_MONTHS', 'monthsInStorage must be between 0 and 60.');
  }

  const isApparel = input.isApparel ?? category === 'apparel';
  const isDangerousGoods = Boolean(input.isDangerousGoods ?? false);
  const lowPriceFbaEligible = input.lowPriceFbaEligible ?? true;

  const cogsCents = parseMoneyToCents(input.cogsUsd ?? 0, 'cogsUsd');
  const inboundShippingCents = parseMoneyToCents(input.inboundShippingUsd ?? 0, 'inboundShippingUsd');
  const adSpendPerUnitCents = parseMoneyToCents(input.adSpendPerUnitUsd ?? 0, 'adSpendPerUnitUsd');
  if (cogsCents < 0n || inboundShippingCents < 0n || adSpendPerUnitCents < 0n) {
    throw new DomainError('NEGATIVE_AMOUNT', 'cogsUsd, inboundShippingUsd, and adSpendPerUnitUsd cannot be negative.');
  }

  // Sort dimensions descending: longest >= median >= shortest
  const sortedDims = [lengthMilliIn, widthMilliIn, heightMilliIn].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  const [longestMilliIn, medianMilliIn, shortestMilliIn] = sortedDims;
  const girthMilliIn = 2n * (medianMilliIn + shortestMilliIn);
  const lengthPlusGirthMilliIn = longestMilliIn + girthMilliIn;

  // Volume in cubic inches (scaled by 10^9) and exact dimensional weight (L * W * H / 139 lb)
  const cubicInchesScaled9 = longestMilliIn * medianMilliIn * shortestMilliIn;
  const dimWeightMicroOz = divRoundHalfUp(
    cubicInchesScaled9 * MICRO_OZ_PER_LB,
    DIM_WEIGHT_DIVISOR * 1_000_000_000n,
  );

  // Classify 2026 US FBA size tier
  const sizeTier = classifySizeTier({
    longestMilliIn,
    medianMilliIn,
    shortestMilliIn,
    lengthPlusGirthMilliIn,
    unitWeightMicroOz,
  });
  const isStandardSize = sizeTier === 'small_standard' || sizeTier === 'large_standard';

  // Determine billable shipping weight
  const usesUnitWeightOnly =
    sizeTier === 'small_standard' || (sizeTier === 'extra_large' && unitWeightMicroOz > 150n * MICRO_OZ_PER_LB);
  const billableWeightMicroOz = usesUnitWeightOnly
    ? unitWeightMicroOz
    : maxBigInt(unitWeightMicroOz, dimWeightMicroOz);
  const billableWeightSource =
    !usesUnitWeightOnly && dimWeightMicroOz > unitWeightMicroOz ? 'dimensional_weight' : 'unit_weight';

  // 1. FBA Fulfillment Fee + optional Low-Price FBA discount (< $10 standard items)
  const { feeCents: rawFulfillmentFeeCents, weightBracket } = computeFulfillmentFeeCents({
    sizeTier,
    billableWeightMicroOz,
    isApparel,
    season,
  });
  const lowPriceDiscountApplied =
    lowPriceFbaEligible && isStandardSize && sellingPriceCents < LOW_PRICE_FBA_THRESHOLD_CENTS;
  const lowPriceFbaDiscountCents = lowPriceDiscountApplied
    ? minBigInt(rawFulfillmentFeeCents, LOW_PRICE_FBA_DISCOUNT_CENTS)
    : 0n;
  const fulfillmentFeeCents = rawFulfillmentFeeCents - lowPriceFbaDiscountCents;

  // 2. Category Referral Fee (with $0.30 minimum floor)
  const {
    referralFeeCents,
    minFloorApplied: referralMinFloorApplied,
    ruleDescription: referralFeeRule,
  } = computeCategoryReferralFeeCents(sellingPriceCents, category, input.customReferralFeePct);

  // 3. Monthly Inventory Storage Fee (Jan-Sep off-peak vs Oct-Dec peak)
  const storageTierGroup = isStandardSize ? 'standard' : 'bulky_or_xl';
  const storageHazmatKey = isDangerousGoods ? 'dangerous' : 'regular';
  const storageRatePerCuFtCents = STORAGE_RATE_CENTS_PER_CUFT[storageTierGroup][storageHazmatKey][season];
  // cubicFeet = cubicInchesScaled9 / (1728 * 10^9)
  // feeCents = cubicFeet * storageRatePerCuFtCents * (monthsMilli / 1000)
  const monthlyStorageFeeCents = divRoundHalfUp(
    cubicInchesScaled9 * storageRatePerCuFtCents * monthsMilli,
    CUBIC_INCHES_PER_CUBIC_FOOT * 1_000_000_000n * MILLI,
  );

  // 4. Totals, Seller Payout & Net Margin
  const totalAmazonFeesCents = fulfillmentFeeCents + referralFeeCents + monthlyStorageFeeCents;
  const netSellerPayoutCents = sellingPriceCents - totalAmazonFeesCents;
  const totalSellerCostsCents = cogsCents + inboundShippingCents + adSpendPerUnitCents;
  const netProfitCents = netSellerPayoutCents - totalSellerCostsCents;

  const amazonFeeSharePct = pctNumber(totalAmazonFeesCents, sellingPriceCents, 2);
  const referralFeeEffectivePct = pctNumber(referralFeeCents, sellingPriceCents, 2);
  const netPayoutMarginPct = pctNumber(netSellerPayoutCents, sellingPriceCents, 2);
  const netProfitMarginPct = pctNumber(netProfitCents, sellingPriceCents, 2);
  const roiPct = totalSellerCostsCents > 0n ? pctNumber(netProfitCents, totalSellerCostsCents, 2) : null;

  const structured = {
    feeScheduleYear: 2026,
    marketplace: 'US',
    season,
    seasonWindow: season === 'peak' ? 'Oct-Dec (Peak)' : 'Jan-Sep (Off-Peak)',
    category,
    isApparel,
    isDangerousGoods,
    classification: {
      sizeTier,
      isStandardSize,
      sortedDimensionsIn: {
        longest: ratioNumber(longestMilliIn, MILLI, 3),
        median: ratioNumber(medianMilliIn, MILLI, 3),
        shortest: ratioNumber(shortestMilliIn, MILLI, 3),
        lengthPlusGirth: ratioNumber(lengthPlusGirthMilliIn, MILLI, 3),
      },
      cubicInches: ratioNumber(cubicInchesScaled9, 1_000_000_000n, 3),
      cubicFeet: ratioNumber(cubicInchesScaled9, CUBIC_INCHES_PER_CUBIC_FOOT * 1_000_000_000n, 4),
      unitWeightLb: ratioNumber(unitWeightMicroOz, MICRO_OZ_PER_LB, 4),
      unitWeightOz: ratioNumber(unitWeightMicroOz, MICRO_OZ_PER_OZ, 2),
      dimensionalWeightLb: ratioNumber(dimWeightMicroOz, MICRO_OZ_PER_LB, 4),
      billableWeightLb: ratioNumber(billableWeightMicroOz, MICRO_OZ_PER_LB, 4),
      billableWeightSource,
      weightBracket,
    },
    fees: {
      sellingPriceCents: bigIntToSafeNumber(sellingPriceCents),
      sellingPriceUsd: centsToUsd(sellingPriceCents),
      rawFulfillmentFeeCents: bigIntToSafeNumber(rawFulfillmentFeeCents),
      lowPriceFbaDiscountCents: bigIntToSafeNumber(lowPriceFbaDiscountCents),
      lowPriceDiscountApplied,
      fulfillmentFeeCents: bigIntToSafeNumber(fulfillmentFeeCents),
      fulfillmentFeeUsd: centsToUsd(fulfillmentFeeCents),
      referralFeeCents: bigIntToSafeNumber(referralFeeCents),
      referralFeeUsd: centsToUsd(referralFeeCents),
      referralFeeEffectivePct,
      referralMinFloorApplied,
      referralFeeRule,
      storageRatePerCuFtCents: bigIntToSafeNumber(storageRatePerCuFtCents),
      storageRatePerCuFtUsd: centsToUsd(storageRatePerCuFtCents),
      monthsInStorage: ratioNumber(monthsMilli, MILLI, 2),
      monthlyStorageFeeCents: bigIntToSafeNumber(monthlyStorageFeeCents),
      monthlyStorageFeeUsd: centsToUsd(monthlyStorageFeeCents),
      totalAmazonFeesCents: bigIntToSafeNumber(totalAmazonFeesCents),
      totalAmazonFeesUsd: centsToUsd(totalAmazonFeesCents),
      amazonFeeSharePct,
    },
    payoutAndMargin: {
      netSellerPayoutCents: bigIntToSafeNumber(netSellerPayoutCents),
      netSellerPayoutUsd: centsToUsd(netSellerPayoutCents),
      netPayoutMarginPct,
      cogsCents: bigIntToSafeNumber(cogsCents),
      inboundShippingCents: bigIntToSafeNumber(inboundShippingCents),
      adSpendPerUnitCents: bigIntToSafeNumber(adSpendPerUnitCents),
      netProfitCents: bigIntToSafeNumber(netProfitCents),
      netProfitUsd: centsToUsd(netProfitCents),
      netProfitMarginPct,
      roiPct,
    },
  };

  const summaryText = [
    `Amazon US FBA Estimate (2026 · ${structured.seasonWindow} · ${sizeTier}):`,
    `- Billable Weight: ${structured.classification.billableWeightLb} lb (${billableWeightSource}, dim ${structured.classification.dimensionalWeightLb} lb vs unit ${structured.classification.unitWeightLb} lb)`,
    `- Fulfillment Fee: ${formatUsd(fulfillmentFeeCents)}${lowPriceDiscountApplied ? ' (includes -$0.77 Low-Price FBA discount)' : ''}`,
    `- Referral Fee: ${formatUsd(referralFeeCents)} (${referralFeeEffectivePct}%${referralMinFloorApplied ? ', $0.30 min floor applied' : ''})`,
    `- Storage Fee (${structured.fees.monthsInStorage} mo @ ${formatUsd(storageRatePerCuFtCents)}/cu ft): ${formatUsd(monthlyStorageFeeCents)}`,
    `- Total Amazon Fees: ${formatUsd(totalAmazonFeesCents)} (${amazonFeeSharePct}% of price)`,
    `- Net Seller Payout: ${formatUsd(netSellerPayoutCents)} (${netPayoutMarginPct}% payout margin) | Net Profit: ${formatUsd(netProfitCents)} (${netProfitMarginPct}%)`,
  ].join('\n');

  return { structured, summaryText };
}
