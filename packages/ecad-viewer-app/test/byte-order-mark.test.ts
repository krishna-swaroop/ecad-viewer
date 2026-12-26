import { expect } from "@esm-bundle/chai";

import { Project } from "../src/kicanvas/project";
import { WorkerPool } from "../src/kicanvas/worker_pool";

suite("a file with a byte order mark", () => {
    test("reaches the parser without it", async () => {
        // The worker script is not served here, so stand in for the pool.
        const seen: string[] = [];
        const parse = async (content: string) => {
            seen.push(content);
            throw new Error("not parsed");
        };
        const { run } = WorkerPool.prototype;
        WorkerPool.prototype.run = ((job: (worker: unknown) => unknown) =>
            job({ parse_board: parse, parse_schematic: parse })) as typeof run;
        try {
            const project = new Project();
            for (const filename of ["a.kicad_pcb", "a.kicad_sch"]) {
                await project
                    ._load_blob({ filename, content: "\uFEFF(kicad)" })
                    .catch(() => undefined);
            }
        } finally {
            WorkerPool.prototype.run = run;
        }
        expect(seen).to.deep.equal(["(kicad)", "(kicad)"]);
    });
});
