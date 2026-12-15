/*
    The DOM for one inset: a thin chain accent, a clean header (chain dot,
    title, side badge, pin & close), the live canvas with a floating bottom
    viewport-control pill, and a visible resize grip. The panel owns gestures;
    what they mean is up to the session.
*/

import { Vec2 } from "../../base/math";
import type { InsetSide } from "./types";

export type InsetAction =
    | "rotate-ccw"
    | "rotate-cw"
    | "reset-rotation"
    | "mirror"
    | "lens"
    | "refit"
    | "reset-view"
    | "pin"
    | "3d"
    | "close";

export interface InsetPanelHandlers {
    action(action: InsetAction): void;
    /** The panel moved or resized; leaders need recomputing. */
    moved(): void;
    /** The canvas size changed; the inset needs re-rendering. */
    resized(): void;
    /**
     * Drag on the canvas, in screen pixels. `secondary`: a Shift, right or
     * middle drag (3D insets pan with it and orbit with a plain drag, as
     * the 3D tab does).
     */
    drag(dx: number, dy: number, secondary: boolean): void;
    /** Wheel on the canvas; `cursor` is in canvas CSS pixels. */
    wheel(cursor: Vec2, delta_y: number, shift: boolean): void;
    /** Pointer over the canvas (canvas CSS pixels), or null when it left. */
    pointer(cursor: Vec2 | null): void;
    /** The user grabbed the panel (header, grip or canvas). */
    touched(): void;
    /** The pointer entered (true) or left (false) the panel. */
    hover(on: boolean): void;
    /** A press on the canvas released without dragging. */
    click(): void;
}

type ToolbarSpec = [InsetAction, string, string, string];

/**
 * Lucide-matched 14px SVG icons so insets visually belong with Prism's
 * chrome rather than relying on uneven Unicode symbols.
 */
const svg_icon = (body: string, cls = "inset-ico") =>
    `<svg class="${cls}" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
    "rotate-ccw": svg_icon(
        `<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>`,
    ),
    "rotate-cw": svg_icon(
        `<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>`,
    ),
    mirror: svg_icon(
        `<path d="m3 7 5 5-5 5V7"/><path d="m21 7-5 5 5 5V7"/><path d="M12 20v2"/><path d="M12 14v2"/><path d="M12 8v2"/><path d="M12 2v2"/>`,
    ),
    lens: svg_icon(`<circle cx="12" cy="12" r="9"/>`),
    refit: svg_icon(
        `<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>`,
    ),
    "3d":
        svg_icon(
            `<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>`,
            "inset-ico inset-ico-3d",
        ) + `<span class="inset-3d-label">3D</span>`,
    /**
     * Push-pin in the toolbar's colour: an outline while the inset is a
     * preview, filled once pinned (tests check `svg.inset-pin` path fill).
     */
    pin: `<svg class="inset-pin" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M10.2 1.8 14.2 5.8 12.8 6.4 10.6 8.6 10.9 11.6 9.8 12.7 7.1 10 3.4 13.7 2.3 13.7 2.3 12.6 6 8.9 3.3 6.2 4.4 5.1 7.4 5.4 9.6 3.2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>`,
    close: svg_icon(`<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`),
} as const;

const GRIP_ICON = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M10.5 4.5 4.5 10.5"/><path d="M10.5 8.2 8.2 10.5"/></svg>`;

/** Card-level actions kept in the header (stable between preview & pinned). */
export const HEADER_TOOLBAR: ToolbarSpec[] = [
    ["pin", "", "Pin", "P"],
    ["close", "", "Close", "X"],
];

/** Viewport manipulation controls housed in the floating canvas pill. */
export const VIEWPORT_TOOLBAR: ToolbarSpec[] = [
    ["rotate-ccw", "", "Rotate −15°", "⇧R"],
    ["rotate-cw", "", "Rotate +15°", "R"],
    ["mirror", "", "Mirror", "M"],
    ["3d", "3D", "3D view", "T"],
    ["lens", "", "Lens", "L"],
    ["refit", "", "Refit", "Home"],
];

