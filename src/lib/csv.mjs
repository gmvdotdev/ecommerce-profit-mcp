/**
 * Prototype-pollution-safe RFC-4180 CSV / TSV / semicolon parser.
 * - Enforces strict payload bounds (<= 5 MB, <= 10,000 data rows)
 * - Uses Object.create(null) + Object.defineProperty for every row
 * - Rejects or isolates dangerous prototype keys (__proto__, constructor, prototype)
 */

import { DomainError } from './money.mjs';

export const MAX_CSV_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_CSV_ROWS = 10_000;

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Normalize a column header into a deterministic snake_case lookup key.
 */
export function normalizeHeader(raw) {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[()%$€£]/g, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Count unquoted occurrences of a candidate delimiter on a single CSV line.
 */
function countUnquotedDelimiter(line, delim) {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delim) {
      count++;
    }
  }
  return count;
}

/**
 * Auto-detect delimiter among comma, tab, and semicolon using header + sample lines.
 */
export function detectDelimiter(text) {
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);

  if (sampleLines.length === 0) return ',';

  const candidates = [',', '\t', ';'];
  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => countUnquotedDelimiter(line, delim));
    const headerCount = counts[0];
    if (headerCount === 0) continue;

    let consistentLines = 0;
    for (let i = 1; i < counts.length; i++) {
      if (counts[i] === headerCount) consistentLines++;
    }
    const score = headerCount * 10 + consistentLines * 100;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Parse raw RFC-4180 delimited text into rows of strings with strict row limits.
 */
export function parseDelimitedMatrix(rawText, delimiter = 'auto') {
  if (typeof rawText !== 'string') {
    throw new DomainError('INVALID_CSV', 'CSV input must be a UTF-8 string.');
  }

  const byteLength = Buffer.byteLength(rawText, 'utf8');
  if (byteLength === 0 || rawText.trim().length === 0) {
    throw new DomainError('EMPTY_CSV', 'CSV input is empty.');
  }
  if (byteLength > MAX_CSV_BYTES) {
    throw new DomainError(
      'PAYLOAD_TOO_LARGE',
      `CSV payload size (${byteLength} bytes) exceeds the ${MAX_CSV_BYTES} byte (5 MB) safety limit.`,
      { byteLength, maxBytes: MAX_CSV_BYTES },
    );
  }

  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const resolvedDelimiter = delimiter === 'auto' ? detectDelimiter(text) : delimiter;

  if (resolvedDelimiter !== ',' && resolvedDelimiter !== '\t' && resolvedDelimiter !== ';') {
    throw new DomainError('INVALID_DELIMITER', `Unsupported delimiter "${resolvedDelimiter}".`);
  }

  const matrix = [];
  let currentRow = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === resolvedDelimiter) {
      currentRow.push(field);
      field = '';
      fieldStarted = false;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && next === '\n') {
        i++;
      }
      currentRow.push(field);
      const isBlankLine = currentRow.length === 1 && currentRow[0].trim() === '';
      if (!isBlankLine) {
        matrix.push(currentRow);
        // Header + MAX_CSV_ROWS data rows
        if (matrix.length > MAX_CSV_ROWS + 1) {
          throw new DomainError(
            'ROW_LIMIT_EXCEEDED',
            `CSV exceeds maximum limit of ${MAX_CSV_ROWS.toLocaleString('en-US')} data rows.`,
            { maxRows: MAX_CSV_ROWS },
          );
        }
      }
      currentRow = [];
      field = '';
      fieldStarted = false;
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new DomainError('MALFORMED_CSV', 'Unterminated quoted field in CSV input.');
  }

  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(field);
    const isBlankLine = currentRow.length === 1 && currentRow[0].trim() === '';
    if (!isBlankLine) {
      matrix.push(currentRow);
      if (matrix.length > MAX_CSV_ROWS + 1) {
        throw new DomainError(
          'ROW_LIMIT_EXCEEDED',
          `CSV exceeds maximum limit of ${MAX_CSV_ROWS.toLocaleString('en-US')} data rows.`,
          { maxRows: MAX_CSV_ROWS },
        );
      }
    }
  }

  if (matrix.length < 2) {
    throw new DomainError(
      'INSUFFICIENT_CSV_ROWS',
      'CSV must include a header row and at least 1 data row.',
    );
  }

  return {
    delimiter: resolvedDelimiter,
    byteLength,
    matrix,
  };
}

