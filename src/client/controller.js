const POLL_INTERVAL_MS = 2000;

function messageOf(error, fallback) {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && typeof error.message === 'string' && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

function newLeaseId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `ui-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * One shared state source for the sidebar panel and the settings section.
 * The Host's DeviceService remains the authority for devices, writes and
 * lifecycle. This controller only polls while at least one device view calls
 * activate(); when the last view leaves, it calls leave() and the Host closes
 * the native manager handle.
 */
export class DeviceUiController {
  state = { loading: true, data: null, transportError: null, busy: null };
  listeners = new Set();
  timer = null;
  inflight = null;
  entering = null;
  enteringLeaseId = null;
  activeCount = 0;
  epoch = 0;
  hasLease = false;
  disposed = false;
  busy = false;

  constructor(api) {
    this.api = api;
    this.leaseId = newLeaseId();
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

  /** A rendered, visible device view enters. Overlaps are reference-counted. */
  activate() {
    if (this.disposed) return;
    this.activeCount += 1;
    if (this.activeCount !== 1) return;

    this.epoch += 1;
    this.leaseId = newLeaseId();
    this.hasLease = false;
    this.entering = null;
    this.enteringLeaseId = null;
    this.startTimer();
    void this.ensureLease();
  }

  /** The last visible device view left: stop polling and release the Host lease. */
  deactivate() {
    if (this.activeCount === 0) return;
    this.activeCount -= 1;
    if (this.activeCount !== 0) return;

    const leaseId = this.leaseId;
    this.epoch += 1;
    this.hasLease = false;
    this.entering = null;
    this.enteringLeaseId = null;
    this.stopTimer();
    void this.leave(leaseId);
  }

  startTimer() {
    if (this.timer !== null || this.disposed) return;
    this.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (this.busy) return;
      if (this.hasLease) void this.refresh();
      else void this.ensureLease();
    }, POLL_INTERVAL_MS);
  }

  stopTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  async leave(leaseId) {
    try {
      await this.api.leave(leaseId);
    } catch {
      // The Host also expires unrefreshed UI leases with a short TTL.
    }
  }

  /**
   * enter() both acquires the native manager handle and returns the first
   * state. The Host lease is renewed by state() on each poll.
   */
  async ensureLease() {
    if (this.disposed || this.activeCount === 0) return undefined;
    if (this.entering !== null && this.enteringLeaseId === this.leaseId) return this.entering;

    const epoch = this.epoch;
    const leaseId = this.leaseId;
    const attempt = (async () => {
      try {
        // Ensure even a synchronous API error reaches catch/finally asynchronously,
        // after the `attempt` closure has been assigned below.
        const result = await Promise.resolve().then(() => this.api.enter(leaseId));
        if (this.disposed || epoch !== this.epoch || leaseId !== this.leaseId || this.activeCount === 0) {
          await this.leave(leaseId);
          return;
        }
        if (!result?.ok) throw new Error(result?.error?.message ?? 'enter call failed');
        this.hasLease = true;
        this.publish({ data: result.value, loading: false, transportError: null });
      } catch (error) {
        if (!this.disposed && epoch === this.epoch && leaseId === this.leaseId && this.activeCount > 0) {
          this.hasLease = false;
          this.publish({ loading: false, transportError: messageOf(error, 'enter call failed') });
        }
      } finally {
        if (this.entering === attempt) {
          this.entering = null;
          this.enteringLeaseId = null;
        }
      }
    })();
    this.entering = attempt;
    this.enteringLeaseId = leaseId;
    return attempt;
  }

  async refresh() {
    if (this.disposed || this.activeCount === 0 || !this.hasLease) return undefined;
    if (this.inflight !== null) return this.inflight;

    const epoch = this.epoch;
    const leaseId = this.leaseId;
    this.inflight = (async () => {
      try {
        const result = await this.api.state(leaseId);
        if (this.disposed || epoch !== this.epoch || leaseId !== this.leaseId) return;
        if (!result?.ok) throw new Error(result?.error?.message ?? 'state call failed');
        if (result.value?.leaseActive === false) {
          this.hasLease = false;
          if (this.activeCount > 0) void this.ensureLease();
          return;
        }
        this.publish({ data: result.value, loading: false, transportError: null });
      } catch (error) {
        if (!this.disposed && epoch === this.epoch && leaseId === this.leaseId) {
          this.publish({ loading: false, transportError: messageOf(error, 'state call failed') });
        }
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  /**
   * Invoke one immediate UI action. The Host returns {ok, action, error}; both
   * the RPC envelope and that business result are checked before suggesting
   * success.
   */
  async invoke(request) {
    if (this.disposed || this.busy) return { ok: false, error: 'busy' };
    if (this.activeCount === 0) return { ok: false, error: 'inactive' };
    this.busy = true;
    this.publish({ busy: request.action });
    const epoch = this.epoch;
    try {
      const result = await this.api.invoke(this.leaseId, request);
      if (!result?.ok) throw new Error(result?.error?.message ?? 'invoke call failed');
      const value = result.value;
      if (value?.ok !== true) throw new Error(value?.error?.message ?? 'device operation failed');
      if (epoch === this.epoch) await this.refresh();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: messageOf(error, 'device operation failed') };
    } finally {
      this.busy = false;
      if (!this.disposed) this.publish({ busy: null });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.activeCount = 0;
    this.epoch += 1;
    this.hasLease = false;
    this.entering = null;
    this.enteringLeaseId = null;
    this.stopTimer();
    void this.leave(this.leaseId);
    this.listeners.clear();
  }
}
