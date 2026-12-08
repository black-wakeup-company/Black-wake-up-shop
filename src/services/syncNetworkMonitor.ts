const SYNC_REQUEST_EVENT = 'boutiquepro:sync-requested';

/** Requests immediate delivery of newly queued local mutations. */
export const requestSyncNow = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SYNC_REQUEST_EVENT));
};

export interface SyncMonitorTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface SyncMonitorEnvironment {
  online: boolean;
  visible: boolean;
  windowTarget: SyncMonitorTarget;
  documentTarget: SyncMonitorTarget;
}

/**
 * Re-triggers the sync coordinator when connectivity returns or the app becomes
 * visible again. The coordinator remains responsible for auth, tenant checks,
 * locking, retry deadlines and idempotent writes.
 */
export const startSyncNetworkMonitor = (
  synchronize: () => void | Promise<unknown>,
  environment: SyncMonitorEnvironment
): (() => void) => {
  let stopped = false;
  let running = false;
  let rerunRequested = false;

  const trigger = () => {
    if (stopped || !environment.online || !environment.visible) return;
    if (running) {
      rerunRequested = true;
      return;
    }

    running = true;
    void Promise.resolve()
      .then(() => synchronize())
      .catch(() => {
        // The coordinator/outbox owns error reporting and retry persistence.
      })
      .finally(() => {
        running = false;
        if (rerunRequested && !stopped) {
          rerunRequested = false;
          trigger();
        }
      });
  };

  const onOnline = () => trigger();
  const onVisibilityChange = () => trigger();

  environment.windowTarget.addEventListener('online', onOnline);
  environment.documentTarget.addEventListener('visibilitychange', onVisibilityChange);
  environment.windowTarget.addEventListener(SYNC_REQUEST_EVENT, trigger);
  trigger();

  return () => {
    stopped = true;
    rerunRequested = false;
    environment.windowTarget.removeEventListener('online', onOnline);
    environment.documentTarget.removeEventListener('visibilitychange', onVisibilityChange);
    environment.windowTarget.removeEventListener(SYNC_REQUEST_EVENT, trigger);
  };
};
