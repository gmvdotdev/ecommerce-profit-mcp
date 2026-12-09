#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createEcommerceProfitServer, SERVER_NAME, SERVER_VERSION } from '../src/server.mjs';

function printHelp() {
  process.stdout.write(`${SERVER_NAME} v${SERVER_VERSION} — Offline, zero-network e-commerce profit & growth MCP server (stdio)

Usage:
  gmv-ecommerce-profit-mcp            Start MCP server over stdio (reads stdin, writes stdout)
  gmv-ecommerce-profit-mcp --version  Print version and exit
  gmv-ecommerce-profit-mcp --help     Show this help message and exit

Tools (6 local, read-only, deterministic, exact BigInt integer cents, zero network calls):
  - calculate_unit_economics         5-platform (Shopify/Amazon/TikTok Shop/WooCommerce/Etsy) P&L & break-even
  - estimate_amazon_fba_fees         2026 US FBA size tiers, dim weight, fulfillment, referral & storage fees
  - compute_breakeven_roas_cpa       Break-even & target ROAS, max CPA, contribution-adjusted MER & LTV:CAC payback
  - audit_ad_campaign_csv            Meta/Google/TikTok CSV audit: wasted spend, creative fatigue & kill/fix/scale actions
  - simulate_bundle_discount_margin  Baseline vs tiered discounts, bundles, BOGO & free-shipping CVR lift modeling
  - analyze_cohort_rfm_csv           Deterministic Hazen quintile RFM engine across 11 DTC segments + win-back queue

Documentation & verified traces: https://gmv.dev/tools/gmv-ecommerce-profit-mcp
Repository:                      https://github.com/gmvdotdev/ecommerce-profit-mcp
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '-h' || args[0] === '--help')) {
    printHelp();
    return;
  }
  if (args.length === 1 && (args[0] === '-v' || args[0] === '--version')) {
    process.stdout.write(`${SERVER_NAME} v${SERVER_VERSION}\n`);
    return;
  }
  if (args.length > 0) {
    process.stderr.write(`Unknown argument(s): ${args.join(' ')}\nRun "${SERVER_NAME} --help" for usage.\n`);
    process.exit(2);
  }

  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') {
      process.exit(0);
    }
  });

  const server = createEcommerceProfitServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write(`[${SERVER_NAME}] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
