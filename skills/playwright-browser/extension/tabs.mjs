const documentId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}@\d{13}(?:\.\d+)?$/;
export function validTask(session, finished) {
  return typeof session === 'string' && session.trim() && !session.startsWith('-') &&
    Array.isArray(finished) && finished.length > 0 && finished.every(id => typeof id === 'string' && documentId.test(id));
}

// Serialized for both Playwright and chrome.scripting. Never return a URL or form value.
export function documentIdentity(checkEdits) {
  if (window.length || !navigation.currentEntry?.id) return null;
  const id = navigation.currentEntry.id + '@' + performance.timeOrigin;
  if (!checkEdits) return id;
  if (document.readyState !== 'complete' || document.querySelector('[contenteditable], [role="textbox"]')) return null;
  for (const field of document.querySelectorAll('input, textarea, option')) {
    if (field.value !== field.defaultValue && field.matches('textarea, input:not([type=checkbox],[type=radio])')) return null;
    if (field.checked !== field.defaultChecked || field.selected !== field.defaultSelected) return null;
  }
  return id;
}

function eligible(tab, group) {
  return tab.id > 0 && tab.groupId === group.id && tab.windowId === group.windowId &&
    !tab.active && !tab.pinned && !tab.incognito && !tab.audible && !tab.discarded && !tab.frozen &&
    !tab.pendingUrl && tab.status === 'complete' && /^https?:\/\//.test(tab.url);
}

async function inspect(tabId, documentId) {
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
  const [entry] = await chrome.scripting.executeScript({
    target, world: 'ISOLATED', func: documentIdentity, args: [Boolean(documentId)],
  }).catch(() => []);
  return entry?.frameId === 0 && entry.documentId ? entry : null;
}

async function inventory(commandWindow) {
  const [tabs, groups] = await Promise.all([chrome.tabs.query({ windowType: 'normal' }), chrome.tabGroups.query({})]);
  const windows = new Set();
  const byId = new Map(groups.map(({ windowId, id, collapsed }) => [id, { windowId, id, collapsed, count: 0 }]));
  let total = 0, ungrouped = 0;
  for (const tab of tabs) {
    if (tab.incognito || tab.windowId === commandWindow) continue;
    windows.add(tab.windowId);
    total++;
    if (tab.groupId === -1) {
      ungrouped++;
      continue;
    }
    const group = byId.get(tab.groupId);
    if (group?.windowId !== tab.windowId) throw new Error('Tab groups changed');
    group.count++;
  }
  return { windows: windows.size, total, ungrouped, groups: [...byId.values()].filter(group => group.count) };
}

export async function runTask({ action = 'close', session, finished, expires }) {
  const now = Date.now();
  const valid = action === 'list' ? session === undefined && finished === undefined :
    action === 'close' && validTask(session, finished);
  if (!valid || !Number.isSafeInteger(expires) || expires <= now || expires > now + 25000) {
    throw new Error('Invalid cleanup request');
  }
  const self = await chrome.tabs.getCurrent();
  if (!self || self.incognito || (await chrome.tabs.query({ windowId: self.windowId })).length !== 1) {
    throw new Error('Expected a dedicated cleanup window');
  }
  if (action === 'list') return inventory(self.windowId);

  const matches = group => group.windowId !== self.windowId && group.title === session && group.color === 'grey' && !group.shared;
  const groups = await chrome.tabGroups.query({ title: session, color: 'grey' });
  const candidates = [];
  for (const group of groups.filter(matches)) {
    const members = await chrome.tabs.query({ groupId: group.id });
    for (const tab of members) {
      if (!eligible(tab, group)) continue;
      const entry = await inspect(tab.id);
      if (typeof entry?.result === 'string' && finished.includes(entry.result)) candidates.push({ group, members, tab, entry });
    }
  }

  let closed = 0;
  for (const { group, members, tab, entry } of candidates) {
    if (candidates.filter(c => c.entry.result === entry.result).length !== 1) continue;
    const check = await inspect(tab.id, entry.documentId);
    if (check?.documentId !== entry.documentId || check.result !== entry.result) continue;
    const [current, tabs] = await Promise.all([chrome.tabGroups.get(group.id), chrome.tabs.query({ groupId: group.id })]);
    if (!matches(current) || current.windowId !== group.windowId) continue;
    const sameMembers = list => list.length === members.length && list.every((t, i) => t.id === members[i].id);
    if (!sameMembers(tabs)) continue;
    const target = tabs.find(t => t.id === tab.id);
    if (!eligible(target, current) || target.url !== tab.url || Date.now() >= expires) continue;
    await chrome.tabs.remove(tab.id);
    const remaining = await chrome.tabs.query({ groupId: group.id });
    members.splice(members.indexOf(tab), 1);
    if (!sameMembers(remaining) || await chrome.tabs.get(tab.id).catch(() => null)) throw new Error('Unverified close');
    closed++;
  }
  return { closed };
}
