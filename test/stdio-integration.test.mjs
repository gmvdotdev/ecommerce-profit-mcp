import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BIN_PATH = join(ROOT_DIR, 'bin/ecommerce-profit-mcp.mjs');

function openStdioSession() {
  const child = spawn(process.execPath, [BIN_PATH], {
    cwd: ROOT_DIR,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  let nextId = 1;
  const pending = new Map();
  let stderr = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  function request(method, params = {}) {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`Timeout waiting for ${method}; stderr=${stderr}`));
      }, 10_000);
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      child.stdin.write(payload);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async function close() {
    child.stdin.end();
    await new Promise((r) => child.once('close', r));
  }

  return { request, notify, close };
}

test('CLI: --version and --help exit 0 and reference canonical gmv.dev URL', () => {
  const ver = spawnSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0);
  assert.match(ver.stdout.trim(), /^gmv-ecommerce-profit-mcp v\d+\.\d+\.\d+$/);

  const help = spawnSync(process.execPath, [BIN_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('https://gmv.dev/tools/gmv-ecommerce-profit-mcp'));
  assert.ok(help.stdout.includes('calculate_unit_economics'));
  assert.ok(help.stdout.includes('analyze_cohort_rfm_csv'));

  const badArg = spawnSync(process.execPath, [BIN_PATH, '--bogus-flag'], { encoding: 'utf8' });
  assert.equal(badArg.status, 2);
});

test('Security: zero network or child_process imports/calls in src/ and bin/', () => {
  const dirs = [join(ROOT_DIR, 'src'), join(ROOT_DIR, 'src/lib'), join(ROOT_DIR, 'src/tools'), join(ROOT_DIR, 'bin')];
  const forbidden = [
    /\bfetch\s*\(/,
    /['"`](?:node:)?(?:https?|http2|net|tls|dgram|undici|axios|child_process)['"`]/,
  ];
  let checked = 0;
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const content = readFileSync(join(dir, entry.name), 'utf8');
      checked++;
      for (const re of forbidden) {
        assert.equal(re.test(content), false, `Forbidden pattern ${re} matched in ${entry.name}`);
      }
    }
  }
  assert.ok(checked >= 9, `Expected >= 9 source files scanned, got ${checked}`);
});

test('MCP stdio integration: initialize, tools/list annotations, dual text+structuredContent, and isError handling', async () => {
  const session = openStdioSession();
  try {
    const init = await session.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'unit-test-client', version: '1.0.0' },
    });
    assert.equal(init.error, undefined);
    assert.equal(init.result.serverInfo.name, 'gmv-ecommerce-profit-mcp');
    assert.equal(init.result.serverInfo.version, '1.0.0');
    session.notify('notifications/initialized', {});

    const list = await session.request('tools/list', {});
    assert.equal(list.error, undefined);
    const tools = list.result.tools;
    assert.equal(tools.length, 6);
    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      'calculate_unit_economics',
      'estimate_amazon_fba_fees',
      'compute_breakeven_roas_cpa',
      'audit_ad_campaign_csv',
      'simulate_bundle_discount_margin',
      'analyze_cohort_rfm_csv',
    ]);

    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} destructiveHint`);
      assert.equal(tool.annotations?.idempotentHint, true, `${tool.name} idempotentHint`);
      assert.equal(tool.annotations?.openWorldHint, false, `${tool.name} openWorldHint`);
    }

    // Happy-path call returns both human-readable text content AND structuredContent
    const okCall = await session.request('tools/call', {
      name: 'calculate_unit_economics',
      arguments: { platform: 'shopify', retailPriceUsd: 50, cogsPerUnitUsd: 12 },
    });
    assert.equal(okCall.error, undefined);
    assert.equal(Boolean(okCall.result.isError), false);
    assert.equal(okCall.result.content[0].type, 'text');
    assert.ok(okCall.result.content[0].text.includes('Unit Economics'));
    assert.equal(okCall.result.structuredContent.orderPnl.grossMerchandiseCents, 5000);
    assert.equal(okCall.result.structuredContent.orderPnl.paymentProcessingFeeCents, 175);

    // Invalid domain input returns clean { isError: true } without crashing server
    const badCall = await session.request('tools/call', {
      name: 'estimate_amazon_fba_fees',
      arguments: { sellingPriceUsd: -10, lengthIn: 8, widthIn: 6, heightIn: 2, unitWeightLb: 1 },
    });
    assert.equal(badCall.error, undefined);
    assert.equal(badCall.result.isError, true);
    assert.ok(badCall.result.content[0].text.includes('INVALID_PRICE'));
    assert.equal(badCall.result.structuredContent.error.code, 'INVALID_PRICE');

    // Malformed CSV returns clean { isError: true }
    const badCsv = await session.request('tools/call', {
      name: 'analyze_cohort_rfm_csv',
      arguments: { csvText: 'order_id,customer_id\n1,c1' },
    });
    assert.equal(badCsv.error, undefined);
    assert.equal(badCsv.result.isError, true);
    assert.equal(badCsv.result.structuredContent.error.code, 'MISSING_REQUIRED_COLUMN');
  } finally {
    await session.close();
  }
});