/**
 * Parse RFC-4180 CSV/TSV/semicolon text into prototype-safe row objects
 * (each row is Object.create(null) with Object.defineProperty assignment).
 */
export function parseSafeCsv(rawText, delimiter = 'auto') {
  const { delimiter: resolvedDelimiter, byteLength, matrix } = parseDelimitedMatrix(rawText, delimiter);

  const rawHeaders = matrix[0].map((h) => String(h ?? '').trim());
  const normalizedHeaders = [];
  const headerCounts = new Map();
  let blockedHeaderCount = 0;

  for (let idx = 0; idx < rawHeaders.length; idx++) {
    const raw = rawHeaders[idx];
    const norm = normalizeHeader(raw);
    if (!norm || BLOCKED_KEYS.has(norm) || BLOCKED_KEYS.has(raw.toLowerCase())) {
      if (BLOCKED_KEYS.has(norm) || BLOCKED_KEYS.has(raw.toLowerCase())) {
        blockedHeaderCount++;
      }
      normalizedHeaders.push(`__ignored_col_${idx}`);
      continue;
    }
    const count = headerCounts.get(norm) ?? 0;
    headerCounts.set(norm, count + 1);
    normalizedHeaders.push(count === 0 ? norm : `${norm}_${count + 1}`);
  }

  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const values = matrix[r];
    // Skip trailing empty/delimiter-only rows
    if (values.every((v) => v.trim() === '')) continue;

    const row = Object.create(null);
    for (let c = 0; c < normalizedHeaders.length; c++) {
      const key = normalizedHeaders[c];
      if (key.startsWith('__ignored_col_')) continue;
      const val = c < values.length ? values[c].trim() : '';
      Object.defineProperty(row, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    rows.push(row);
  }

  if (rows.length === 0) {
    throw new DomainError('INSUFFICIENT_CSV_ROWS', 'CSV contains no non-empty data rows.');
  }

  return {
    delimiter: resolvedDelimiter,
    byteLength,
    rawHeaders,
    normalizedHeaders: normalizedHeaders.filter((h) => !h.startsWith('__ignored_col_')),
    blockedHeaderCount,
    rows,
  };
}

/**
 * Resolve the first matching normalized header from an alias list.
 */
export function resolveColumnAlias(normalizedHeaders, aliases) {
  const headerSet = new Set(normalizedHeaders);
  for (const alias of aliases) {
    if (headerSet.has(alias)) return alias;
  }
  return null;
}

/**
 * Parse an integer count from a CSV cell (handles thousands commas like "12,450" and decimals like "4.0").
 */
export function parseCsvInteger(raw, fieldName = 'count', defaultVal = 0n) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a' || s.toLowerCase() === 'null') {
    return defaultVal;
  }
  const cleaned = s.replace(/,/g, '');
  if (!/^[+-]?\d+(?:\.0+)?$/.test(cleaned)) {
    // Allow fractional conversion values like Google Ads "12.5" by rounding to nearest integer
    if (/^[+-]?\d+\.\d+$/.test(cleaned)) {
      const [intPart, fracPart] = cleaned.split('.');
      const neg = intPart.startsWith('-');
      let bi = BigInt(neg ? intPart.slice(1) : intPart);
      if (fracPart.charCodeAt(0) - 48 >= 5) bi += 1n;
      return neg ? -bi : bi;
    }
    throw new DomainError('INVALID_CSV_NUMBER', `Invalid integer for ${fieldName}: "${raw}"`);
  }
  return BigInt(cleaned.split('.')[0]);
}
