import { normalizeOrigin, isDefaultSelected } from './bb.js';
import { buildContext, SYSTEM_PROMPT, streamChat, builtInState, localAnswer, collectDeadlines, allAnnouncements } from './ai.js';
import { getSettings, saveSettings, getSnapshot, runSync, hasOriginPermission, showBadge } from './sync.js';

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids) if (k) n.append(k);
  return n;
}

function when(iso) {
  const d = new Date(iso);
  return d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

/* ---------- tiny, safe markdown ---------- */
function md(src) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const blocks = [];
  let text = esc(src).replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, code) => {
    blocks.push('<pre><code>' + code + '</code></pre>');
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const out = [];
  let list = false;
  for (const line of text.split('\n')) {
    const li = line.match(/^\s*[-*•]\s+(.*)/) || line.match(/^\s*\d+[.)]\s+(.*)/);
    if (li) {
      if (!list) { out.push('<ul>'); list = true; }
      out.push('<li>' + inline(li[1]) + '</li>');
      continue;
    }
    if (list) { out.push('</ul>'); list = false; }
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) out.push('<p><strong>' + inline(h[1]) + '</strong></p>');
    else if (line.trim()) out.push('<p>' + inline(line) + '</p>');
  }
  if (list) out.push('</ul>');
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}

/* ---------- tabs ---------- */
function showTab(name) {
  document.querySelectorAll('nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
    b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
  });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

/* ---------- state ---------- */
let snapshot = null;
let settings = {};
let chat = [];
let news = [];        // unread files and announcements
let done = new Set(); // keys of deadlines ticked as done
let aborter = null;

function setStatus(t) { $('status').textContent = t; }
function refreshStatus() {
  if (!settings.origin) setStatus('Set up your Blackboard address in Settings');
  else if (!snapshot) setStatus('Not synced yet — press Sync');
  else setStatus(`Synced ${ago(snapshot.fetchedAt)} · ${snapshot.courses.length} courses · ${allAnnouncements(snapshot).length} announcements`);
}

/* ---------- sync ---------- */
function showError(text) { $('error').textContent = text; $('error').hidden = !text; }

async function doSync() {
  const btn = $('syncBtn');
  btn.disabled = true;
  showError('');
  try {
    snapshot = (await runSync((m) => setStatus(m))).snap;
    news = (await chrome.storage.local.get('news')).news || [];
    renderHome();
    renderCourseList();
    renderDiag();
    refreshStatus();
  } catch (e) {
    if (e.name === 'AuthError') {
      showError('Blackboard says you are not logged in. Open Blackboard in a tab, log in, then press Sync again.');
    } else if (e.status === 404 || /^404/.test(e.message)) {
      showError('Blackboard answered "not found". Check the address in Settings (it should be just the site, e.g. https://lms.university.edu).');
    } else {
      showError(e.message);
    }
    refreshStatus();
  } finally {
    btn.disabled = false;
  }
}
$('syncBtn').addEventListener('click', doSync);

/* ---------- home ---------- */
const DAY = 86400000;
const heading = (text, n, ...extra) => el('div', { class: 'ovh' }, el('h2', { text }), n ? el('span', { class: 'count', text: n }) : null, ...extra);
// Every course keeps its own colour, so items are easy to tell apart at a glance.
function courseTag(name) {
  let h = 0;
  for (const ch of name || '') h = (h * 31 + ch.charCodeAt(0)) % 360;
  const dot = el('span', { class: 'dot' });
  dot.style.background = `hsl(${h} 55% 50%)`;
  return el('span', { class: 'course' }, dot, el('span', { text: name || 'Personal' }));
}
function until(iso) {
  const ms = Date.parse(iso) - Date.now(), a = Math.abs(ms);
  const t = a < 3600000 ? `${Math.max(1, Math.round(a / 60000))} min` : a < 2 * DAY ? `${Math.round(a / 3600000)} h` : `${Math.round(a / DAY)} days`;
  return ms < 0 ? `${t} late` : `in ${t}`;
}

