/**
 * Extra questions an admin attaches to a package. A court package can have none.
 * A birthday package can require the child's name and age. Answers are copied onto
 * the booking with the question label, so a later rename does not rewrite old bookings.
 */

const QUESTION_TYPES = new Set(['text', 'number', 'date']);
const MAX_QUESTIONS = 4;

function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function isIsoDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function readQuestions(value, existing) {
  if (value == null) return Array.isArray(existing) ? existing : [];
  if (!Array.isArray(value)) throw bad('questions must be a list');
  if (value.length > MAX_QUESTIONS) throw bad(`A package can have at most ${MAX_QUESTIONS} questions`);

  const seen = new Set();
  return value.map((row, index) => {
    const label = String(row?.label || '').trim();
    if (!label || label.length > 80) throw bad('Each question needs a label of up to 80 characters');
    if (!QUESTION_TYPES.has(row?.type)) throw bad('A question type must be text, number or date');
    const given = String(row?.id || '').trim();
    const id = /^[A-Za-z0-9_-]{1,40}$/.test(given) ? given : `q${index + 1}`;
    if (seen.has(id)) throw bad('Each question needs its own id');
    seen.add(id);
    return { id, label, type: row.type, required: row.required === true };
  });
}

function answerMap(raw) {
  if (Array.isArray(raw)) {
    return Object.fromEntries(raw.filter((row) => row && row.id != null).map((row) => [String(row.id), row.value]));
  }
  if (raw && typeof raw === 'object') return raw;
  return {};
}

function readAnswers(questions, raw) {
  const list = Array.isArray(questions) ? questions : [];
  const given = answerMap(raw);
  const answers = [];
  for (const question of list) {
    const text = given[question.id] == null ? '' : String(given[question.id]).trim();
    if (!text) {
      if (question.required) throw bad(`${question.label} is required`);
      continue;
    }
    if (text.length > 200) throw bad(`${question.label} is too long`);
    if (question.type === 'number') {
      const number = Number(text);
      if (!Number.isFinite(number) || number < 0) throw bad(`${question.label} must be a number`);
    }
    if (question.type === 'date' && !isIsoDate(text)) {
      throw bad(`${question.label} must be a date`);
    }
    answers.push({ id: question.id, label: question.label, value: text });
  }
  return answers;
}

module.exports = {
  MAX_QUESTIONS,
  readQuestions,
  readAnswers,
};
