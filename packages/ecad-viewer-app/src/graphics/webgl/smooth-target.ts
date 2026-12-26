/**
 * A multisampled copy of the canvas, for frames that stay on screen.
 *
 * The canvas itself has one sample per pixel. Shading every sample of a dense
 * board takes about twice as long, which is worth it for a still picture and
 * not for one of the many a moving camera shows. WebGL fixes a canvas's sample
 * count for good, so the choice is made by where a frame is drawn.
 */

import type { IDisposable } from "../../base/disposable";

const SAMPLES = 4;

export class SmoothTarget implements IDisposable {
    #width = 0;
    #height = 0;
    /** What a frame is drawn into. */
    #samples?: Surface;
    /**
     * Samples can only be averaged into a buffer of their own format, and a
     * canvas's is the browser's choice: they pass through this one.
     */
    #resolved?: Surface;

    constructor(private readonly gl: WebGL2RenderingContext) {}

    dispose() {
        this.#samples?.dispose();
        this.#resolved?.dispose();
        this.#samples = this.#resolved = undefined;
        this.#width = this.#height = 0;
    }

    /**
     * Draw into this target from now on, not into the canvas. False when the
     * GPU has no room for it, or there is nothing to draw into yet; the canvas
     * is then still the one drawn into.
     */
    bind(width: number, height: number): boolean {
        const { gl } = this;
        if (!width || !height) return false;
        if (width > this.#width || height > this.#height) {
            // An inset may be larger than the canvas in one direction only.
            const w = Math.max(width, this.#width);
            const h = Math.max(height, this.#height);
            this.dispose();
            const samples = Math.min(SAMPLES, gl.getParameter(gl.MAX_SAMPLES));
            this.#samples = new Surface(gl, w, h, samples, true);
            this.#resolved = new Surface(gl, w, h, 0, false);
            if (!this.#samples.complete || !this.#resolved.complete) {
                this.dispose();
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                return false;
            }
            this.#width = w;
            this.#height = h;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#samples!.framebuffer);
        return true;
    }

    /** Put the frame on the canvas, and draw into the canvas again. */
    resolve(width: number, height: number) {
        const { gl } = this;
        const copy = (from: WebGLFramebuffer, to: WebGLFramebuffer | null) => {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
            gl.blitFramebuffer(
                0,
                0,
                width,
                height,
                0,
                0,
                width,
                height,
                gl.COLOR_BUFFER_BIT,
                gl.NEAREST,
            );
        };
        const samples = this.#samples!.framebuffer;
        const resolved = this.#resolved!.framebuffer;
        copy(samples, resolved);
        gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [
            gl.COLOR_ATTACHMENT0,
            gl.DEPTH_ATTACHMENT,
        ]);
        copy(resolved, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
}

/** A framebuffer with its own colour, and depth if asked for. */
class Surface implements IDisposable {
    readonly framebuffer: WebGLFramebuffer;
    readonly complete: boolean;
    readonly #buffers: WebGLRenderbuffer[] = [];

    constructor(
        private readonly gl: WebGL2RenderingContext,
        width: number,
        height: number,
        samples: number,
        depth: boolean,
    ) {
        this.framebuffer = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
        const attach = (attachment: number, format: number) => {
            const buffer = gl.createRenderbuffer()!;
            this.#buffers.push(buffer);
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.renderbufferStorageMultisample(
                gl.RENDERBUFFER,
                samples,
                format,
                width,
                height,
            );
            gl.framebufferRenderbuffer(
                gl.FRAMEBUFFER,
                attachment,
                gl.RENDERBUFFER,
                buffer,
            );
        };
        attach(gl.COLOR_ATTACHMENT0, gl.RGBA8);
        if (depth) attach(gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24);
        this.complete =
            gl.checkFramebufferStatus(gl.FRAMEBUFFER) ===
            gl.FRAMEBUFFER_COMPLETE;
    }

    dispose() {
        this.gl.deleteFramebuffer(this.framebuffer);
        for (const buffer of this.#buffers) this.gl.deleteRenderbuffer(buffer);
    }
}
