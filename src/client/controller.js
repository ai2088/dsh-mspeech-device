const POLL_INTERVAL_MS = 2000;

function messageOf(error, fallback) {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && typeof error.message === 'string' && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

/**
 * One shared state source for the sidebar panel and the settings section.
 * The panel is a plain derived cache: the Host's DeviceService remains the
 * authority for connected devices, writes and lifecycle state.
 */
export class DeviceUiController {
  state = { loading: true, data: null, transportError: null, busy: null };
  listeners = new Set();
  timer = null;
  inflight = null;
  disposed = false;
  busy = false;

  constructor(api) {
    this.api = api;
  }

  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.state;

  publish = (patch) => {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  };

  start() {
    if (this.timer !== null || this.disposed) return;
    void this.refresh();
    this.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!this.busy) void this.refresh();
    }, POLL_INTERVAL_MS);
  }

  async refresh() {
    if (this.disposed) return;
    if (this.inflight !== null) return this.inflight;
    this.inflight = (async () => {
      try {
        const result = await this.api.state();
        if (this.disposed) return;
        if (!result?.ok) throw new Error(result?.error?.message ?? 'state call failed');
        this.publish({ data: result.value, loading: false, transportError: null });
      } catch (error) {
        if (!this.disposed) {
          this.publish({ loading: false, transportError: messageOf(error, 'state call failed') });
        }
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  /**
   * Invoke one UI action.  The Host returns {ok, action, error}; both the RPC
   * envelope and that business result are checked before suggesting success.
   */
  async invoke(request) {
    if (this.disposed || this.busy) {
      return { ok: false, error: messageOf(undefined, 'busy') };
    }
    this.busy = true;
    this.publish({ busy: request.action });
    try {
      const result = await this.api.invoke(request);
      if (!result?.ok) throw new Error(result?.error?.message ?? 'invoke call failed');
      const value = result.value;
      if (value?.ok !== true) throw new Error(value?.error?.message ?? 'device operation failed');
      await this.refresh();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: messageOf(error, 'device operation failed') };
    } finally {
      this.busy = false;
      if (!this.disposed) this.publish({ busy: null });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }
}