/** All toolbar actions (IN-11; keys act on the hovered inset). */
export const TOOLBAR: ToolbarSpec[] = [...VIEWPORT_TOOLBAR, ...HEADER_TOOLBAR];

const SIDE_LABEL: Record<InsetSide, string> = {
    top: "TOP",
    bottom: "BOT",
    sch: "SCH",
    none: "—",
};

export const MIN_PANEL_WIDTH = 180;
export const MIN_PANEL_HEIGHT = 140;
export const MIN_LENS_SIZE = 228;

export class InsetPanel {
    readonly el: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    /** Outlines drawn over the canvas, in canvas pixels; clipped with it. */
    readonly marks: SVGSVGElement;
    #title: HTMLSpanElement;
    #side: HTMLSpanElement;
    #notice: HTMLDivElement;
    #status: HTMLDivElement;
    #status_text: HTMLSpanElement;
    #angle_btn: HTMLButtonElement;
    #state_pill: HTMLDivElement;
    #notice_timer: ReturnType<typeof setTimeout> | null = null;
    #buttons = new Map<InsetAction, HTMLButtonElement>();
    #resize_observer: ResizeObserver;
    #pre_lens_size: { w: number; h: number } | null = null;
    #rotation_deg = 0;
    #view3d_on = false;

    constructor(
        color: string,
        private readonly handlers: InsetPanelHandlers,
    ) {
        this.el = document.createElement("div");
        this.el.className = "inset preview";
        this.el.style.setProperty("--inset-color", color);

        const accent = document.createElement("div");
        accent.className = "inset-accent";

        const header = document.createElement("div");
        header.className = "inset-header";
        const dot = document.createElement("span");
        dot.className = "inset-dot";
        this.#title = document.createElement("span");
        this.#title.className = "inset-title";
        this.#side = document.createElement("span");
        this.#side.className = "inset-side";
        const header_toolbar = document.createElement("span");
        header_toolbar.className = "inset-toolbar inset-header-toolbar";
        for (const spec of HEADER_TOOLBAR) {
            header_toolbar.append(this.#make_button(spec));
        }
        header.append(dot, this.#title, this.#side, header_toolbar);

        this.canvas = document.createElement("canvas");
        this.canvas.className = "inset-canvas";
        this.marks = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg",
        );
        this.marks.classList.add("inset-marks");
        this.#notice = document.createElement("div");
        this.#notice.className = "inset-notice";

        // Floating viewport controls pill (auto-reveals on hover/focus).
        const controls = document.createElement("div");
        controls.className = "inset-controls inset-toolbar";
        controls.addEventListener("pointerdown", (e) => e.stopPropagation());
        controls.addEventListener("pointermove", (e) => e.stopPropagation());

        const rot_ccw = this.#make_button(VIEWPORT_TOOLBAR[0]!);
        const rot_cw = this.#make_button(VIEWPORT_TOOLBAR[1]!);
        this.#angle_btn = this.#make_button([
            "reset-rotation",
            "0°",
            "Reset rotation",
            "",
        ]);
        this.#angle_btn.classList.add("inset-angle");
        this.#angle_btn.hidden = true;

        const sep1 = document.createElement("span");
        sep1.className = "inset-sep";
        const mirror_btn = this.#make_button(VIEWPORT_TOOLBAR[2]!);
        const btn3d = this.#make_button(VIEWPORT_TOOLBAR[3]!);

