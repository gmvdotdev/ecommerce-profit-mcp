# GMV E-Commerce Profit & Growth MCP Server (Offline)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-gmvdotdev-ecommerce-profit-mcp-5d58879b/badge.svg)](https://www.tensorblock.co/mcp/servers/github-gmvdotdev-ecommerce-profit-mcp-5d58879b)


[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/gmvdotdev/ecommerce-profit-mcp/blob/main/LICENSE)
[![Network: Zero / Offline](https://img.shields.io/badge/Network-100%25_Offline-10B981.svg)](#offline--security-guarantees)
[![Math: Exact BigInt Cents](https://img.shields.io/badge/Math-Exact_BigInt_Cents-0F172A.svg)](#exact-integer-cent-precision)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![MCP: stdio](https://img.shields.io/badge/MCP-Stdio_Local_Server-111827.svg)](#quick-start)

A **100% local, offline, zero-network** MIT-licensed [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server implementing **6 deterministic e-commerce profit, fee, ad-audit, promo-margin, and cohort RFM tools** in exact **`BigInt` integer cents** — built with the official `@modelcontextprotocol/sdk` and `zod` over `StdioServerTransport`.

- **Zero floating-point drift:** Every monetary, fee, margin, ROAS, CPA, MER, bundle delta, and RFM spend calculation executes in exact `BigInt` integer cents and scaled fixed-point rationals.
- **100% offline & zero API keys:** Zero `fetch()`, zero `http`/`https`/`net`/`tls`/`dgram`/`child_process` imports anywhere in `src/` or `bin/` — verified with `docker run --rm -i --network=none`.
- **Dual output contract:** Every tool declares complete MCP annotations (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`) and returns both concise human-readable `content` text and machine-readable `structuredContent` JSON (plus structured `{ isError: true }` on domain errors).

[Verified Listing & Tool Traces (`gmv.dev/tools/gmv-ecommerce-profit-mcp`)](https://gmv.dev/tools/gmv-ecommerce-profit-mcp) · [All GMV MCPs (`gmv.dev/mcps`)](https://gmv.dev/mcps) · [Hosted Catalog MCP (`gmv.dev/mcp`)](https://gmv.dev/mcp) · [Open Agent Skills (`gmvdotdev/skills`)](https://github.com/gmvdotdev/skills)

---

## Tools (6 Local, Offline, Read-Only)

| Tool | Purpose | Key Inputs | Key Outputs |
| --- | --- | --- | --- |
| **`calculate_unit_economics`** | Exact 5-platform (`shopify`, `amazon`, `tiktok-shop`, `woocommerce`, `etsy`) per-unit & per-order P&L in integer cents with 2026 platform fee presets (fully overridable), returns/refunds allowance with salvage recovery, CM2/CM3 margins, and monthly fixed-cost break-even orders & units. | `platform`, `retailPriceUsd`, `unitsPerOrder`, `discountPct`, `cogsPerUnitUsd`, `shippingFulfillmentPerOrderUsd`, `packagingPerOrderUsd`, `returnRatePct`, `adSpendPerOrderUsd`, `monthlyFixedCostsUsd` | `orderPnl` (`*Cents` & `*Usd`), `perUnit`, `margins` (`grossMarginPct`, `contributionMarginBeforeAdsPct`, `netContributionMarginPct`, `maxAllowableCpaCents`), `breakEvenMonthly` |
| **`estimate_amazon_fba_fees`** | 2026 US Amazon FBA size-tier classifier (`small_standard`, `large_standard`, `small_bulky`, `large_bulky`, `extra_large`), exact dimensional weight (`L×W×H / 139`), billable shipping weight, FBA fulfillment fee (including Low-Price FBA `<$10` discount), category referral fee (`$0.30` minimum floor + tiered apparel/beauty/grocery/jewelry rules), Jan–Sep off-peak vs Oct–Dec peak monthly storage fee, and net seller payout & profit margin. | `sellingPriceUsd`, `lengthIn`, `widthIn`, `heightIn`, `unitWeightLb` or `unitWeightOz`, `category`, `season` (`"off_peak"` \| `"peak"`), `monthsInStorage`, `cogsUsd` | `classification` (`sizeTier`, `dimensionalWeightLb`, `billableWeightLb`, `billableWeightSource`), `fees`, `payoutAndMargin` (`netSellerPayoutCents`, `netProfitCents`, `roiPct`) |
| **`compute_breakeven_roas_cpa`** | Exact integer-cent break-even ROAS (net & gross AOV), target-profit ROAS & target CPA, max allowable first-order CPA, contribution-margin-adjusted MER (`aMER`), and LTV:CAC ratio with payback orders, days, and months. | `aovUsd`, `cogsPerOrderUsd`, `shippingFulfillmentUsd`, `platformFeePct`, `paymentFixedFeeUsd`, `returnRatePct`, `targetNetMarginPct`, `ltvOrders`, `repeatOrderIntervalDays`, `cacUsd`, `currentAdSpendUsd`, `currentTotalStoreRevenueUsd` | `unitEconomics`, `breakeven` (`breakEvenRoas`, `maxAllowableCpaCents`), `targetProfit`, `mer`, `ltvCacPayback` (`ltvContributionToCacRatio`, `paybackOrdersWhole`, `paybackMonths`) |
| **`audit_ad_campaign_csv`** | Prototype-safe (`Object.create(null)`, `≤ 5 MB` / `≤ 10,000` rows) RFC-4180 CSV/TSV/semicolon auditor for Meta Ads, Google Ads, and TikTok Ads exports. Auto-normalizes common columns, computes exact blended ROAS/CPA/CTR/CPC/CPM, flags `WASTED_SPEND` (`0` conversions), `CREATIVE_FATIGUE` (high frequency + low CTR), and `UNPROFITABLE_ROAS`, and emits prioritized `kill` / `fix` / `scale` budget reallocation actions. | `csvText`, `delimiter`, `breakEvenRoas`, `targetRoas`, `fatigueFrequencyThreshold`, `fatigueCtrPctThreshold`, `minSpendForActionUsd`, `groupBy` | `summary` (blended ROAS/CPA/CTR/CPC, `wastedSpendCents`), `diagnostics` (`reclaimableBudgetCents`, `actionCounts`), `byPlatform`, prioritized `actions[]` |
| **`simulate_bundle_discount_margin`** | Compares a baseline 1-unit order against tiered volume discounts (`tiered_volume`), bundles (`bundle`), BOGO (`bogo`), and free-shipping thresholds (`free_shipping_threshold`) — computing exact incremental contribution profit per order, margin delta in percentage points, and required conversion-rate lift to break even. | `unitPriceUsd`, `unitCogsUsd`, `baseShippingCostUsd`, `incrementalShippingPerExtraUnitUsd`, `customerShippingPaidUsd`, `platformFeePct`, `baselineConversionRatePct`, `offers[]` | `baseline`, per-offer `contributionProfitCents`, `incrementalProfitPerOrderCents`, `marginDeltaPts`, `requiredCvrLiftPct`, `requiredConversionRatePct`, `bestOffer` |
| **`analyze_cohort_rfm_csv`** | Deterministic RFC-4180 order-log CSV RFM engine (`Object.create(null)`, `≤ 5 MB` / `≤ 10,000` rows) with exact integer-cent customer spend, order-ID deduplication, cancelled/refunded exclusion, exact `BigInt` Hazen quintile scoring (`1–5`), 11 canonical DTC segments (`Champions`, `Loyal`, `Potential Loyalist`, `Recent Customers`, `Promising`, `Need Attention`, `About to Sleep`, `At Risk`, `Cannot Lose Them`, `Hibernating`, `Lost`), and a ranked win-back customer queue. | `csvText`, `delimiter`, `asOfDate` (optional; deterministic default = latest order date + 1 day), `maxWinBackCustomers` | `summary` (`uniqueCustomers`, `totalRevenueCents`, `repeatCustomerRatePct`), 11-segment `segments[]` (`customerCount`, `revenueSharePct`, `recommendedAction`), `priorityWinBackCustomers[]` |

---

## Quick Start

### Run locally from source (Node.js >= 20)

```bash
git clone https://github.com/gmvdotdev/ecommerce-profit-mcp.git
cd ecommerce-profit-mcp
npm ci --omit=dev --ignore-scripts

# Verify CLI & version
node bin/ecommerce-profit-mcp.mjs --version
node bin/ecommerce-profit-mcp.mjs --help
```

### Run offline in Docker (`--network=none`)

```bash
docker build -t gmv-ecommerce-profit-mcp .

printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1.0.0"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n' \
  | docker run --rm -i --network=none gmv-ecommerce-profit-mcp
```

---

## Client Configuration (7 Clients)

Replace `/path/to/ecommerce-profit-mcp` with your local checkout path.

### 1. Claude Code

```bash
claude mcp add --transport stdio --scope user ecommerce-profit -- node /path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs
```

### 2. Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "ecommerce-profit": {
      "command": "node",
      "args": ["/path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs"]
    }
  }
}
```

### 3. Codex CLI (`~/.codex/config.toml`)

```bash
codex mcp add ecommerce-profit -- node /path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs
```

Or add directly to `~/.codex/config.toml`:

```toml
[mcp_servers.ecommerce-profit]
command = "node"
args = ["/path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs"]
```

### 4. Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "ecommerce-profit": {
      "command": "node",
      "args": ["/path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs"]
    }
  }
}
```

### 5. Windsurf (`~/.codeium/windsurf/mcp_config.json`)

```json
{
  "mcpServers": {
    "ecommerce-profit": {
      "command": "node",
      "args": ["/path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs"]
    }
  }
}
```

### 6. VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "ecommerce-profit": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/ecommerce-profit-mcp/bin/ecommerce-profit-mcp.mjs"]
    }
  }
}
```

### 7. Docker (`stdio` with `--network=none`)

```json
{
  "mcpServers": {
    "ecommerce-profit": {
      "command": "docker",
      "args": ["run", "--rm", "-i", "--network=none", "gmv-ecommerce-profit-mcp"]
    }
  }
}
```

---

## Exact Integer-Cent Precision

All monetary values are parsed from exact decimal digits directly into `BigInt` integer cents (never binary float `* 100` multiplication), and every percentage, fee floor, dimensional weight, ROAS threshold cross-multiplication, margin delta, and Hazen quintile boundary uses exact `BigInt` rational math:

- `$19.99` -> `1999n` cents; `$1.005` -> `101n` cents (exact half-away-from-zero without `1.005 * 100 = 100.49999999999999` drift).
- P&L waterfalls reconcile to the exact penny (`netRecognizedRevenueCents - effectiveCogsCents - shippingFulfillmentCents - packagingCents - totalPlatformFeesCents - returnHandlingCostCents - adSpendPerOrderCents === netContributionCents`).
- ROAS threshold comparisons use cross-multiplication (`revenueCents * 10_000n < spendCents * breakEvenRoasScaled`) instead of float division.

---

## Offline & Security Guarantees

- **Zero network surface:** Source files under `src/` and `bin/` never import `http`, `https`, `http2`, `net`, `tls`, `dgram`, `undici`, `axios`, or `child_process`, and never call `fetch()`.
- **Prototype-pollution safe CSV parsing:** Every parsed row is allocated with `Object.create(null)` and populated via `Object.defineProperty`; dangerous headers (`__proto__`, `constructor`, `prototype`) are blocked and counted.
- **Strict resource caps:** CSV payloads capped at `5 MB` and `10,000` data rows; bundle simulations capped at `25` offers; RFM win-back output capped at `100` rows.
- **Hardened non-root container:** `Dockerfile` uses `node:22-alpine`, `npm ci --omit=dev --ignore-scripts`, and runs as unprivileged `USER node`.

---

## Development & Testing

```bash
npm install --ignore-scripts
npm run check
npm test
```

Runs Node's native test runner (`node --test`) across exact integer-cent & CSV security tests (`test/money-csv.test.mjs`), 6-tool domain unit tests (`test/tools.test.mjs`), and a full spawned stdio MCP JSON-RPC integration suite (`test/stdio-integration.test.mjs`).

---

## Related Open-Source Resources from GMV

- **[gmv.dev/tools/gmv-ecommerce-profit-mcp](https://gmv.dev/tools/gmv-ecommerce-profit-mcp)** — Verified tool explorer, live sample outputs, and 7-client setup configurator
- **[gmv.dev/mcps](https://gmv.dev/mcps)** — Curated directory of verified e-commerce MCP servers
- **[gmv.dev/mcp](https://gmv.dev/mcp)** — Free hosted remote directory MCP (`https://mcp.gmv.dev`, `dev.gmv/gmv-mcp`)
- **[github.com/gmvdotdev/ecommerce-toolkit-mcp](https://github.com/gmvdotdev/ecommerce-toolkit-mcp)** — Companion offline MCP for GTIN, Product JSON-LD, Shopping Feeds, ABC Inventory, Retail Calendar & Ad Safe Zones

---

## License

[MIT](LICENSE) © 2026 GMV (gmv.dev)
