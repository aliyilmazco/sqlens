import { QueryTimeoutError, ResultTooLargeError } from "./errors";

/** A few rows can hold gigabytes (LONGTEXT, repeat()), far more than a preview can show. */
const MAX_RECEIVED_BYTES = 32 * 1024 * 1024;
const RECEIVED_CHECK_MS = 20;

/**
 * One limit for everything a connection does, from connect to disconnect: the
 * time it takes and the bytes it receives. Work passed to `run` settles at the
 * latest when the limit is reached, even when the driver never answers;
 * `onExpire` has to release the socket.
 */
export class Deadline {
  expired = false;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly sizeCheck: ReturnType<typeof setInterval> | undefined;
  private readonly expiry: Promise<never>;

  constructor(timeoutMs: number, onExpire: () => void, receivedBytes?: () => number) {
    let reject: (error: Error) => void = () => undefined;
    this.expiry = new Promise<never>((_, rejectExpiry) => {
      reject = rejectExpiry;
    });
    // The time may run out while nothing is waiting for it.
    this.expiry.catch(() => undefined);
    const expire = (reason: Error) => {
      this.expired = true;
      this.clear();
      reject(reason);
      onExpire();
    };
    this.timer = setTimeout(() => expire(new QueryTimeoutError(timeoutMs)), timeoutMs);
    if (receivedBytes) {
      this.sizeCheck = setInterval(() => {
        if (receivedBytes() > MAX_RECEIVED_BYTES) {
          expire(new ResultTooLargeError(MAX_RECEIVED_BYTES));
        }
      }, RECEIVED_CHECK_MS);
    }
  }

  run<T>(work: Promise<T>): Promise<T> {
    return Promise.race([work, this.expiry]);
  }

  clear(): void {
    clearTimeout(this.timer);
    clearInterval(this.sizeCheck);
  }
}

/** Waits for `work` for at most `ms`; errors and a late end are ignored. */
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work.then(() => undefined, () => undefined), limit]);
  clearTimeout(timer);
}