        const sep2 = document.createElement("span");
        sep2.className = "inset-sep";
        const lens_btn = this.#make_button(VIEWPORT_TOOLBAR[4]!);
        const refit_btn = this.#make_button(VIEWPORT_TOOLBAR[5]!);
        refit_btn.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            handlers.action("reset-view");
        });

        controls.append(
            rot_ccw,
            rot_cw,
            this.#angle_btn,
            sep1,
            mirror_btn,
            btn3d,
            sep2,
            lens_btn,
            refit_btn,
        );

        this.#state_pill = document.createElement("div");
        this.#state_pill.className = "inset-state-pill";
        this.#state_pill.hidden = true;

        const preview_hint = document.createElement("div");
        preview_hint.className = "inset-preview-hint";
        preview_hint.textContent = "Click pin to keep";

        const view = document.createElement("div");
        view.className = "inset-view";
        view.append(
            this.canvas,
            this.marks,
            this.#state_pill,
            controls,
            preview_hint,
            this.#notice,
        );

        this.#status = document.createElement("div");
        this.#status.className = "inset-status";
        const spinner = document.createElement("span");
        spinner.className = "inset-spinner";
        spinner.setAttribute("aria-hidden", "true");
        this.#status_text = document.createElement("span");
        this.#status_text.className = "inset-status-text";
        this.#status.append(spinner, this.#status_text);

        const grip = document.createElement("div");
        grip.className = "inset-grip";
        grip.innerHTML = GRIP_ICON;

        this.el.append(accent, header, view, this.#status, grip);

        this.canvas.addEventListener("pointermove", (e) => {
            // Panning is not hovering.
            if (e.buttons) return;
            const rect = this.canvas.getBoundingClientRect();
            handlers.pointer(
                new Vec2(e.clientX - rect.left, e.clientY - rect.top),
            );
        });
        this.canvas.addEventListener("pointerleave", () =>
            handlers.pointer(null),
        );

        this.#drag(header, (dx, dy) => {
            this.el.style.left = `${this.el.offsetLeft + dx}px`;
            this.el.style.top = `${this.el.offsetTop + dy}px`;
            handlers.moved();
        });
        this.#drag(grip, (dx, dy) => {
            if (this.lens) {
                const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
                const next = Math.max(
                    MIN_LENS_SIZE,
                    this.el.offsetWidth + delta,
                );
                this.set_size(next, next);
            } else {
                this.set_size(
                    this.el.offsetWidth + dx,
                    this.el.offsetHeight + dy,
                );
            }
            handlers.moved();
        });
        this.#drag(
            this.canvas,
            (dx, dy, secondary) => handlers.drag(dx, dy, secondary),
            () => handlers.click(),
            true,
        );
        // Right-drag pans; no browser menu over the inset.
        this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        this.canvas.addEventListener(
            "wheel",
            (e) => {
                e.preventDefault();
                e.stopPropagation();
                const rect = this.canvas.getBoundingClientRect();
                handlers.wheel(
                    new Vec2(e.clientX - rect.left, e.clientY - rect.top),
                    e.deltaY,
                    e.shiftKey,
                );
            },
            { passive: false },
        );
        this.el.addEventListener("pointerenter", () => handlers.hover(true));
        this.el.addEventListener("pointerleave", () => handlers.hover(false));
        this.#resize_observer = new ResizeObserver(() => handlers.resized());
        this.#resize_observer.observe(this.canvas);
    }

    #make_button([action, glyph, label, key]: ToolbarSpec): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        if (action in ICONS) {
            button.innerHTML = ICONS[action as keyof typeof ICONS];
        } else {
            button.textContent = glyph;
        }
        button.dataset["key"] = key;
        button.dataset["label"] = label;
        const tip = document.createElement("span");
        tip.className = "inset-tip";
        tip.setAttribute("aria-hidden", "true");
        tip.append(label);
        if (key) {
            const kbd = document.createElement("kbd");
            kbd.textContent = key;
            tip.append(kbd);
        }
        button.append(tip);
        button.setAttribute("aria-label", label);
        button.dataset["action"] = action;
        button.addEventListener("click", (e) => {
            e.stopPropagation();
            this.handlers.action(action);
        });
        this.#buttons.set(action, button);
        return button;
    }

    set title(value: {
        reference: string;
        number: string;
        detail?: string;
        /** Chained insets: the parent's "REF · PIN", shown as a breadcrumb. */
        crumb?: string;
    }) {
        const parts: Node[] = [];
        const plain: string[] = [];
        if (value.crumb) {
            parts.push(
                Object.assign(document.createElement("span"), {
                    className: "inset-crumb",
                    textContent: `${value.crumb} › `,
                }),
            );
            plain.push(`${value.crumb} ›`);
        }
        parts.push(
            Object.assign(document.createElement("b"), {
                textContent: value.reference,
            }),
        );
        plain.push(value.reference);
        if (value.number) {
            parts.push(
                Object.assign(document.createElement("span"), {
                    className: "inset-pin-num",
                    textContent: ` · ${value.number}`,
                }),
            );
            plain.push(`· ${value.number}`);
        }
        if (value.detail) {
            parts.push(
                Object.assign(document.createElement("span"), {
                    className: "inset-detail",
                    textContent: ` · ${value.detail}`,
                }),
            );
            plain.push(`· ${value.detail}`);
        }
        this.#title.replaceChildren(...parts);
        this.#title.title = plain.join(" ");
    }

    set side(side: InsetSide) {
        this.#side.textContent = SIDE_LABEL[side];
        this.#side.classList.toggle("bottom", side === "bottom");
        this.#side.classList.toggle("none", side === "none");
    }

    /** Status message for missing or loading states. */
    set status(text: string | null) {
        this.#status_text.textContent = text ?? "";
    }

    set preview(value: boolean) {
        this.el.classList.toggle("preview", value);
        const pin = this.#buttons.get("pin")!;
        const label = value ? "Pin" : "Unpin";
        pin.classList.toggle("on", !value);
        pin.setAttribute("aria-pressed", `${!value}`);
        pin.setAttribute("aria-label", label);
        pin.dataset["label"] = label;
        const tip = pin.querySelector(".inset-tip");
        if (tip?.firstChild) tip.firstChild.textContent = label;
    }

    set mirrored(value: boolean) {
        const btn = this.#buttons.get("mirror")!;
        btn.classList.toggle("on", value);
        btn.setAttribute("aria-pressed", `${value}`);
    }

    set rotation(radians: number) {
        let deg = Math.round(((radians * 180) / Math.PI) % 360);
        if (deg > 180) deg -= 360;
        if (deg <= -180) deg += 360;
        if (Object.is(deg, -0)) deg = 0;
        this.#rotation_deg = deg;
        const active = deg !== 0;
        this.#angle_btn.hidden = !active;
        const first = this.#angle_btn.firstChild;
        if (first && first.nodeType === Node.TEXT_NODE) {
            first.textContent = `${deg}°`;
        }
        this.#update_state_pill();
    }

    /** PCB insets offer the 3D view; `pending` while it loads. */
    set view3d(value: { offered: boolean; on: boolean; pending: boolean }) {
        const button = this.#buttons.get("3d")!;
        button.hidden = !value.offered;
        button.classList.toggle("on", value.on);
        button.classList.toggle("pending", value.pending);
        button.setAttribute("aria-pressed", `${value.on}`);
        this.el.classList.toggle("view3d", value.on);
        this.el.classList.toggle("view3d-pending", value.pending);
        this.#view3d_on = value.on;
        this.#update_state_pill();
    }

    #update_state_pill() {
        const parts: string[] = [];
        if (this.#view3d_on) parts.push("3D");
        if (this.#rotation_deg !== 0) parts.push(`${this.#rotation_deg}°`);
        this.#state_pill.textContent = parts.join(" · ");
        this.#state_pill.hidden = parts.length === 0;
    }

    /** A short message over the canvas, e.g. "3D unavailable". */
    notice(text: string, ms = 2000) {
        this.#notice.textContent = text;
        this.#notice.classList.add("on");
        if (this.#notice_timer) clearTimeout(this.#notice_timer);
        this.#notice_timer = setTimeout(() => {
            this.#notice_timer = null;
            this.#notice.classList.remove("on");
        }, ms);
    }

    get notice_text() {
        return this.#notice.classList.contains("on")
            ? this.#notice.textContent
            : null;
    }

    get lens() {
        return this.el.classList.contains("lens");
    }

    set lens(value: boolean) {
        const was = this.el.classList.contains("lens");
        if (value === was) return;
        this.el.classList.toggle("lens", value);
        const btn = this.#buttons.get("lens")!;
        btn.classList.toggle("on", value);
        btn.setAttribute("aria-pressed", `${value}`);
        if (value) {
            const w =
                this.el.offsetWidth || parseFloat(this.el.style.width) || 320;
            const h =
                this.el.offsetHeight || parseFloat(this.el.style.height) || 248;
            this.#pre_lens_size = { w, h };
            const side = Math.max(MIN_LENS_SIZE, Math.min(w, h));
            this.set_size(side, side);
        } else if (this.#pre_lens_size) {
            const { w, h } = this.#pre_lens_size;
            this.#pre_lens_size = null;
            this.set_size(w, h);
        }
    }

    button(action: InsetAction) {
        return this.#buttons.get(action)!;
    }

    place(x: number, y: number, w: number, h: number) {
        this.el.style.left = `${x}px`;
        this.el.style.top = `${y}px`;
        this.set_size(w, h);
    }

    set_size(w: number, h: number) {
        this.el.style.width = `${Math.max(MIN_PANEL_WIDTH, w)}px`;
        this.el.style.height = `${Math.max(MIN_PANEL_HEIGHT, h)}px`;
    }

    dispose() {
        if (this.#notice_timer) clearTimeout(this.#notice_timer);
        this.#resize_observer.disconnect();
        this.el.remove();
    }

    #drag(
        target: HTMLElement,
        on_move: (dx: number, dy: number, secondary: boolean) => void,
        on_click?: () => void,
        any_button = false,
    ) {
        target.addEventListener("pointerdown", (e) => {
            if (e.button !== 0 && !(any_button && e.button <= 2)) return;
            // Decided at the press, like the 3D tab: Shift or a non-left
            // button for the whole drag.
            const secondary = e.shiftKey || e.button !== 0;
            // Toolbar buttons take their own clicks. Capturing the pointer
            // here would retarget the click to the header and swallow it.
            if ((e.target as Element).closest("button")) return;
            e.preventDefault();
            e.stopPropagation();
            // Synthetic or already-released pointers cannot be captured.
            try {
                target.setPointerCapture(e.pointerId);
            } catch {
                /* drag still works while the pointer stays over the target */
            }
            let last = { x: e.clientX, y: e.clientY };
            let travel = 0;
            const move = (ev: PointerEvent) => {
                const dx = ev.clientX - last.x;
                const dy = ev.clientY - last.y;
                travel += Math.abs(dx) + Math.abs(dy);
                on_move(dx, dy, secondary);
                last = { x: ev.clientX, y: ev.clientY };
            };
            const end = () => {
                target.removeEventListener("pointermove", move);
                target.removeEventListener("pointerup", up);
                target.removeEventListener("pointercancel", end);
            };
            const up = () => {
                end();
                // Pointer jitter is not a drag.
                if (travel < 4 && e.button === 0) on_click?.();
            };
            target.addEventListener("pointermove", move);
            target.addEventListener("pointerup", up);
            target.addEventListener("pointercancel", end);
            this.handlers.touched();
        });
    }
}

