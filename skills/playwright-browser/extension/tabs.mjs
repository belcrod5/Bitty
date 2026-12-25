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

function idle(tab) {
  return tab.id > 0 &&
    !tab.active && !tab.pinned && !tab.incognito && !tab.audible && !tab.discarded && !tab.frozen &&
    !tab.pendingUrl && tab.status === 'complete';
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

export function validHost(host) {
  return typeof host === 'string' && host.length <= 253 && /^(?:[a-z0-9._-]+|\[[0-9a-f:]+\])$/.test(host);
}

function hostname(tab) {
  return /^https?:\/\//.test(tab.url) ? new URL(tab.url).hostname : null;
}

// A launcher label can match several independent Playwright sessions.
async function review(commandWindow, label, host) {
  const groups = new Map((await chrome.tabGroups.query({})).map(group => [group.id, group]));
  const rows = [];
  for (const tab of await chrome.tabs.query({ windowType: 'normal' })) {
    const group = groups.get(tab.groupId);
    if (tab.incognito || tab.windowId === commandWindow || group?.shared) continue;
    if (tab.groupId !== -1 && group?.windowId !== tab.windowId) throw new Error('Tab groups changed');
    let suffix = '';
    if (host) {
      if (hostname(tab) !== host) continue;
    } else {
      if (!group?.title?.startsWith(label)) continue;
      suffix = group.title.slice(label.length);
      if (suffix && !/^ #[0-9a-f]{24}$/.test(suffix)) continue;
    }
    rows.push({ group: tab.groupId, tab: tab.id, suffix, grey: group?.color === 'grey', idle: idle(tab), host: hostname(tab) });
  }
  return rows;
}

export async function runTask({ action = 'close', session, host, groupId, finished, expires }) {
  const now = Date.now();
  const byHost = action === 'close-host';
  let valid = false;
  if (action === 'list') valid = session === undefined && finished === undefined && host === undefined;
  if (action === 'review') valid = finished === undefined && (host === undefined ?
    typeof session === 'string' && session.trim() : session === undefined && validHost(host));
  if (action === 'close') valid = host === undefined && validTask(session, finished);
  if (byHost) valid = session === undefined && validHost(host) && Number.isSafeInteger(groupId) && groupId >= -1 &&
    Array.isArray(finished) && finished.length && finished.every(id => Number.isSafeInteger(id) && id > 0) &&
    new Set(finished).size === finished.length;
  if (!valid || (!byHost && groupId !== undefined) || !Number.isSafeInteger(expires) || expires <= now || expires > now + 25000) {
    throw new Error('Invalid cleanup request');
  }
  const self = await chrome.tabs.getCurrent();
  if (!self || self.incognito || (await chrome.tabs.query({ windowId: self.windowId })).length !== 1) {
    throw new Error('Expected a dedicated cleanup window');
  }
  if (action === 'list') return inventory(self.windowId);
  if (action === 'review') return review(self.windowId, session, host);

  const candidates = [];
  const groups = groupId === -1 ? [{ id: -1 }] : await chrome.tabGroups.query({ color: 'grey' });
  const matches = group => group.windowId !== self.windowId && group.color === 'grey' && !group.shared &&
    (byHost ? group.id === groupId : group.title === session);
  const membersOf = group => chrome.tabs.query({ groupId: group.id, windowType: 'normal' });
  for (const group of groups) {
    if (groupId !== -1 && !matches(group)) continue;
    const members = await membersOf(group);
    for (const tab of members) {
      if (!idle(tab) || tab.windowId === self.windowId || tab.groupId !== group.id ||
          (group.id !== -1 && tab.windowId !== group.windowId)) continue;
      const site = hostname(tab);
      if (!site || (byHost && (site !== host || !finished.includes(tab.id)))) continue;
      const entry = await inspect(tab.id);
      if (typeof entry?.result === 'string' && (byHost || finished.includes(entry.result))) {
        candidates.push({ group, members, tab, entry });
      }
    }
  }

  let closed = 0;
  for (const { group, members, tab, entry } of candidates) {
    if (candidates.filter(c => c.entry.result === entry.result).length !== 1) continue;
    const check = await inspect(tab.id, entry.documentId);
    if (check?.documentId !== entry.documentId || check.result !== entry.result) continue;
    if (group.id !== -1) {
      const current = await chrome.tabGroups.get(group.id);
      if (!matches(current) || current.windowId !== group.windowId || current.title !== group.title) continue;
    }
    const tabs = await membersOf(group);
    const sameMembers = list => list.length === members.length && list.every((t, i) => t.id === members[i].id);
    if (!sameMembers(tabs)) continue;
    const target = tabs.find(t => t.id === tab.id);
    if (!idle(target) || target.groupId !== group.id || target.windowId !== tab.windowId ||
        target.url !== tab.url || Date.now() >= expires) continue;
    await chrome.tabs.remove(tab.id);
    const remaining = await membersOf(group);
    members.splice(members.indexOf(tab), 1);
    if (!sameMembers(remaining) || await chrome.tabs.get(tab.id).catch(() => null)) throw new Error('Unverified close');
    closed++;
  }
  return { closed };
}
