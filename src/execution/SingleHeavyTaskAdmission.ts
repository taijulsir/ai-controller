import type { HeavyTaskAdmission } from "./ApprovedCommandBroker";

/** Conservative admission gate: no more than one heavy command/build may run at once. */
export class SingleHeavyTaskAdmission implements HeavyTaskAdmission {
  private busy = false;

  async admit<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error("A heavy build or test is already active.");
    this.busy = true;
    try { return await operation(); }
    finally { this.busy = false; }
  }
}