/*
    Theme: every colour and metric is a custom property with a light
    fallback. Custom properties inherit into the shadow root, so a host
    themes insets by setting them on <ecad-viewer> (Prism maps its tokens,
    which also switch for dark mode).

    --inset-bg, --inset-header-bg, --inset-pill-bg, --inset-halo, --inset-fg,
    --inset-muted, --inset-muted-bg, --inset-border, --inset-shadow,
    --inset-shadow-hover, --inset-radius, --inset-font, --inset-bottom-bg,
    --inset-bottom-fg, --inset-tip-bg, --inset-tip-fg, --inset-focus
*/
export const INSET_STYLES = `
.inset-root { position: absolute; inset: 0; pointer-events: none; z-index: 30; overflow: hidden; }
.inset-root > svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; z-index: 10; pointer-events: none; }
.inset-root > svg path, .inset-root > svg circle { transition: opacity 150ms ease; }
.inset-root.has-hover > svg .inset-leader:not(.chain-active),
.inset-root.has-hover > svg .inset-leader-halo:not(.chain-active),
.inset-root.has-hover > svg .inset-ring:not(.chain-active),
.inset-root.has-hover > svg .inset-ring-halo:not(.chain-active),
.inset-root.has-hover > svg .inset-origin:not(.chain-active) { opacity: 0.35; }
.inset-leader-halo, .inset-ring-halo { fill: none; stroke: var(--inset-halo, var(--inset-bg, #fff)); stroke-width: 3.25; stroke-linecap: round; opacity: 0.48; }

.inset { position: absolute; z-index: 1; pointer-events: auto; display: flex; flex-direction: column;
  background: var(--inset-bg, #fff); color: var(--inset-fg, #0f172a);
  border: 1px solid var(--inset-border, #e2e8f0); border-radius: var(--inset-radius, 8px);
  box-shadow: var(--inset-shadow, 0 12px 32px rgb(15 23 42 / 22%), 0 2px 6px rgb(15 23 42 / 10%));
  overflow: hidden;
  font: 12px/1.35 var(--inset-font, system-ui, sans-serif);
  transition: box-shadow 150ms ease, border-color 150ms ease, opacity 150ms ease; }
.inset:hover, .inset:focus-within { z-index: 4;
  border-color: color-mix(in srgb, var(--inset-color) 45%, var(--inset-border, #e2e8f0));
  box-shadow: var(--inset-shadow-hover, 0 16px 40px rgb(15 23 42 / 30%), 0 4px 10px rgb(15 23 42 / 14%)); }
.inset.preview { border-style: dashed; border-width: 1.5px;
  border-color: color-mix(in srgb, var(--inset-color) 70%, var(--inset-border, #e2e8f0));
  box-shadow: var(--inset-shadow, 0 8px 24px rgb(15 23 42 / 18%)); }

.inset-accent { height: 2px; flex: none; background: var(--inset-color); opacity: 0.9; }
.inset.preview .inset-accent { opacity: 0.55; }
.inset.missing .inset-accent { background: var(--inset-border, #cbd5e1); }

.inset-header { position: relative; display: flex; align-items: center; gap: 6px; height: 32px; flex: none;
  padding: 0 6px 0 10px; border-bottom: 1px solid var(--inset-border, #e2e8f0);
  background: var(--inset-header-bg, var(--inset-bg, #fff));
  cursor: grab; user-select: none; white-space: nowrap; z-index: 3; }
.inset-header:active { cursor: grabbing; }
.inset-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--inset-color); flex: none; }
.inset-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--inset-muted, #64748b);
  font-size: 12px; }
.inset-title b { color: var(--inset-fg, #0f172a); font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
.inset-pin-num { color: var(--inset-fg, #0f172a); font-weight: 500; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
.inset-detail { color: var(--inset-muted, #64748b); font-size: 11.5px; }
.inset-crumb { color: var(--inset-muted, #64748b); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; opacity: 0.85; }

.inset-side { flex: none; font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 3px 6px; border-radius: 5px;
  border: 1px solid var(--inset-border, #e2e8f0);
  background: var(--inset-muted-bg, #f1f5f9); color: var(--inset-muted, #64748b); letter-spacing: 0.02em; }
.inset-side.bottom { border-color: color-mix(in srgb, var(--inset-bottom-fg, #29558f) 30%, transparent);
  background: var(--inset-bottom-bg, #dbe7f7); color: var(--inset-bottom-fg, #29558f); }
.inset-side.none { opacity: 0.6; }

.inset-toolbar { display: flex; align-items: center; gap: 2px; flex: none; }
.inset-toolbar button { all: unset; position: relative; width: 24px; height: 24px; display: inline-flex; align-items: center;
  justify-content: center; border-radius: 5px; color: var(--inset-muted, #64748b); cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease; }
.inset-toolbar button:hover { background: var(--inset-muted-bg, #f1f5f9); color: var(--inset-fg, #0f172a); }
.inset-toolbar button:focus-visible { outline: 2px solid var(--inset-focus, var(--inset-color)); outline-offset: 1px; }
.inset-toolbar button.on { color: var(--inset-color); background: color-mix(in srgb, var(--inset-color) 15%, transparent); }
.inset-toolbar button[hidden] { display: none; }

.inset-toolbar button[data-action="3d"] { width: auto; padding: 0 6px; gap: 4px;
  font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.inset-toolbar button[data-action="3d"] .inset-ico-3d { width: 13px; height: 13px; }
.inset-toolbar button.pending .inset-ico-3d { animation: inset-spin 0.9s linear infinite; }

.inset-toolbar button.inset-angle { width: auto; padding: 0 5px;
  font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--inset-fg, #0f172a); background: var(--inset-muted-bg, #f1f5f9); }
.inset-sep { width: 1px; height: 14px; margin: 0 2px; background: var(--inset-border, #e2e8f0); flex: none; }

/* Floating translucent viewport toolbar over the bottom of the canvas */
.inset-controls { position: absolute; left: 50%; bottom: 8px; transform: translate(-50%, 4px); z-index: 3;
  padding: 3px; border-radius: 8px;
  border: 1px solid var(--inset-border, #e2e8f0);
  background: var(--inset-pill-bg, color-mix(in srgb, var(--inset-bg, #fff) 92%, transparent));
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  box-shadow: 0 6px 18px rgb(0 0 0 / 22%);
  opacity: 0; pointer-events: none;
  transition: opacity 140ms ease, transform 140ms ease; }
.inset:hover .inset-controls, .inset:focus-within .inset-controls { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
.inset.preview .inset-controls, .inset.missing .inset-controls { display: none; }

/* Tooltips: header drops below, viewport pill rises above so neither clips */
.inset-tip { position: absolute; top: calc(100% + 6px); right: 0; display: none; align-items: center; gap: 6px;
  padding: 4px 7px; border-radius: 6px; background: var(--inset-tip-bg, #0f172a); color: var(--inset-tip-fg, #fff);
  box-shadow: 0 4px 12px rgb(0 0 0 / 28%);
  font: 500 11px/1.2 var(--inset-font, system-ui, sans-serif); white-space: nowrap; pointer-events: none; z-index: 6; }
.inset-controls .inset-tip { top: auto; bottom: calc(100% + 7px); left: 50%; right: auto; transform: translateX(-50%); }
.inset-controls button:first-child .inset-tip { left: 0; transform: none; }
.inset-controls button:last-child .inset-tip { left: auto; right: 0; transform: none; }
.inset-tip kbd { font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 2px 4px; border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--inset-tip-fg, #fff) 30%, transparent); color: inherit; }
.inset-toolbar button:hover .inset-tip, .inset-toolbar button:focus-visible .inset-tip { display: flex; }

/* Compact non-hover state indicator (3D / rotation angle) */
.inset-state-pill { position: absolute; left: 8px; bottom: 8px; z-index: 2; padding: 2px 6px; border-radius: 5px;
  border: 1px solid var(--inset-border, #e2e8f0);
  background: var(--inset-pill-bg, color-mix(in srgb, var(--inset-bg, #fff) 88%, transparent));
  backdrop-filter: blur(8px); color: var(--inset-muted, #64748b);
  font: 600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
  pointer-events: none; transition: opacity 140ms ease; }
.inset:hover .inset-state-pill, .inset:focus-within .inset-state-pill,
.inset.preview .inset-state-pill, .inset.missing .inset-state-pill { opacity: 0; }

/* Subtle preview prompt */
.inset-preview-hint { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); z-index: 2;
  display: none; padding: 3px 8px; border-radius: 6px;
  border: 1px solid var(--inset-border, #e2e8f0);
  background: var(--inset-pill-bg, color-mix(in srgb, var(--inset-bg, #fff) 90%, transparent));
  backdrop-filter: blur(8px); color: var(--inset-muted, #64748b);
  font: 500 10.5px/1.2 var(--inset-font, system-ui, sans-serif); white-space: nowrap; pointer-events: none; }
.inset.preview:not(.missing):not(.loading) .inset-preview-hint { display: block; }

.inset-notice { position: absolute; left: 50%; top: 8px; transform: translateX(-50%); display: none; padding: 4px 9px;
  border-radius: 6px; background: var(--inset-tip-bg, #0f172a); color: var(--inset-tip-fg, #fff);
  box-shadow: 0 4px 12px rgb(0 0 0 / 28%);
  font: 500 11px/1.25 var(--inset-font, system-ui, sans-serif); white-space: nowrap; pointer-events: none; z-index: 5; }
.inset-notice.on { display: block; }

.inset-pin { fill: none; }
.inset-toolbar button.on .inset-pin { fill: currentColor; }
.inset.loading .inset-dot { animation: inset-pulse 1s ease-in-out infinite alternate; }
@keyframes inset-pulse { from { opacity: 1; } to { opacity: .3; } }
@keyframes inset-spin { to { transform: rotate(360deg); } }

/* Missing / Loading compact status body */
.inset-status { display: none; align-items: center; gap: 8px; padding: 10px 12px;
  color: var(--inset-muted, #64748b); font-size: 11.5px; background: var(--inset-bg, #fff); }
.inset-spinner { display: none; width: 12px; height: 12px; border-radius: 50%; flex: none;
  border: 1.5px solid var(--inset-border, #cbd5e1); border-top-color: var(--inset-color);
  animation: inset-spin 0.8s linear infinite; }
.inset.missing { height: auto !important; border-color: var(--inset-border, #cbd5e1); border-style: solid; }
.inset.missing .inset-dot { background: var(--inset-border, #cbd5e1); }
.inset.missing .inset-view, .inset.missing .inset-grip,
.inset.missing .inset-header-toolbar button:not([data-action="close"]) { display: none !important; }
.inset.missing .inset-status { display: flex; }
.inset.loading .inset-spinner { display: inline-block; }
.inset.missing .inset-tip { display: none !important; }

.inset-view { position: relative; flex: 1; min-height: 0; }
.inset-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; }
.inset-marks { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; pointer-events: none; }
.inset-marks .target { fill: none; stroke: var(--inset-color); stroke-width: 2; }
.inset-marks .hover { fill: color-mix(in srgb, var(--inset-color) 14%, transparent); stroke: var(--inset-color);
  stroke-width: 1.5; stroke-dasharray: 4 3; }
.inset-canvas:active { cursor: grabbing; }

/* Visible subtle resize handle */
.inset-grip { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; z-index: 4;
  display: flex; align-items: flex-end; justify-content: flex-end; padding: 2px;
  color: var(--inset-muted, #64748b); opacity: 0.45; cursor: nwse-resize;
  transition: opacity 120ms ease, color 120ms ease; }
.inset-grip:hover { opacity: 1; color: var(--inset-fg, #0f172a); }
.inset.preview .inset-grip { display: none; }

/* True-square circular lens mode */
.inset.lens { border-radius: 50%; border: 2px solid var(--inset-color); }
.inset.lens .inset-accent { display: none; }
.inset.lens .inset-header { position: absolute; top: 14px; left: 50%; transform: translateX(-50%);
  width: auto; max-width: 68%; height: 26px; padding: 0 5px 0 8px;
  border: 1px solid var(--inset-border, #e2e8f0); border-radius: 999px;
  background: var(--inset-pill-bg, color-mix(in srgb, var(--inset-bg, #fff) 92%, transparent));
  backdrop-filter: blur(10px); box-shadow: 0 4px 12px rgb(0 0 0 / 22%); }
.inset.lens .inset-side, .inset.lens .inset-detail, .inset.lens .inset-crumb { display: none; }
.inset.lens .inset-controls { bottom: 22px; padding: 2px; gap: 1px; }
.inset.lens .inset-controls .inset-sep,
.inset.lens .inset-controls button[data-action="rotate-ccw"] { display: none; }
.inset.lens .inset-controls button { width: 21px; height: 21px; }
.inset.lens .inset-controls button[data-action="3d"] { padding: 0 4px; gap: 2px; }
.inset.lens .inset-controls button.inset-angle { padding: 0 4px; }
.inset.lens .inset-state-pill { display: none; }
.inset.lens .inset-grip { right: 13%; bottom: 13%; opacity: 0; }
.inset.lens:hover .inset-grip { opacity: 0.65; }
`;
