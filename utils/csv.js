/**
 * CSV meant to be opened in a spreadsheet: UTF-8 with a BOM (so Excel reads non-Latin text),
 * CRLF rows, and no text cell that the spreadsheet would run as a formula.
 */
const BOM = '\uFEFF';

// "=", "+", "-", "@" (and their full-width forms) start a formula, also after leading spaces.
const FORMULA_START = /^(?:[\t\r\n]|\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/;
// Excel set to a ";" list separator splits inside a cell, so a formula can also start mid-text.
const FORMULA_AFTER_BREAK = /([;\t\r\n])(\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g;
// Phone numbers, ID numbers and barcodes. A leading tab keeps them as text in Excel,
// so zeros and "+" survive and long codes are not shown as 1.23E+12.
const NUMBER_LIKE_TEXT = /^(?:\+\d[\d ()-]{6,}|0\d+|\d{12,})$/;

function cell(value) {
  if (value == null || value === '') return '';
  // Real numbers stay numbers, including negative refunds.
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';

  let text = String(value);
  if (NUMBER_LIKE_TEXT.test(text)) {
    text = `\t${text}`;
  } else {
    text = text.replace(FORMULA_AFTER_BREAK, "$1'$2");
    if (FORMULA_START.test(text)) text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function toCsv(headers, rows) {
  const lines = [headers, ...rows].map((row) => row.map(cell).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

module.exports = { BOM, cell, toCsv };
