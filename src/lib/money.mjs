/**
 * Exact BigInt integer-cent and fixed-point decimal arithmetic engine.
 * Eliminates IEEE-754 floating-point drift across all monetary, margin,
 * fee, ROAS, CPA, MER, and RFM calculations.
 */

export const RATE_SCALE = 1_000_000n; // 100% = 1_000_000n (1% = 10_000n, 0.0001% = 1n)
export const PCT_UNIT_SCALE = 10_000n; // 1% = 10_000n
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * Structured domain error for clean MCP { isError: true } responses.
 */
export class DomainError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Expand scientific notation (e.g. "1e-4", "2.5e+3") to a plain decimal string.
 */
function expandScientificString(str) {
  const match = str.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return str;
  const [, sign, intPart, fracPart = '', expStr] = match;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 30) {
    throw new DomainError('NUMBER_OUT_OF_RANGE', `Numeric exponent out of supported range: "${str}"`);
  }
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

/**
 * Parse a finite number or decimal string into an exact BigInt scaled by 10^scaleDigits,
 * rounding half away from zero at the boundary digit (zero float multiplication).
 */
export function parseDecimalToScaled(value, scaleDigits, fieldName = 'value') {
  if (typeof value === 'bigint') {
    return value * (10n ** BigInt(scaleDigits));
  }

  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new DomainError('INVALID_NUMBER', `${fieldName} must be a finite number`);
    }
    raw = Object.is(value, -0) ? '0' : String(value);
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    throw new DomainError('INVALID_NUMBER', `${fieldName} must be a number or numeric string`);
  }

  if (!raw) {
    throw new DomainError('INVALID_NUMBER', `${fieldName} cannot be empty`);
  }

  if (/[eE]/.test(raw)) {
    raw = expandScientificString(raw);
  }

  const match = raw.match(/^([+-]?)(\d*)(?:\.(\d*))?$/);
  if (!match || (!match[2] && !match[3])) {
    throw new DomainError('INVALID_NUMBER', `${fieldName} is not a valid decimal number: "${raw}"`);
  }

  const negative = match[1] === '-';
  const intPart = match[2] || '0';
  const fracPart = match[3] || '';

  const paddedFrac = fracPart.padEnd(scaleDigits, '0');
  const keptFrac = scaleDigits > 0 ? paddedFrac.slice(0, scaleDigits) : '';
  const extraFrac = fracPart.slice(scaleDigits);

  let scaled = BigInt(intPart + keptFrac);

  // Exact half-away-from-zero rounding on remaining fractional digits
  if (extraFrac.length > 0) {
    const firstExtra = extraFrac.charCodeAt(0) - 48;
    if (firstExtra >= 5) {
      scaled += 1n;
    }
  }

  return negative && scaled !== 0n ? -scaled : scaled;
}

/**
 * Parse a monetary number or formatted currency string (e.g. "$1,249.50", "(45.00)", "USD 89.95")
 * into exact BigInt integer cents.
 */
export function parseMoneyToCents(value, fieldName = 'amount') {
  if (typeof value === 'number') {
    return parseDecimalToScaled(value, 2, fieldName);
  }
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value !== 'string') {
    throw new DomainError('INVALID_MONEY', `${fieldName} must be a numeric amount`);
  }

  let s = value.trim();
  if (!s) {
    throw new DomainError('INVALID_MONEY', `${fieldName} cannot be empty`);
  }

  // Accounting parentheses e.g. "($12.50)" -> "-12.50"
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Strip optional leading/trailing ISO currency codes and currency symbols
  s = s.replace(/^(?:USD|EUR|GBP|CAD|AUD|NZD|JPY|CHF|SEK|NOK|DKK|SGD|HKD|MXN|BRL)\s*/i, '');
  s = s.replace(/\s*(?:USD|EUR|GBP|CAD|AUD|NZD|JPY|CHF|SEK|NOK|DKK|SGD|HKD|MXN|BRL)$/i, '');
  s = s.replace(/^([+-]?)\s*[$€£¥₹₩]\s*/, '$1');
  s = s.replace(/\s*[$€£¥₹₩]$/, '');
  s = s.replace(/\s+/g, '');

  // Handle thousands separators (standard US commas: 1,234.56)
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, '');
  } else if (/^[+-]?\d+,\d{1,2}$/.test(s) && !s.includes('.')) {
    // European decimal comma without thousands separator e.g. "49,95"
    s = s.replace(',', '.');
  } else if (s.includes(',')) {
    throw new DomainError('INVALID_MONEY', `${fieldName} has malformed currency formatting: "${value}"`);
  }

  if (negative) {
    if (s.startsWith('-')) {
      throw new DomainError('INVALID_MONEY', `${fieldName} has conflicting negative signs: "${value}"`);
    }
    s = `-${s.replace(/^\+/, '')}`;
  }

  return parseDecimalToScaled(s, 2, fieldName);
}

