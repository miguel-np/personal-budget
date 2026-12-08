/**
 * Process-local, fail-fast admission control for the HTTP API.
 *
 * The controller deliberately has no waiting queue: requests either reserve a
 * slot immediately or are rejected by the caller. A lease is idempotent so
 * multiple Fastify lifecycle events can safely converge on the same release.
 */
export class RequestAdmissionController {
  private inFlight = 0;

  public constructor(public readonly maxInFlight: number) {
    if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 128) {
      throw new RangeError('maxInFlight must be an integer between 1 and 128.');
    }
  }

  public get inFlightCount(): number {
    return this.inFlight;
  }

  public tryAcquire(): (() => void) | null {
    if (this.inFlight >= this.maxInFlight) return null;

    this.inFlight += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      if (this.inFlight < 1) {
        throw new Error('Request admission lease invariant violated.');
      }
      this.inFlight -= 1;
    };
  }
}
