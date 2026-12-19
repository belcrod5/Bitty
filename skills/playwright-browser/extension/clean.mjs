import { closeById } from './tabs.mjs';

const request = /^#([1-9]\d{0,4})\/([a-f0-9]{48})$/.exec(location.hash);
if (request && !window.opener && window === window.top) {
  const endpoint = 'http://127.0.0.1:' + request[1] + '/' + request[2];
  history.replaceState(null, '', 'clean.html');
  const options = { method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(25000) };
  try {
    const task = await fetch(endpoint + '/task', options);
    if (task.ok) {
      const closed = await closeById(await task.json()).catch(() => null);
      await fetch(endpoint + '/result', { ...options, body: JSON.stringify({ closed }) });
    }
  } catch {
    // A missed reply is unverified. Never repeat a close or expose browser details.
  } finally {
    window.close();
  }
}
