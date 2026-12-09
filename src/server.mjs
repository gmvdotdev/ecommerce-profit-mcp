import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { DomainError } from './lib/money.mjs';
import { calculateUnitEconomics, SUPPORTED_PLATFORMS } from './tools/unit-economics.mjs';
import { estimateAmazonFbaFees, AMAZON_FBA_CATEGORIES } from './tools/amazon-fba-fees.mjs';
import { computeBreakevenRoasCpa } from './tools/breakeven-roas-cpa.mjs';
import { auditAdCampaignCsv } from './tools/ad-campaign-csv.mjs';
import {
  simulateBundleDiscountMargin,
  SUPPORTED_OFFER_TYPES,
} from './tools/bundle-discount-margin.mjs';
import { analyzeCohortRfmCsv } from './tools/cohort-rfm-csv.mjs';

export function readPackageVersion() {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed.version === 'string' ? parsed.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export const SERVER_NAME = 'gmv-ecommerce-profit-mcp';
export const SERVER_VERSION = readPackageVersion();

function okToolResult({ summaryText, structured }) {
  return {
    content: [
      {
        type: 'text',
        text: summaryText,
      },
    ],
    structuredContent: structured,
  };
}

function errorToolResult(err) {
  const code = err instanceof DomainError ? err.code : 'INVALID_INPUT';
  const message = err instanceof Error ? err.message : String(err);
  const details = err instanceof DomainError && err.details ? err.details : undefined;
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: `Error [${code}]: ${message}`,
      },
    ],
    structuredContent: {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
  };
}

