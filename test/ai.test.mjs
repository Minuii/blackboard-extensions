// Run: node test/ai.test.mjs
import assert from 'node:assert';
import { localAnswer } from '../bb-assistant/ai.js';

const due = new Date(Date.now() + 2 * 86400000).toISOString();
const snap = (...titles) => ({ courses: [{ id: '1', courseId: 'PHY', name: 'Physics', gradebook: titles.map((name) => ({ name, due })) }] });
const ask = (q, ...titles) => localAnswer(snap(...titles), q) || '';

const mixed = ['Lab report 3', 'Quiz 2', 'Midterm', 'Final project'];
let a = ask('Which homework is still open?', ...mixed);
assert(/Lab report 3/.test(a) && /Final project/.test(a) && !/Quiz 2|Midterm/.test(a), a);
a = ask('any quizzes this week?', ...mixed);
assert(/Quiz 2/.test(a) && !/Lab report/.test(a), a);
a = ask('quizzes and exams this week', ...mixed);
assert(/Quiz 2/.test(a) && /Midterm/.test(a) && !/Lab report/.test(a), a);
a = ask('any quizzes this week?', 'Lab report 3'); // no match: show all, never hide
assert(/Nothing is labelled as quizzes/.test(a) && /Lab report 3/.test(a), a);
assert(/Nothing due/.test(ask('any quizzes this week?')));
assert(/Lab report 3/.test(ask('how many assignments are due?', 'Lab report 3')));
assert.equal(ask('what is assignment 3 about?', 'Assignment 3'), ''); // content questions go to the AI
console.log('ok');
