import type { ZoneOutline } from "../kicad/zone-outline";
import type { CullRange } from "../graphics/webgl/cull";
import * as Comlink from "comlink";
import type { ChunkResult, ParseResult } from "./parser.worker";

type ParserAPI = {
    set_perf_log(enabled: boolean): Promise<void> | void;
    parse_board(content: string): Promise<ParseResult>;
    parse_board_chunk(
        content: string,
        first: boolean,
    ): Promise<ChunkResult | null>;
    prepare_fills(rings: Float64Array[]): Promise<
        {
            triangles: Float32Array;
            ranges?: CullRange[];
            outline: ZoneOutline;
        }[]
    >;
    parse_schematic(content: string): Promise<ParseResult>;
};

export class WorkerPool {
    private workerHandles: Worker[] = [];
    private workers: Comlink.Remote<ParserAPI>[] = [];
    private idle: Comlink.Remote<ParserAPI>[] = [];
    private queue: (() => void)[] = [];
    private disposed = false;
    private readonly maxWorkers: number;

    /** Maximum number of workers in the pool. */
    get size(): number {
        return this.maxWorkers;
    }

    constructor(workerCount: number) {
        this.maxWorkers = Math.max(1, workerCount);
    }

    private spawnWorker(): Comlink.Remote<ParserAPI> {
        const worker = new Worker(
            new URL("./parser.worker.js", import.meta.url),
            { type: "module" },
        );
        const wrapped = Comlink.wrap<ParserAPI>(worker);
        this.workerHandles.push(worker);
        this.workers.push(wrapped);
        return wrapped;
    }

    async run<T>(
        job: (worker: Comlink.Remote<ParserAPI>) => Promise<T>,
    ): Promise<T> {
        if (this.disposed) throw new Error("Parser worker pool is disposed");
        let worker = this.idle.pop();
        if (!worker) {
            if (this.workers.length < this.maxWorkers) {
                worker = this.spawnWorker();
            } else {
                await new Promise<void>((resolve) => {
                    this.queue.push(resolve);
                });
                if (this.disposed)
                    throw new Error("Parser worker pool is disposed");
                worker = this.idle.pop()!;
            }
        }

        try {
            return await job(worker);
        } finally {
            if (!this.disposed) {
                this.idle.push(worker);
                if (this.queue.length) {
                    this.queue.shift()!();
                }
            }
        }
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const worker of this.workers) {
            worker[Comlink.releaseProxy]();
        }
        for (const worker of this.workerHandles) worker.terminate();
        this.workerHandles.length = 0;
        this.workers.length = 0;
        this.idle.length = 0;
        this.queue.splice(0).forEach((resolve) => resolve());
    }
}