function readOnlyAnnotations(title) {
  return {
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
}

function runTool(fn, args) {
  try {
    return okToolResult(fn(args));
  } catch (err) {
    return errorToolResult(err);
  }
}

/**
 * Create and configure the 100% offline GMV E-Commerce Profit MCP server.
 * All 6 tools execute deterministically in local memory using exact BigInt integer cents.
 */
export function createEcommerceProfitServer() {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  // 1. calculate_unit_economics
  server.registerTool(
    'calculate_unit_economics',
    {
      title: 'Calculate 5-Platform Unit Economics P&L',
      description:
        'Compute exact BigInt integer-cent per-unit and per-order P&L across Shopify, Amazon, TikTok Shop, WooCommerce, and Etsy (2026 platform fee presets, overridable): retail price, discounts, COGS, shipping/fulfillment, packaging, referral & payment fees, returns/refunds allowance, gross profit, contribution margin (CM2 & CM3), and monthly fixed-cost break-even units.',
      inputSchema: {
        platform: z
          .enum(SUPPORTED_PLATFORMS)
          .describe('Sales channel fee preset: "shopify", "amazon", "tiktok-shop", "woocommerce", or "etsy".'),
        retailPriceUsd: z
          .number()
          .describe('List retail selling price per unit in USD (must be > 0).'),
        unitsPerOrder: z
          .number()
          .int()
          .default(1)
          .describe('Number of units per order (integer >= 1, default 1).'),
        discountPct: z
          .number()
          .default(0)
          .describe('Percentage discount off gross retail price (0 to < 100, default 0).'),
        discountFixedUsd: z
          .number()
          .default(0)
          .describe('Fixed order-level discount amount in USD (>= 0, default 0).'),
        customerShippingPaidUsd: z
          .number()
          .default(0)
          .describe('Shipping fee paid by the customer per order in USD (>= 0, default 0).'),
        cogsPerUnitUsd: z
          .number()
          .default(0)
          .describe('Landed product COGS per unit in USD (>= 0, default 0).'),
        shippingFulfillmentPerOrderUsd: z
          .number()
          .default(0)
          .describe('Merchant outbound shipping and pick/pack fulfillment cost per order in USD (>= 0, default 0).'),
        packagingPerOrderUsd: z
          .number()
          .default(0)
          .describe('Mailer, box, and insert packaging cost per order in USD (>= 0, default 0).'),
        adSpendPerOrderUsd: z
          .number()
          .default(0)
          .describe('Optional paid acquisition cost (CAC / ad spend) per order in USD (>= 0, default 0).'),
        returnRatePct: z
          .number()
          .default(0)
          .describe('Expected return/refund rate percentage of order revenue (0 to < 100, default 0).'),
        returnProcessingCostPerReturnUsd: z
          .number()
          .default(0)
          .describe('Reverse logistics and restocking cost incurred per returned order in USD (>= 0, default 0).'),
        returnSalvageRatePct: z
          .number()
          .default(100)
          .describe('Percentage of returned COGS recovered as resalable stock (0 to 100, default 100).'),
        platformReferralFeePct: z
          .number()
          .optional()
          .describe('Optional override for platform referral/transaction fee percentage (defaults to 2026 platform preset).'),
        paymentProcessingPct: z
          .number()
          .optional()
          .describe('Optional override for payment processing percentage (defaults to 2026 platform preset).'),
        paymentFixedFeeUsd: z
          .number()
          .optional()
          .describe('Optional override for fixed per-order payment fee in USD (defaults to 2026 platform preset).'),
        listingFeePerUnitUsd: z
          .number()
          .optional()
          .describe('Optional override for per-unit listing fee in USD (defaults to $0.20 on Etsy, $0.00 elsewhere).'),
        monthlyFixedCostsUsd: z
          .number()
          .default(0)
          .describe('Optional monthly fixed overhead (rent, payroll, software) in USD to compute break-even monthly orders & units.'),
        currency: z
          .string()
          .default('USD')
          .describe('3-letter ISO-4217 display currency code (default "USD").'),
      },
      annotations: readOnlyAnnotations('Calculate 5-Platform Unit Economics P&L'),
    },
    (args) => runTool(calculateUnitEconomics, args),
  );

  // 2. estimate_amazon_fba_fees
  server.registerTool(
    'estimate_amazon_fba_fees',
    {
      title: 'Estimate 2026 US Amazon FBA Fees',
      description:
        'Classify 2026 US Amazon FBA size tier (small_standard, large_standard, small_bulky, large_bulky, extra_large), compute exact BigInt dimensional weight (L*W*H/139), billable shipping weight, FBA fulfillment fee (including Low-Price FBA <$10 discount), category referral fee ($0.30 minimum floor), Jan-Sep off-peak vs Oct-Dec peak monthly storage fee, and net seller payout & profit margin in integer cents.',
      inputSchema: {
        sellingPriceUsd: z
          .number()
          .describe('Amazon listing selling price in USD (must be > 0).'),
        lengthIn: z
          .number()
          .describe('Packaged unit length in inches (> 0; dimensions are auto-sorted longest/median/shortest).'),
        widthIn: z
          .number()
          .describe('Packaged unit width in inches (> 0).'),
        heightIn: z
          .number()
          .describe('Packaged unit height in inches (> 0).'),
        unitWeightLb: z
          .number()
          .optional()
          .describe('Packaged unit weight in pounds (> 0). Provide either unitWeightLb or unitWeightOz.'),
        unitWeightOz: z
          .number()
          .optional()
          .describe('Packaged unit weight in ounces (> 0). Used if unitWeightLb is omitted.'),
        category: z
          .enum(AMAZON_FBA_CATEGORIES)
          .default('general')
          .describe('Amazon US referral fee category (default "general" at 15%; supports tiered apparel, beauty, grocery, electronics_accessories, furniture, jewelry, watches, or "custom").'),
        customReferralFeePct: z
          .number()
          .optional()
          .describe('Referral fee percentage used when category is "custom" (0 to < 100).'),
        isApparel: z
          .boolean()
          .optional()
          .describe('Apply FBA apparel fulfillment fee schedule (auto-true when category="apparel").'),
        isDangerousGoods: z
          .boolean()
          .default(false)
          .describe('Apply FBA dangerous-goods monthly storage rates (default false).'),
        season: z
          .enum(['off_peak', 'peak'])
          .default('off_peak')
          .describe('FBA fee season: "off_peak" (Jan-Sep) or "peak" (Oct-Dec Q4 fulfillment & storage rates).'),
        monthsInStorage: z
          .number()
          .default(1)
          .describe('Average months a unit stays in FBA storage before sale (0 to 60, default 1).'),
        lowPriceFbaEligible: z
          .boolean()
          .default(true)
          .describe('Automatically apply the -$0.77 Low-Price FBA fulfillment discount on standard-size items priced under $10.00 (default true).'),
        cogsUsd: z
          .number()
          .default(0)
          .describe('Optional landed unit COGS in USD for net profit and ROI calculation (default 0).'),
        inboundShippingUsd: z
          .number()
          .default(0)
          .describe('Optional FBA inbound placement & freight cost per unit in USD (default 0).'),
        adSpendPerUnitUsd: z
          .number()
          .default(0)
          .describe('Optional Amazon PPC ad spend per unit sold in USD (default 0).'),
      },
      annotations: readOnlyAnnotations('Estimate 2026 US Amazon FBA Fees'),
    },
    (args) => runTool(estimateAmazonFbaFees, args),
  );

  // 3. compute_breakeven_roas_cpa
  server.registerTool(
    'compute_breakeven_roas_cpa',
    {
      title: 'Compute Break-Even ROAS, CPA, MER & LTV:CAC',
      description:
        'Compute exact BigInt integer-cent break-even ROAS (net & gross AOV), target-profit ROAS, max allowable CPA, contribution-margin-adjusted MER (aMER), and LTV:CAC ratio with payback orders, days, and months.',
      inputSchema: {
        aovUsd: z
          .number()
          .describe('Average Order Value (gross order price before returns) in USD (must be > 0).'),
        cogsPerOrderUsd: z
          .number()
          .default(0)
          .describe('Landed COGS per order in USD (>= 0, default 0).'),
        shippingFulfillmentUsd: z
          .number()
          .default(0)
          .describe('Outbound shipping and pick/pack fulfillment cost per order in USD (>= 0, default 0).'),
        packagingUsd: z
          .number()
          .default(0)
          .describe('Packaging cost per order in USD (>= 0, default 0).'),
        platformFeePct: z
          .number()
          .default(0)
          .describe('Combined platform & payment processing fee percentage of AOV (0 to < 100, default 0).'),
        paymentFixedFeeUsd: z
          .number()
          .default(0)
          .describe('Fixed payment transaction fee per order in USD (e.g. 0.30, default 0).'),
        returnRatePct: z
          .number()
          .default(0)
          .describe('Expected return/refund rate percentage (0 to < 100, default 0).'),
        otherVariableCostUsd: z
          .number()
          .default(0)
          .describe('Other variable per-order cost in USD (e.g. duties or insert fees, default 0).'),
        targetNetMarginPct: z
          .number()
          .default(0)
          .describe('Target net profit margin % after ad spend to compute target-profit ROAS and target CPA (0 to < 100, default 0).'),
        organicRevenueSharePct: z
          .number()
          .default(0)
          .describe('Estimated organic/retention revenue share % for blended break-even MER modeling (0 to < 100, default 0).'),
        currentAdSpendUsd: z
          .number()
          .optional()
          .describe('Optional current period total ad spend in USD for actual MER & contribution-adjusted MER (aMER).'),
        currentTotalStoreRevenueUsd: z
          .number()
          .optional()
          .describe('Optional current period total store net revenue in USD for actual MER & aMER.'),
        ltvOrders: z
          .number()
          .default(1)
          .describe('Expected lifetime orders per acquired customer (1 to 1,000, default 1).'),
        repeatOrderIntervalDays: z
          .number()
          .default(45)
          .describe('Average days between repeat orders used for LTV payback months (1 to 3,650, default 45).'),
        cacUsd: z
          .number()
          .optional()
          .describe('Optional actual or planned Customer Acquisition Cost in USD (> 0) for LTV:CAC and payback timing; defaults to first-order max allowable CPA.'),
      },
      annotations: readOnlyAnnotations('Compute Break-Even ROAS, CPA, MER & LTV:CAC'),
    },
    (args) => runTool(computeBreakevenRoasCpa, args),
  );

  // 4. audit_ad_campaign_csv
  server.registerTool(
    'audit_ad_campaign_csv',
    {
      title: 'Audit Meta, Google & TikTok Ad Campaign CSV',
      description:
        'Parse Meta Ads, Google Ads, or TikTok Ads CSV/TSV/semicolon exports offline (prototype-safe Object.create(null), <= 5 MB, <= 10,000 rows), auto-normalize common columns, compute exact BigInt integer-cent blended ROAS/CPA/CTR/CPC/CPM, flag wasted spend (0 conversions), creative fatigue (high frequency + low CTR), and unprofitable ROAS vs break-even, and output prioritized kill/fix/scale budget reallocation actions.',
      inputSchema: {
        csvText: z
          .string()
          .describe('Raw UTF-8 CSV, TSV, or semicolon-delimited ad campaign export including headers (max 5 MB, max 10,000 data rows).'),
        delimiter: z
          .enum(['auto', ',', '\t', ';'])
          .default('auto')
          .describe('Field delimiter override, or "auto" to detect comma, tab, or semicolon.'),
        breakEvenRoas: z
          .number()
          .default(2.0)
          .describe('Merchant break-even ROAS threshold (> 0, default 2.0). Entities below this are flagged unprofitable.'),
        targetRoas: z
          .number()
          .optional()
          .describe('Target ROAS threshold to qualify for "scale" recommendations (defaults to 1.25x breakEvenRoas).'),
        fatigueFrequencyThreshold: z
          .number()
          .default(3.5)
          .describe('Frequency threshold at or above which low-CTR ads are flagged for creative fatigue (default 3.5).'),
        fatigueCtrPctThreshold: z
          .number()
          .default(1.0)
          .describe('CTR percentage below which high-frequency ads are flagged for creative fatigue (default 1.0%).'),
        minSpendForActionUsd: z
          .number()
          .default(25)
          .describe('Minimum entity spend in USD before recommending immediate "kill" or "scale" (default 25).'),
        groupBy: z
          .enum(['entity', 'campaign', 'platform'])
          .default('entity')
          .describe('Aggregation grain: "entity" (platform+campaign+ad_set+ad_name), "campaign", or "platform".'),
        maxActions: z
          .number()
          .int()
          .default(50)
          .describe('Maximum prioritized kill/fix/scale actions returned (1 to 500, default 50).'),
      },
      annotations: readOnlyAnnotations('Audit Meta, Google & TikTok Ad Campaign CSV'),
    },
    (args) => runTool(auditAdCampaignCsv, args),
  );

  // 5. simulate_bundle_discount_margin
  server.registerTool(
    'simulate_bundle_discount_margin',
    {
      title: 'Simulate Bundle, BOGO & Volume Discount Margin',
      description:
        'Compare a baseline single-unit order against tiered volume discounts, bundles, BOGO offers, and free-shipping thresholds using exact BigInt integer cents — computing incremental contribution profit per order, exact margin delta (percentage points), and required conversion-rate lift to break even.',
      inputSchema: {
        unitPriceUsd: z
          .number()
          .describe('Baseline single-unit selling price in USD (must be > 0).'),
        unitCogsUsd: z
          .number()
          .default(0)
          .describe('Landed COGS per unit in USD (>= 0, default 0).'),
        baseShippingCostUsd: z
          .number()
          .default(0)
          .describe('Merchant outbound shipping & fulfillment cost for a 1-unit order in USD (>= 0, default 0).'),
        incrementalShippingPerExtraUnitUsd: z
          .number()
          .default(0)
          .describe('Additional merchant shipping/weight cost for each extra unit in the same parcel in USD (>= 0, default 0).'),
        packagingCostUsd: z
          .number()
          .default(0)
          .describe('Base per-order box/mailer packaging cost in USD (>= 0, default 0).'),
        customerShippingPaidUsd: z
          .number()
          .default(0)
          .describe('Shipping fee paid by customer on baseline orders (waived when offer grants free shipping; default 0).'),
        platformFeePct: z
          .number()
          .default(2.9)
          .describe('Platform + payment processing fee percentage of order revenue (default 2.9%).'),
        paymentFixedFeeUsd: z
          .number()
          .default(0.3)
          .describe('Fixed per-order payment fee in USD (default 0.30).'),
        adSpendPerOrderUsd: z
          .number()
          .default(0)
          .describe('Optional fixed ad spend / CAC per order in USD (default 0).'),
        baselineConversionRatePct: z
          .number()
          .optional()
          .describe('Optional store baseline conversion rate % (e.g. 2.5) to compute absolute required break-even conversion rate %.'),
        offers: z
          .array(
            z.object({
              name: z.string().describe('Human-readable offer label, e.g. "Buy 2 Save 15%".'),
              type: z
                .enum(SUPPORTED_OFFER_TYPES)
                .describe('Offer mechanic: "tiered_volume", "bundle", "bogo", or "free_shipping_threshold".'),
              quantity: z
                .number()
                .int()
                .optional()
                .describe('Total units in the offer (used by tiered_volume, bundle, and optional override for free_shipping_threshold).'),
              buyQuantity: z
                .number()
                .int()
                .optional()
                .describe('Paid units in a BOGO offer (default 1).'),
              getQuantity: z
                .number()
                .int()
                .optional()
                .describe('Discounted/free bonus units in a BOGO offer (default 1).'),
              getDiscountPct: z
                .number()
                .optional()
                .describe('Discount % applied to bonus units in a BOGO offer (1-100, default 100 for free).'),
              discountPct: z
                .number()
                .optional()
                .describe('Percentage discount applied to gross merchandise value (0 to < 100).'),
              discountFixedUsd: z
                .number()
                .optional()
                .describe('Fixed dollar discount applied to the order in USD (>= 0).'),
              bundlePriceUsd: z
                .number()
                .optional()
                .describe('Fixed selling price for a "bundle" offer in USD (> 0).'),
              bundleItems: z
                .array(
                  z.object({
                    quantity: z.number().int().default(1),
                    unitPriceUsd: z.number(),
                    unitCogsUsd: z.number().default(0),
                  }),
                )
                .optional()
                .describe('Optional multi-SKU item list for custom bundles with distinct unit prices and COGS.'),
              freeShippingThresholdUsd: z
                .number()
                .optional()
                .describe('Order subtotal threshold in USD that unlocks free shipping (for type="free_shipping_threshold").'),
              freeShipping: z
                .boolean()
                .optional()
                .describe('When true, waives customerShippingPaidUsd on this offer.'),
              extraPackagingUsd: z
                .number()
                .optional()
                .describe('Optional incremental gift-box/bundle packaging cost in USD (>= 0).'),
              extraCogsUsd: z
                .number()
                .optional()
                .describe('Optional free-gift or extra item COGS included in the offer in USD (>= 0).'),
            }),
          )
          .describe('Array of 1 to 25 promotional offer scenarios to compare against the baseline 1-unit order.'),
      },
      annotations: readOnlyAnnotations('Simulate Bundle, BOGO & Volume Discount Margin'),
    },
    (args) => runTool(simulateBundleDiscountMargin, args),
  );

  // 6. analyze_cohort_rfm_csv
  server.registerTool(
    'analyze_cohort_rfm_csv',
    {
      title: 'Analyze Customer Cohort RFM from Order CSV',
      description:
        'Parse an RFC-4180 order-log CSV/TSV/semicolon export offline (prototype-safe Object.create(null), <= 5 MB, <= 10,000 rows), aggregate exact BigInt integer-cent customer spend, compute deterministic Hazen quintile scores (1-5), classify customers into 11 canonical DTC segments (Champions, Loyal, Potential Loyalist, Recent Customers, Promising, Need Attention, About to Sleep, At Risk, Cannot Lose Them, Hibernating, Lost), and rank priority win-back customers.',
      inputSchema: {
        csvText: z
          .string()
          .describe('Raw UTF-8 CSV, TSV, or semicolon-delimited order log with customer_id/email, order_date, and order_amount/total columns (max 5 MB, max 10,000 rows).'),
        delimiter: z
          .enum(['auto', ',', '\t', ';'])
          .default('auto')
          .describe('Field delimiter override, or "auto" to detect comma, tab, or semicolon.'),
        asOfDate: z
          .string()
          .optional()
          .describe('Optional ISO reference date (YYYY-MM-DD) for recency calculation. Defaults deterministically to 1 day after the latest order date in the CSV.'),
        maxWinBackCustomers: z
          .number()
          .int()
          .default(20)
          .describe('Maximum number of priority win-back customers to return (1 to 100, default 20).'),
      },
      annotations: readOnlyAnnotations('Analyze Customer Cohort RFM from Order CSV'),
    },
    (args) => runTool(analyzeCohortRfmCsv, args),
  );

  return server;
}
