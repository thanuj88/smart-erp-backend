const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readQuestions, readAnswers } = require('../utils/packageQuestions');

test('a package keeps a birthday question and drops a blank list back to none', () => {
  const questions = readQuestions([
    { id: 'child', label: "Child's name", type: 'text', required: true },
    { label: 'Age', type: 'number', required: true },
  ]);
  assert.equal(questions[0].id, 'child');
  assert.equal(questions[1].id, 'q2');
  assert.deepEqual(readQuestions(null, questions), questions);
  assert.deepEqual(readQuestions([]), []);
});

test('a question with no label or a bad type is rejected', () => {
  assert.throws(() => readQuestions([{ label: '  ', type: 'text' }]), /label/);
  assert.throws(() => readQuestions([{ label: 'Cake', type: 'yesno' }]), /text or number/);
});

test('a required answer must be present and a number must be numeric', () => {
  const questions = [
    { id: 'child', label: "Child's name", type: 'text', required: true },
    { id: 'age', label: 'Age', type: 'number', required: true },
    { id: 'notes', label: 'Cake', type: 'text', required: false },
  ];
  assert.throws(() => readAnswers(questions, { age: '6' }), /Child's name is required/);
  assert.throws(() => readAnswers(questions, { child: 'Mia', age: 'six' }), /Age must be a number/);
  assert.deepEqual(readAnswers(questions, { child: ' Mia ', age: '6' }), [
    { id: 'child', label: "Child's name", value: 'Mia' },
    { id: 'age', label: 'Age', value: '6' },
  ]);
});

test('a package with no questions accepts a booking with no answers', () => {
  assert.deepEqual(readAnswers(undefined, undefined), []);
});