function renderHome() { renderNews(); renderDeadlines(); renderOverview(); }

function renderNews() {
  const root = $('news');
  root.textContent = '';
  $('newsCount').hidden = !news.length;
  $('newsCount').textContent = news.length;
  if (!news.length) return;
  const clear = el('button', { class: 'ghost small', type: 'button', text: 'Mark all read' });
  clear.addEventListener('click', () => {
    news = [];
    chrome.storage.local.set({ news });
    showBadge(0);
    renderNews();
  });
  root.append(heading("What's new", news.length, clear));
  const list = el('div', { class: 'list' });
  for (const n of [...news].reverse()) {
    list.append(el('a', { class: 'item', href: n.url, target: '_blank', rel: 'noopener' },
      el('span', { class: 'body' }, el('span', { class: 't', text: n.title }), courseTag(n.course)),
      el('span', { class: 'tag', text: n.label })));
  }
  root.append(list);
}

function toggleDone(key, on, index) {
  if (on) done.add(key); else done.delete(key);
  const cutoff = new Date(Date.now() - 60 * DAY).toISOString(); // keys start with the due date, so old ones can go
  done = new Set([...done].filter((k) => k >= cutoff));
  chrome.storage.local.set({ done: [...done] });
  renderDeadlines();
  const boxes = $('deadlines').querySelectorAll('input:not(:disabled)'); // keep the keyboard's place in the list
  boxes[Math.min(index, boxes.length - 1)]?.focus();
}

function renderDeadlines() {
  const root = $('deadlines');
  const wasOpen = !!root.querySelector('details')?.open;
  root.textContent = '';
  if (!snapshot) return;
  const now = Date.now(), midnight = new Date().setHours(24, 0, 0, 0);
  const all = collectDeadlines(snapshot).filter((d) => Date.parse(d.when) > now - 14 * DAY);
  const isDone = (d) => d.submitted || done.has(d.key);
  const open = all.filter((d) => !isDone(d)), finished = all.filter(isDone);

  const row = (d) => {
    const t = Date.parse(d.when), ticked = isDone(d);
    const cb = el('input', { type: 'checkbox', 'aria-label': `Done: ${d.title}` });
    cb.checked = ticked;
    cb.disabled = d.submitted; // Blackboard already has it, nothing to undo here
    cb.addEventListener('change', () => toggleDone(d.key, cb.checked, [...root.querySelectorAll('input:not(:disabled)')].indexOf(cb)));
    const cls = ticked ? 'finished' : t < now ? 'overdue' : t - now < 2 * DAY ? 'soon' : '';
    return el('label', { class: 'item ' + cls }, cb,
      el('span', { class: 'body' }, el('span', { class: 't', text: d.title }), courseTag(d.course)),
      el('span', { class: 'when' }, el('strong', { text: ticked ? (d.submitted ? 'Submitted' : 'Done') : until(d.when) }), el('span', { text: when(d.when) })));
  };
  root.append(heading('Deadlines', open.length));
  if (!open.length) root.append(el('p', { class: 'empty', text: all.length ? 'All done. Nothing left to hand in.' : 'No deadlines found. (Some universities do not show them to students.)' }));
  const groups = [['Overdue', -Infinity, now], ['Today', now, midnight], ['Next 7 days', midnight, midnight + 7 * DAY], ['Later', midnight + 7 * DAY, Infinity]];
  for (const [name, from, to] of groups) {
    const rows = open.filter((d) => { const t = Date.parse(d.when); return t >= from && t < to; });
    if (rows.length) root.append(el('h3', { text: name }), el('div', { class: 'list' }, ...rows.map(row)));
  }
  if (finished.length) {
    const box = el('details', {}, el('summary', { text: `Done (${finished.length})` }), ...finished.map(row));
    box.open = wasOpen;
    root.append(box);
  }
}

