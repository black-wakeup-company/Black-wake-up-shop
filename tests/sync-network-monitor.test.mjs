import test from 'node:test';
import assert from 'node:assert/strict';
import { startSyncNetworkMonitor } from '../src/services/syncNetworkMonitor.ts';

class Target {
  listeners = new Map();
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  count(type) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

test('triggers once on startup and again when the device reconnects', async () => {
  const windowTarget = new Target();
  const documentTarget = new Target();
  let online = true;
  let visible = true;
  let calls = 0;
  const stop = startSyncNetworkMonitor(() => { calls += 1; }, {
    get online() { return online; },
    get visible() { return visible; },
    windowTarget,
    documentTarget
  });

  await flush();
  assert.equal(calls, 1);
  windowTarget.emit('boutiquepro:sync-requested');
  await flush();
  assert.equal(calls, 2);
  online = false;
  windowTarget.emit('online');
  await flush();
  assert.equal(calls, 2);
  online = true;
  windowTarget.emit('online');
  await flush();
  assert.equal(calls, 3);
  stop();
  assert.equal(windowTarget.count('online'), 0);
  assert.equal(windowTarget.count('boutiquepro:sync-requested'), 0);
  assert.equal(documentTarget.count('visibilitychange'), 0);
});

test('waits until the app is visible before triggering', async () => {
  const windowTarget = new Target();
  const documentTarget = new Target();
  let visible = false;
  let calls = 0;
  const stop = startSyncNetworkMonitor(() => { calls += 1; }, {
    online: true,
    get visible() { return visible; },
    windowTarget,
    documentTarget
  });

  await flush();
  assert.equal(calls, 0);
  visible = true;
  documentTarget.emit('visibilitychange');
  await flush();
  assert.equal(calls, 1);
  stop();
});

test('coalesces repeated triggers while a sync run is active', async () => {
  const windowTarget = new Target();
  const documentTarget = new Target();
  let release;
  let signalSecondRun;
  const gate = new Promise(resolve => { release = resolve; });
  const secondRunStarted = new Promise(resolve => { signalSecondRun = resolve; });
  let calls = 0;
  const stop = startSyncNetworkMonitor(async () => {
    calls += 1;
    if (calls === 1) await gate;
    if (calls === 2) signalSecondRun();
  }, { online: true, visible: true, windowTarget, documentTarget });

  await flush();
  windowTarget.emit('online');
  documentTarget.emit('visibilitychange');
  assert.equal(calls, 1);
  release();
  await secondRunStarted;
  assert.equal(calls, 2);
  stop();
});
