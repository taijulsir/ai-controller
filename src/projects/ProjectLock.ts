import type { ProjectLock as ProjectLockContract, Identifier } from "../api/contracts";

type Mode = "read" | "write";
interface Waiter {
  mode: Mode;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}
interface State {
  readers: number;
  writer: boolean;
  queue: Waiter[];
}

/** Fair per-project read/write lock; queued writers are not starved by new readers. */
export class ProjectLock implements ProjectLockContract {
  private readonly states = new Map<Identifier, State>();

  acquire(projectId: Identifier, mode: Mode, signal?: AbortSignal): Promise<() => void> {
    if (!projectId) return Promise.reject(new Error("Project id is required for a project lock."));
    if (signal?.aborted) return Promise.reject(new Error("Project lock acquisition was cancelled."));
    const state = this.states.get(projectId) ?? { readers: 0, writer: false, queue: [] };
    this.states.set(projectId, state);
    if (state.queue.length === 0 && !state.writer && (mode === "read" || state.readers === 0)) {
      return Promise.resolve(this.grant(projectId, state, mode));
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { mode, resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          const index = state.queue.indexOf(waiter);
          if (index < 0) return;
          state.queue.splice(index, 1);
          reject(new Error("Project lock acquisition was cancelled."));
          this.drain(projectId, state);
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      state.queue.push(waiter);
    });
  }

  private grant(projectId: Identifier, state: State, mode: Mode): () => void {
    if (mode === "write") state.writer = true;
    else state.readers++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (mode === "write") state.writer = false;
      else state.readers--;
      this.drain(projectId, state);
    };
  }

  private drain(projectId: Identifier, state: State): void {
    if (state.writer || state.readers > 0 && state.queue[0]?.mode === "write") return;
    const first = state.queue[0];
    if (!first) {
      if (state.readers === 0) this.states.delete(projectId);
      return;
    }
    if (first.mode === "write") {
      if (state.readers !== 0) return;
      state.queue.shift();
      if (first.onAbort) first.signal?.removeEventListener("abort", first.onAbort);
      first.resolve(this.grant(projectId, state, "write"));
      return;
    }
    while (state.queue[0]?.mode === "read" && !state.writer) {
      const waiter = state.queue.shift()!;
      if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      waiter.resolve(this.grant(projectId, state, "read"));
    }
  }
}

/** Default process-wide lock shared by legacy Claude workflows and V2 services. */
export const sharedProjectLock = new ProjectLock();