function renderOverview() {
  const root = $('overview');
  root.textContent = '';
  if (!snapshot) { root.append(el('p', { class: 'empty', text: 'Press Sync to load your courses, deadlines and announcements.' })); return; }

  const an = allAnnouncements(snapshot);
  root.append(heading('Announcements', an.length));
  if (!an.length) root.append(el('p', { class: 'empty', text: 'No announcements found.' }));
  const card = (a) => el('details', {}, el('summary', { text: a.title }),
    el('div', { class: 'muted', text: `${a.course}${a.created ? ' · ' + when(a.created) : ''}` }),
    el('p', { class: 'text', text: a.body || '(empty)' }));
  root.append(...an.slice(0, 5).map(card));
  if (an.length > 5) {
    const more = el('button', { class: 'ghost small', type: 'button', text: `Show ${an.length - 5} more` });
    more.addEventListener('click', () => more.replaceWith(...an.slice(5).map(card)));
    root.append(more);
  }

  root.append(heading('Courses', snapshot.courses.length));
  for (const c of snapshot.courses) {
    const ul = el('ul');
    for (const i of (c.contents || []).filter((x) => x.kind !== 'folder').slice(0, 60)) {
      ul.append(el('li', { text: i.path }));
    }
    const grades = (c.gradebook || []).filter((g) => g.myScore != null);
    const det = el('details', {}, el('summary', { text: c.name }),
      el('div', { class: 'muted', text: `${(c.contents || []).length} items · ${(c.announcements || []).length} announcements` }));
    if (grades.length) det.append(el('p', { text: 'Grades: ' + grades.map((g) => `${g.name} ${g.myScore}${g.possible ? '/' + g.possible : ''}`).join(' · ') }));
    det.append(ul);
    det.append(el('a', { href: c.url, target: '_blank', rel: 'noopener', text: 'Open in Blackboard' }));
    root.append(det);
  }
}

/* ---------- chat ---------- */
function addMsg(role, text, persist = true) {
  const n = el('div', { class: 'msg ' + (role === 'user' ? 'user' : role === 'error' ? 'error' : '') });
  if (role === 'user' || role === 'error') n.textContent = text;
  else n.innerHTML = md(text);
  $('messages').append(n);
  $('messages').scrollTop = $('messages').scrollHeight;
  if (persist && role !== 'error') {
    chat.push({ role, content: text });
    chat = chat.slice(-40);
    chrome.storage.local.set({ chat });
  }
  return n;
}

async function send(question) {
  question = question.trim();
  if (!question) return;
  $('chips').hidden = true;
  addMsg('user', question);
  $('input').value = '';
  // Deadlines, grades and announcement lists are answered from the synced data: no AI, no network.
  const quick = localAnswer(snapshot, question, done);
  if (quick) { addMsg('assistant', `${quick}\n\n*From your Blackboard data, synced ${ago(snapshot.fetchedAt)}.*`); return; }
  // ponytail: fixed 16k-char budget for the on-device model (~9k-token window); read session.contextWindow if it grows
  const local = !settings.apiKey;
  const history = chat.slice(local ? -5 : -11, -1).filter((m) => m.role === 'user' || m.role === 'assistant');
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT + '\n\n--- BLACKBOARD DATA ---\n' + buildContext(snapshot, question, local ? 16000 : 120000, done) },
    ...history,
    { role: 'user', content: question }
  ];
  const bubble = addMsg('assistant', '…', false);
  $('sendBtn').disabled = true;
  $('stopBtn').hidden = false;
  aborter = new AbortController();
  let acc = '';
  let raf = 0;
  try {
    for await (const piece of streamChat({ apiKey: settings.apiKey, model: settings.model, messages, signal: aborter.signal, onStatus: setStatus })) {
      acc += piece;
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        bubble.innerHTML = md(acc);
        $('messages').scrollTop = $('messages').scrollHeight;
      });
    }
    bubble.innerHTML = md(acc || '(no answer)');
    chat.push({ role: 'assistant', content: acc });
    chat = chat.slice(-40);
    chrome.storage.local.set({ chat });
  } catch (e) {
    if (e.name === 'AbortError') {
      bubble.innerHTML = md(acc || '(stopped)');
      if (acc) { chat.push({ role: 'assistant', content: acc }); chrome.storage.local.set({ chat }); }
    } else {
      bubble.remove();
      addMsg('error', e.message, false);
    }
  } finally {
    $('sendBtn').disabled = false;
    $('stopBtn').hidden = true;
    aborter = null;
    refreshStatus();
  }
}

