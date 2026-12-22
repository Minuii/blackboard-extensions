// sync.js — shared by the side panel (manual sync) and the background worker (timed sync).
import { collectAll } from './bb.js';
import { allAnnouncements } from './ai.js';

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || {};
}

export async function saveSettings(patch) {
  const s = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: s });
  return s;
}

export async function getSnapshot() {
  const { snapshot } = await chrome.storage.local.get('snapshot');
  return snapshot || null;
}

export async function hasOriginPermission(origin) {
  return chrome.permissions.contains({ origins: [origin + '/*'] });
}

const LABELS = { file: 'File', assignment: 'Assignment', 'asmt-test-link': 'Test' };

// What appeared on Blackboard since the previous sync. Anything the previous sync could not read
// (new course, blocked folder, failed request) is skipped, or its whole history would look new.
export function findNew(prev, snap) {
  if (!prev || prev.origin !== snap.origin) return [];
  const failed = new Set((prev.diagnostics || []).filter((d) => !d.ok).map((d) => d.label));
  const before = new Map(prev.courses.map((c) => [c.id, c]));
  const oldAnn = new Set(allAnnouncements(prev).map((a) => a.id));
  const out = [];
  const addAnn = (rows, course, url) => {
    for (const a of rows || []) if (!oldAnn.has(a.id)) out.push({ id: a.id, label: 'Announcement', title: a.title, course, url, at: snap.fetchedAt });
  };
  if (!failed.has('system announcements')) addAnn(snap.systemAnnouncements, 'University-wide', snap.origin);
  for (const c of snap.courses) {
    const old = before.get(c.id);
    if (!old) continue;
    if (!failed.has(`announcements ${c.id}`)) addAnn(c.announcements, c.name, c.url);
    // ponytail: courses at bb.js's 400-item cap are skipped, since which 400 get read varies between syncs
    if (failed.has(`contents ${c.id}/root`) || (old.contents || []).length >= 400) continue;
    const oldIds = new Set((old.contents || []).map((i) => i.id));
    const parent = new Map(c.contents.map((i) => [i.id, i.parentId]));
    const wasUnreadable = (i) => {
      for (let p = i.parentId; p; p = parent.get(p)) if (failed.has(`contents ${c.id}/${p}`)) return true;
      return false;
    };
    for (const i of c.contents) {
      if (/folder|lesson/.test(i.kind) || oldIds.has(i.id) || wasUnreadable(i)) continue;
      // Ultra stores a page's text in a child item with this internal name; show the page's own title.
      const title = i.title === 'ultraDocumentBody' ? i.path.split(' > ').at(-2) || i.title : i.title;
      out.push({ id: i.id, label: LABELS[i.kind] || 'Material', title, course: c.name, url: c.url, at: snap.fetchedAt });
    }
  }
  return out;
}

// Unread count on the toolbar icon.
export async function showBadge(n) {
  await chrome.action.setBadgeBackgroundColor({ color: '#1f6b52' });
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
}

export async function runSync(onProgress) {
  const s = await getSettings();
  if (!s.origin) throw new Error('Set your Blackboard address in Settings first.');
  if (!(await hasOriginPermission(s.origin))) {
    throw new Error('The extension has no permission for ' + s.origin + '. Open Settings and press "Save & allow access".');
  }
  const prev = await getSnapshot();
  const snap = await collectAll(s.origin, s.selectedCourseIds, onProgress);
  const fresh = findNew(prev, snap);
  const { news: unread = [] } = await chrome.storage.local.get('news');
  const news = [...new Map([...unread, ...fresh].map((n) => [`${n.label}|${n.id}`, n])).values()].slice(-100);
  await chrome.storage.local.set({ snapshot: snap, news });
  await showBadge(news.length);
  return { snap, fresh };
}
