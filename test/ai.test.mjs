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

// Done ticks
import { collectDeadlines } from '../bb-assistant/ai.js';
import { findNew } from '../bb-assistant/sync.js';
const s = snap('Lab report 3', 'Essay');
const key = collectDeadlines(s).find((d) => d.title === 'Essay').key;
a = localAnswer(s, 'what is due this week?', new Set([key]));
assert(/Lab report 3/.test(a) && !/Essay/.test(a) && /1 already done/.test(a), a);
s.courses.push({ id: '2', courseId: 'CHM', name: 'Chemistry', gradebook: [{ name: 'Essay', due, myScore: 9 }] });
s.calendar = [{ title: 'Essay', end: due, calendarId: '1' }, { title: 'Essay', end: due, calendarId: 'unknown' }];
const essays = collectDeadlines(s).filter((d) => d.title === 'Essay');
assert.deepEqual(essays.map((d) => [d.course, d.submitted]), [['Physics', false], ['Chemistry', true]]);

// New files and announcements
const course = (contents, announcements = []) => ({ id: '1', name: 'Physics', url: 'u', contents, announcements });
const file = (id, parentId = null) => ({ id, parentId, title: id, path: id, kind: 'file' });
const at = (courses, diagnostics = []) => ({ origin: 'o', courses, diagnostics });
const folder = { ...file('wk1'), kind: 'folder' };
const now2 = at([course([folder, file('a'), file('b', 'wk1')], [{ id: 'n1', title: 'Hi' }])]);
const ids = (prev) => findNew(prev, now2).map((n) => n.id);
assert.deepEqual(ids(at([course([file('a')])])), ['n1', 'b']);
assert.deepEqual(ids(null), []); // first sync
assert.deepEqual(ids(at([])), []); // course only just included
assert.deepEqual(ids({ ...at([course([])]), origin: 'other' }), []);
assert.deepEqual(ids(at([course([folder, file('a')])], [{ label: 'contents 1/wk1', ok: false }, { label: 'announcements 1', ok: false }])), []);
assert.deepEqual(ids(at([course([])], [{ label: 'contents 1/root', ok: false }])), ['n1']);
console.log('done + news ok');