$('chatForm').addEventListener('submit', (e) => { e.preventDefault(); send($('input').value); });
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('input').value); }
});
$('stopBtn').addEventListener('click', () => aborter && aborter.abort());
$('clearChat').addEventListener('click', () => {
  chat = [];
  chrome.storage.local.set({ chat });
  $('messages').textContent = '';
  $('chips').hidden = false;
});
document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => send(c.textContent)));

/* ---------- settings ---------- */
async function loadSettingsUI() {
  $('origin').value = settings.origin || '';
  $('apiKey').value = settings.apiKey || '';
  $('model').value = settings.model || 'deepseek-chat';
  $('syncMinutes').value = String(settings.syncMinutes ?? 60);
  $('notify').checked = settings.notify !== false;
  $('aiState').textContent = {
    available: '✓ Built-in AI is ready. No key needed.',
    downloadable: 'Built-in AI will download once (a few GB) the first time you ask something. No key needed.',
    downloading: 'Built-in AI is downloading… No key needed.',
    unavailable: 'Built-in AI is not available in this browser or on this computer, so chat needs a DeepSeek key below.'
  }[await builtInState()];
}

$('showKey').addEventListener('click', () => {
  const k = $('apiKey');
  k.type = k.type === 'password' ? 'text' : 'password';
  $('showKey').textContent = k.type === 'password' ? 'Show' : 'Hide';
});

$('useTab').addEventListener('click', async () => {
  try {
    const tabs = await chrome.tabs.query({ windowType: 'normal' });
    const looksBb = (t) => /blackboard|\/ultra\/|\/webapps\/|\/learn\/api|lms/i.test(t.url || '');
    const tab = tabs.find((t) => t.active && looksBb(t)) || tabs.find(looksBb) || tabs.find((t) => t.active);
    const o = tab && tab.url ? normalizeOrigin(tab.url) : null;
    if (o && /^https?:/.test(o)) $('origin').value = o;
    else $('saveMsg').textContent = 'Could not read that tab. Paste the address instead.';
  } catch {
    $('saveMsg').textContent = 'Could not read that tab. Paste the address instead.';
  }
});

$('saveBtn').addEventListener('click', async () => {
  const origin = normalizeOrigin($('origin').value);
  if (!origin) { $('saveMsg').textContent = 'That address does not look valid.'; return; }
  // Must be called straight from the click (user gesture).
  const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
  if (!granted) { $('saveMsg').textContent = 'Access was not granted, so Blackboard cannot be read.'; return; }
  settings = await saveSettings({
    origin,
    apiKey: $('apiKey').value.trim(),
    model: $('model').value,
    syncMinutes: Number($('syncMinutes').value),
    notify: $('notify').checked
  });
  $('saveMsg').textContent = 'Saved ✓';
  setTimeout(() => ($('saveMsg').textContent = ''), 2500);
  refreshStatus();
  if (!snapshot) { showTab('home'); doSync(); }
});

