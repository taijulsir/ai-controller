import { describe, expect, it } from "vitest";
import { ProjectLock } from "../ProjectLock";

describe("ProjectLock", () => {
  it("allows concurrent readers but serializes writers", async () => {
    const lock = new ProjectLock();
    const releaseReader = await lock.acquire("project", "read");
    let writerAcquired = false;
    const writerPromise = lock.acquire("project", "write").then((release) => { writerAcquired = true; return release; });
    await Promise.resolve();
    expect(writerAcquired).toBe(false);
    releaseReader();
    const releaseWriter = await writerPromise;
    expect(writerAcquired).toBe(true);
    releaseWriter();
    const releaseReadAgain = await lock.acquire("project", "read");
    releaseReadAgain();
  });

  it("does not let a queued reader jump ahead of a writer and supports cancellation", async () => {
    const lock = new ProjectLock();
    const releaseReader = await lock.acquire("project", "read");
    const writer = lock.acquire("project", "write");
    const reader = lock.acquire("project", "read");
    const abort = new AbortController();
    const cancelled = lock.acquire("project", "write", abort.signal);
    abort.abort();
    await expect(cancelled).rejects.toThrow(/cancelled/);
    releaseReader();
    const releaseWriter = await writer;
    releaseWriter();
    const releaseReader2 = await reader;
    releaseReader2();
  });
});