/**
 * Parse a percentage (e.g. 2.9 for 2.9%, 15 for 15%) into BigInt scaled by 10_000n per 1%
 * (so 100% === 1_000_000n = RATE_SCALE, supporting 0.0001% precision).
 */
export function parsePctToScaled(pctValue, fieldName = 'percentage') {
  if (typeof pctValue === 'string') {
    const cleaned = pctValue.trim().replace(/%$/, '').trim();
    return parseDecimalToScaled(cleaned, 4, fieldName);
  }
  return parseDecimalToScaled(pctValue, 4, fieldName);
}

/**
 * Exact BigInt division with half-away-from-zero rounding.
 * Denominator must be strictly positive (> 0n).
 */
export function divRoundHalfUp(numerator, denominator) {
  if (denominator <= 0n) {
    throw new DomainError('DIVISION_BY_ZERO', 'Denominator must be strictly positive');
  }
  if (numerator === 0n) return 0n;
  if (numerator > 0n) {
    return (numerator * 2n + denominator) / (denominator * 2n);
  }
  return -(((-numerator) * 2n + denominator) / (denominator * 2n));
}

/**
 * Exact BigInt ceiling division for non-negative numerator and positive denominator.
 */
export function divCeilPositive(numerator, denominator) {
  if (denominator <= 0n) {
    throw new DomainError('DIVISION_BY_ZERO', 'Denominator must be strictly positive');
  }
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Apply a RATE_SCALE percentage (100% = 1_000_000n) to an integer-cent BigInt amount.
 */
export function applyPctToCents(cents, pctScaled) {
  return divRoundHalfUp(cents * pctScaled, RATE_SCALE);
}

/**
 * Convert a BigInt to a safe JavaScript Number, failing fast if outside IEEE-754 safe integer range.
 */
export function bigIntToSafeNumber(bi, fieldName = 'value') {
  if (bi > MAX_SAFE_BIGINT || bi < MIN_SAFE_BIGINT) {
    throw new DomainError('INTEGER_OVERFLOW', `${fieldName} exceeds safe integer bounds`);
  }
  return Number(bi);
}

/**
 * Format a scaled BigInt integer as an exact fixed-decimal string (e.g. 12345n, 2 -> "123.45").
 */
export function formatScaledBigInt(scaled, decimals = 2) {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  if (decimals === 0) {
    return `${neg ? '-' : ''}${abs.toString()}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(decimals, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

/**
 * Convert integer cents (BigInt) to exact 2-decimal JS number (for JSON USD display fields).
 */
export function centsToUsd(cents) {
  return Number(formatScaledBigInt(cents, 2));
}

/**
 * Format integer cents (BigInt) as human-readable USD string e.g. "$1,234.56" or "-$45.10".
 */
export function formatUsd(cents, currency = 'USD') {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 100n).toString().padStart(2, '0');
  const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : `${currency} `;
  return `${neg ? '-' : ''}${symbol}${whole}.${frac}`;
}

/**
 * Compute ratio (numerator / denominator) rounded to `decimals` places using exact BigInt math.
 * Returns null if denominator === 0n.
 */
export function ratioNumber(numerator, denominator, decimals = 2) {
  if (denominator === 0n) return null;
  const sign = (numerator < 0n) !== (denominator < 0n) ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const scale = 10n ** BigInt(decimals);
  const scaled = divRoundHalfUp(absNum * scale, absDen) * sign;
  return Number(formatScaledBigInt(scaled, decimals));
}

/**
 * Compute percentage ((numerator / denominator) * 100) rounded to `decimals` places using exact BigInt math.
 */
export function pctNumber(numerator, denominator, decimals = 2) {
  if (denominator === 0n) return null;
  return ratioNumber(numerator * 100n, denominator, decimals);
}

/**
 * Return the larger of two BigInts.
 */
export function maxBigInt(a, b) {
  return a >= b ? a : b;
}

/**
 * Return the smaller of two BigInts.
 */
export function minBigInt(a, b) {
  return a <= b ? a : b;
}