function renderCourseList() {
  const box = $('courseList');
  box.textContent = '';
  $('courseTools').hidden = !snapshot;
  if (!snapshot) return;

  // Quick-select buttons: Current / All / None, then one per term (most recently used term first).
  const presets = $('coursePresets');
  presets.textContent = '';
  const byId = Object.fromEntries(snapshot.allCourses.map((c) => [c.id, c]));
  const preset = (label, test) => {
    const b = el('button', { class: 'chip', type: 'button', text: label });
    b.addEventListener('click', () => box.querySelectorAll('input').forEach((cb) => (cb.checked = test(byId[cb.value]))));
    presets.append(b);
  };
  preset('Current', isDefaultSelected);
  preset('All', () => true);
  preset('None', () => false);
  for (const t of new Set(snapshot.allCourses.map((c) => c.term).filter(Boolean))) preset(t, (c) => c.term === t);

  const sel = new Set(settings.selectedCourseIds && settings.selectedCourseIds.length
    ? settings.selectedCourseIds
    : snapshot.allCourses.filter(isDefaultSelected).map((c) => c.id));
  for (const c of snapshot.allCourses) {
    const cb = el('input', { type: 'checkbox', value: c.id });
    cb.checked = sel.has(c.id);
    box.append(el('label', { class: 'courseRow' }, cb, el('span', { text: c.name }),
      c.term ? el('span', { class: 'muted', text: c.term }) : null));
  }
  $('applyCourses').hidden = false;
  $('courseSearch').dispatchEvent(new Event('input')); // re-apply the search after a re-render
}

$('courseSearch').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase();
  for (const r of $('courseList').children) r.style.display = r.textContent.toLowerCase().includes(q) ? '' : 'none';
});

$('applyCourses').addEventListener('click', async () => {
  const ids = [...$('courseList').querySelectorAll('input:checked')].map((i) => i.value);
  settings = await saveSettings({ selectedCourseIds: ids });
  doSync();
  showTab('home');
});

function renderDiag() {
  const box = $('diag');
  box.textContent = '';
  if (!snapshot || !snapshot.diagnostics) { box.textContent = 'Nothing yet.'; return; }
  const bad = snapshot.diagnostics.filter((d) => !d.ok);
  if (!bad.length) { box.textContent = 'All Blackboard requests succeeded.'; return; }
  box.append(el('div', { text: 'Some data your university does not expose (this is normal for students):' }));
  for (const d of bad.slice(0, 25)) box.append(el('div', { class: 'diagRow bad', text: `• ${d.label}: ${d.error}` }));
}

$('wipe').addEventListener('click', async () => {
  if (!confirm('Delete your settings, synced data and chat history from this browser?')) return;
  await chrome.storage.local.clear();
  settings = {}; snapshot = null; chat = []; news = []; done = new Set();
  showBadge(0);
  showError('');
  $('messages').textContent = '';
  $('chips').hidden = false;
  await loadSettingsUI();
  renderHome(); renderCourseList(); renderDiag(); refreshStatus();
});

// The timed background sync can finish while this window is open: show its results.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.snapshot?.newValue || $('syncBtn').disabled) return;
  snapshot = changes.snapshot.newValue;
  if (changes.news) news = changes.news.newValue || [];
  renderHome(); renderDiag(); refreshStatus();
});

/* ---------- boot ---------- */
(async function init() {
  settings = await getSettings();
  snapshot = await getSnapshot();
  const stored = await chrome.storage.local.get(['chat', 'news', 'done']);
  chat = stored.chat || [];
  news = stored.news || [];
  done = new Set(stored.done || []);
  await loadSettingsUI();
  renderHome(); renderCourseList(); renderDiag(); refreshStatus();

  if (chat.length) {
    $('chips').hidden = true;
    for (const m of chat) addMsg(m.role, m.content, false);
  } else {
    addMsg('assistant',
      settings.origin
        ? 'Hi! Ask me about your announcements, deadlines, homework or chapters.'
        : 'Hi! Open **Settings** to add your Blackboard address, then I can read your courses.', false);
  }
  if (!settings.origin) showTab('settings');

  // Quietly refresh if the data is stale.
  if (settings.origin && (await hasOriginPermission(settings.origin))) {
    const stale = !snapshot || Date.now() - Date.parse(snapshot.fetchedAt) > 30 * 60000;
    if (stale) doSync();
  }
  setInterval(refreshStatus, 60000);
})();
