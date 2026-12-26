/** A cached parse, and what it was made from. */
interface Entry {
    filename: string;
    content: string;
    promise: Promise<unknown>;
    /** Kept once parsed, rather than only while in flight. */
    kept: boolean;
}

/**
 * Parse de-duplication and result cache, budgeted by source size.
 *
 * Entries are found by comparing the source itself, which costs nothing next
 * to a hash of it: texts of different lengths differ at once, and the host
 * mostly passes the very same string again.
 *
 * A cached result is a parsed pod, kept after the document model has been
 * built from it, so it costs memory roughly in proportion to its file: on
 * EDA-04903 (56.8 MB) one entry held 83 MB of heap after load. Entries are
 * therefore evicted oldest-first (least recently used) once the cache holds
 * more than `max_entries` or more than `max_length` characters of source, and
 * an entry larger than the whole budget is kept only while it is in flight:
 * concurrent loads of that file still share one parse, but once it settles
 * it is dropped instead of being held for the rest of the page's life. Such
 * an entry does not count against the budget, so it never pushes smaller,
 * kept entries out. A failed parse is forgotten.
 */
export class ParseCache {
    /** Least recently used first. */
    #entries: Entry[] = [];
    hits = 0;
    misses = 0;

    constructor(
        readonly max_entries: number,
        readonly max_length: number,
    ) {}

    /** Number of entries held, in flight or settled. */
    get size(): number {
        return this.#entries.length;
    }

    /** Source characters counted against the budget. */
    get length(): number {
        return this.#entries.reduce(
            (sum, { kept, content }) => sum + (kept ? content.length : 0),
            0,
        );
    }

    has(filename: string, content: string): boolean {
        return this.#entries.some(
            (e) => e.filename === filename && e.content === content,
        );
    }

    /**
     * The cached promise for this source, or the result of `run()`, cached.
     * The entry is in place before this returns, so a second call in the same
     * task shares it.
     */
    get_or_run<T>(
        filename: string,
        content: string,
        run: () => Promise<T>,
    ): Promise<T> {
        const at = this.#entries.findIndex(
            (e) => e.filename === filename && e.content === content,
        );
        if (at >= 0) {
            this.hits += 1;
            const [entry] = this.#entries.splice(at, 1);
            this.#entries.push(entry!);
            return entry!.promise as Promise<T>;
        }
        this.misses += 1;

        const promise = run();
        const kept = content.length <= this.max_length;
        const entry = { filename, content, promise, kept };
        this.#entries.push(entry);

        const forget = () => {
            const at = this.#entries.indexOf(entry);
            if (at >= 0) this.#entries.splice(at, 1);
        };
        promise.then(() => {
            if (!kept) forget();
        }, forget);
        this.#evict();
        return promise;
    }

    #evict() {
        while (
            this.#entries.length > this.max_entries ||
            this.length > this.max_length
        ) {
            this.#entries.shift();
        }
    }
}
