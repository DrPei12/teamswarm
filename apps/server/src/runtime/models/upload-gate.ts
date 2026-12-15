export type UploadTier = "none" | "large" | "huge";

export interface UploadGateAcquireResult {
  tier: UploadTier;
  queueWaitMs: number;
  /** Strictly idempotent; call immediately on upstream response headers or fetch error. */
  release: () => void;
}

export const HUGE_COMPRESSED_BYTES = 1024 * 1024; // 1 MiB
export const HUGE_RAW_BYTES = 2 * 1024 * 1024; // 2 MiB
export const LARGE_COMPRESSED_BYTES = 256 * 1024; // 256 KiB
export const LARGE_RAW_BYTES = 512 * 1024; // 512 KiB

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

class Semaphore {
  private active = 0;
  private queue: Waiter[] = [];

  constructor(private readonly limit: () => number) {}

  currentActive(): number {
    return this.active;
  }

  queuedCount(): number {
    return this.queue.length;
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    const cap = Math.max(1, this.limit());
    if (signal?.aborted) {
      return Promise.reject(new Error("Model request cancelled."));
    }
    if (this.active < cap && this.queue.length === 0) {
      this.active++;
      return Promise.resolve(this.makeReleaser());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => {
          this.active++;
          resolve(this.makeReleaser());
        },
        reject,
        signal,
        settled: false,
      };
      if (signal) {
        waiter.onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(new Error("Model request cancelled."));
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  private makeReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.drain();
    };
  }

  private drain() {
    const cap = Math.max(1, this.limit());
    while (this.active < cap && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.settled) continue;
      next.settled = true;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(new Error("Model request cancelled."));
        continue;
      }
      next.resolve();
    }
  }
}

export function classifyUploadTier(rawBytes: number, compressedBytes: number): UploadTier {
  if (compressedBytes >= HUGE_COMPRESSED_BYTES || rawBytes >= HUGE_RAW_BYTES) return "huge";
  if (compressedBytes >= LARGE_COMPRESSED_BYTES || rawBytes >= LARGE_RAW_BYTES) return "large";
  return "none";
}

export function largeConcurrencyForDeviceProfile(
  profile?: "compact" | "standard" | "workstation" | "low" | "balanced" | "high" | null,
): number {
  if (profile === "compact" || profile === "low") return 1;
  if (profile === "workstation" || profile === "high") return 3;
  return 2;
}

/**
 * Two-tier upload-phase concurrency gate (ADR-005 §3.2.2 & Redline #4).
 *
 * - Small payloads bypass completely.
 * - `large` (>= 256 KiB compressed or >= 512 KiB raw): concurrency 1/2/3 by device profile.
 * - `huge` (>= 1 MiB compressed or >= 2 MiB raw): strictly serial (concurrency = 1),
 *   acquiring `huge` BEFORE `large` (acyclic lock order prevents deadlocks).
 * - Callers MUST acquire BEFORE starting connectHeaderTimeoutMs and MUST call `release()`
 *   immediately upon receiving upstream response headers (never hold during SSE streaming).
 */
export class UploadGate {
  private readonly hugeSem = new Semaphore(() => 1);
  private readonly largeSem: Semaphore;

  constructor(private readonly largeLimit: () => number = () => 2) {
    this.largeSem = new Semaphore(this.largeLimit);
  }

  stats() {
    return {
      hugeActive: this.hugeSem.currentActive(),
      hugeQueued: this.hugeSem.queuedCount(),
      largeActive: this.largeSem.currentActive(),
      largeQueued: this.largeSem.queuedCount(),
    };
  }

  async acquire(
    rawBytes: number,
    compressedBytes: number,
    signal?: AbortSignal,
  ): Promise<UploadGateAcquireResult> {
    const tier = classifyUploadTier(rawBytes, compressedBytes);
    if (tier === "none") {
      return { tier, queueWaitMs: 0, release: () => {} };
    }

    const startedAt = Date.now();
    if (tier === "large") {
      const releaseLarge = await this.largeSem.acquire(signal);
      let released = false;
      return {
        tier,
        queueWaitMs: Math.max(0, Date.now() - startedAt),
        release: () => {
          if (released) return;
          released = true;
          releaseLarge();
        },
      };
    }

    // Strict acyclic lock order: huge -> large
    const releaseHuge = await this.hugeSem.acquire(signal);
    let releaseLarge: (() => void) | undefined;
    try {
      releaseLarge = await this.largeSem.acquire(signal);
    } catch (error) {
      releaseHuge();
      throw error;
    }

    let released = false;
    return {
      tier,
      queueWaitMs: Math.max(0, Date.now() - startedAt),
      release: () => {
        if (released) return;
        released = true;
        // Release in reverse order (large -> huge)
        releaseLarge?.();
        releaseHuge();
      },
    };
  }
}
