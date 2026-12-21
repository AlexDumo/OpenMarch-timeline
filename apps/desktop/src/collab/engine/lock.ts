/**
 * The session lock (ADR 0026 §5.1): one async mutex, first come first served. Not re-entrant:
 * a task that waits on the lock from inside the lock waits forever.
 */
export class SessionLock {
    private tail: Promise<void> = Promise.resolve();
    private depth = 0;

    /** Whether a task holds the lock now */
    get held(): boolean {
        return this.depth > 0;
    }

    run<T>(task: () => Promise<T>): Promise<T> {
        const run = this.tail.then(async () => {
            this.depth++;
            try {
                return await task();
            } finally {
                this.depth--;
            }
        });
        this.tail = run.then(
            () => undefined,
            () => undefined,
        );
        return run;
    }
}
