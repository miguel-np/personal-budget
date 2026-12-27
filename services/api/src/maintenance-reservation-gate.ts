/** Shared within one API boot; an accepted or uncertain request is never released by the API. */
export class MaintenanceReservationGate {
  private holder: symbol | null = null;
  private accepted = false;
  pending(): boolean { return this.holder !== null; }
  begin(): symbol | null {
    if (this.holder !== null) return null;
    this.holder = Symbol('maintenance reservation');
    return this.holder;
  }
  accept(holder: symbol): void {
    if (this.holder !== holder || this.accepted) throw new Error('Invalid maintenance reservation.');
    this.accepted = true;
  }
  finish(holder: symbol): void {
    if (this.holder === holder && !this.accepted) this.holder = null;
  }
}
