import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DomainError,
  applyPctToCents,
  centsToUsd,
  divCeilPositive,
  divRoundHalfUp,
  formatUsd,
  parseDecimalToScaled,
  parseMoneyToCents,
  parsePctToScaled,
  pctNumber,
  ratioNumber,
} from '../src/lib/money.mjs';
import {
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  detectDelimiter,
  parseSafeCsv,
} from '../src/lib/csv.mjs';

test('money: parses exact integer cents without IEEE-754 float drift', () => {
  // Classic IEEE-754 traps: 19.99 * 100 = 1998.9999999999998; 1.005 * 100 = 100.49999999999999
  assert.equal(parseMoneyToCents(19.99), 1999n);
  assert.equal(parseMoneyToCents(1.005), 101n);
  assert.equal(parseMoneyToCents(35.855), 3586n);
  assert.equal(parseMoneyToCents(-1.005), -101n);
  assert.equal(parseMoneyToCents(0.1) + parseMoneyToCents(0.2), 30n);
  assert.equal(centsToUsd(parseMoneyToCents(0.1) + parseMoneyToCents(0.2)), 0.3);
  assert.equal(parseMoneyToCents('$1,249.50'), 124950n);
  assert.equal(parseMoneyToCents('USD 89.95'), 8995n);
  assert.equal(parseMoneyToCents('($45.10)'), -4510n);
  assert.equal(parseMoneyToCents('49,95'), 4995n);
  assert.equal(parseMoneyToCents(1e-2), 1n);
  assert.equal(formatUsd(123456n), '$1,234.56');
  assert.equal(formatUsd(-4510n), '-$45.10');
});

test('money: exact BigInt division, rounding, percentages, and ratios', () => {
  assert.equal(divRoundHalfUp(5n, 2n), 3n);
  assert.equal(divRoundHalfUp(-5n, 2n), -3n);
  assert.equal(divCeilPositive(4101n, 100n), 42n);
  assert.equal(divCeilPositive(4100n, 100n), 41n);

  const pct29 = parsePctToScaled(2.9);
  assert.equal(pct29, 29000n);
  assert.equal(applyPctToCents(10000n, pct29), 290n);
  assert.equal(applyPctToCents(5815n, pct29), 169n); // 58.15 * 2.9% = 1.68635 -> 169 cents

  // Exact boundary test: 452 / 565 = 0.8 exactly (float gives 0.7999999999999999)
  assert.equal(pctNumber(452n, 565n, 2), 80);
  assert.equal(ratioNumber(10000n, 4000n, 2), 2.5);
  assert.equal(ratioNumber(100n, 0n, 2), null);
  assert.equal(parseDecimalToScaled('0.0025', 4), 25n);
});

test('money: rejects non-finite and malformed monetary inputs', () => {
  assert.throws(() => parseMoneyToCents(Number.NaN), DomainError);
  assert.throws(() => parseMoneyToCents(Number.POSITIVE_INFINITY), DomainError);
  assert.throws(() => parseMoneyToCents('abc'), DomainError);
  assert.throws(() => parseMoneyToCents(''), DomainError);
  assert.throws(() => parseMoneyToCents('(-$12.00)'), DomainError);
});

test('csv: RFC-4180 quotes, embedded commas/newlines, BOM, and auto-delimiter detection', () => {
  const bomCsv = '\uFEFFcampaign,spend,note\r\n"Q4, ""Holiday"" Push","$1,250.50","Line 1\nLine 2"\r\nBrand,200.00,Clean';
  const parsed = parseSafeCsv(bomCsv, 'auto');
  assert.equal(parsed.delimiter, ',');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].campaign, 'Q4, "Holiday" Push');
  assert.equal(parsed.rows[0].spend, '$1,250.50');
  assert.equal(parsed.rows[0].note, 'Line 1\nLine 2');

  const tsv = 'campaign\tspend\trevenue\nHero\t100\t350';
  assert.equal(detectDelimiter(tsv), '\t');
  assert.equal(parseSafeCsv(tsv, 'auto').rows[0].revenue, '350');

  const semi = 'campaign;spend;revenue\nHero;100,50;350,25';
  assert.equal(detectDelimiter(semi), ';');
  assert.equal(parseSafeCsv(semi, 'auto').rows[0].spend, '100,50');
});

test('csv: prototype pollution safety with Object.create(null) and blocked keys', () => {
  const maliciousCsv = '__proto__,constructor,prototype,campaign,spend\npolluted,evil,hack,Safe Camp,50.00';
  const parsed = parseSafeCsv(maliciousCsv);
  assert.equal(parsed.blockedHeaderCount, 3);
  assert.equal(Object.getPrototypeOf(parsed.rows[0]), null);
  assert.equal(parsed.rows[0].campaign, 'Safe Camp');
  assert.equal(parsed.rows[0].__proto__, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('csv: enforces <= 5 MB byte limit, <= 10,000 row limit, and malformed quote rejection', () => {
  assert.throws(() => parseSafeCsv(''), (err) => err instanceof DomainError && err.code === 'EMPTY_CSV');
  assert.throws(
    () => parseSafeCsv('campaign,spend\n"unterminated,100'),
    (err) => err instanceof DomainError && err.code === 'MALFORMED_CSV',
  );
  assert.throws(
    () => parseSafeCsv('campaign,spend\n'),
    (err) => err instanceof DomainError && err.code === 'INSUFFICIENT_CSV_ROWS',
  );

  // Over 10,000 data rows
  const tooManyRows = ['a,b', ...Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `r${i},1`)].join('\n');
  assert.throws(
    () => parseSafeCsv(tooManyRows),
    (err) => err instanceof DomainError && err.code === 'ROW_LIMIT_EXCEEDED',
  );

  // Over 5 MB payload
  const hugePayload = 'a,b\n' + 'x'.repeat(MAX_CSV_BYTES + 10) + ',1';
  assert.throws(
    () => parseSafeCsv(hugePayload),
    (err) => err instanceof DomainError && err.code === 'PAYLOAD_TOO_LARGE',
  );
});
