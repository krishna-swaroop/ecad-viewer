import type { boardProto } from "kicad-parser";

import type { Footprint } from "../../ecad-viewer-app/src/kicad/board";
import { MeasureTool } from "../../ecad-viewer-app/src/viewers/board/measure-tool";
import type { BoardViewer } from "../../ecad-viewer-app/src/viewers/board/viewer";
import { renderPcb } from "./render";
import type {
    FootprintLayerState,
    FootprintRenderController,
    RenderController,
    RenderOptions,
    RenderResult,
} from "./types";

/**
 * Expand a KiCad layer wildcard. "*.Cu" is every copper layer and "F&B.Cu"
 * is the two outer ones. A footprint alone has no inner layers, so both
 * give the front and back layer.
 */
function expand_layer(name: string): string[] {
    const match = /^(?:\*|F&B)\.(.+)$/.exec(name);
    return match ? [`F.${match[1]}`, `B.${match[1]}`] : [name];
}

/** Names of the layers that the footprint draws on. Hidden text is not included. */
function footprint_layer_names(footprint: Footprint): Set<string> {
    const names = new Set<string>();
    const add = (name: string | undefined) => {
        if (!name) return;
        for (const layer of expand_layer(name)) names.add(layer);
    };
    for (const pad of footprint.pads) for (const name of pad.layers) add(name);
    for (const drawing of footprint.drawings) add(drawing.layer);
    for (const zone of footprint.zones) {
        if (zone.layers?.length) for (const name of zone.layers) add(name);
        else add(zone.layer);
    }
    for (const text of footprint.fp_texts) if (!text.hide) add(text.layer.name);
    for (const property of footprint.properties_kicad_8)
        if (!property.hide) add(property.layer?.name);
    return names;
}

function footprint_controller(
    viewer: BoardViewer,
    base: RenderController,
    options: RenderOptions,
): { controller: FootprintRenderController; dispose(): void } {
    const footprint = viewer.board?.footprints[0];
    const used = footprint
        ? footprint_layer_names(footprint)
        : new Set<string>();
    const layers = (): FootprintLayerState[] =>
        viewer
            .get_host_view_state()
            .layers.filter((layer) => used.has(layer.name));
    const layers_changed = () => options.onLayersChange?.(layers());
    const measure = new MeasureTool((state) => options.onMeasure?.(state));

    const set_measure_mode = (on: boolean): boolean => {
        // The viewer listens for clicks only when the render is selectable.
        // Without clicks, measure mode cannot place a point.
        if (on && !options.selectable) return false;
        if (on !== measure.active) measure.attach(on ? viewer : null);
        return true;
    };

    const controller: FootprintRenderController = {
        ...base,
        layers,
        setLayerVisible: (name, visible) => {
            if (!used.has(name)) return false;
            if (!viewer.set_host_layer_visibility(name, visible)) return false;
            layers_changed();
            return true;
        },
        isolateLayer: (name) => {
            if (name !== null && !used.has(name)) return false;
            // The viewer toggles the isolation of a layer that is already
            // isolated. Do not call it again for that layer.
            const isolated = layers().find((layer) => layer.highlighted);
            if (name === null || isolated?.name !== name) {
                if (!viewer.set_host_layer_highlight(name)) return false;
            }
            layers_changed();
            return true;
        },
        applyLayerPreset: (preset) => {
            // The preset clears the highlight but not the isolated layer that
            // the viewer records. Clear both first, or the viewer isolates
            // the layer again when it clears a selection.
            viewer.set_host_layer_highlight(null);
            viewer.apply_host_layer_preset(preset);
            layers_changed();
        },
        get measureMode() {
            return measure.active;
        },
        setMeasureMode: set_measure_mode,
        escapeMeasure: () => {
            if (!measure.active) return false;
            if (measure.clear()) return true;
            set_measure_mode(false);
            return true;
        },
    };
    return { controller, dispose: () => measure.dispose() };
}

/** Render one footprint through the existing board painter. */
export async function renderFootprint(
    footprint: boardProto.I_Footprint,
    options: RenderOptions = {},
): Promise<RenderResult<unknown, FootprintRenderController>> {
    let measuring = () => false;
    const on_probe = options.onProbe;
    const result = await renderPcb(
        {
            version: footprint.version ?? 20240108,
            title_block: { title: "", date: "", company: "", comments: [] },
            // `layers` is omitted, not empty: KicadPCB falls back to
            // DEFAULT_LAYERS only when the field is absent, and `[]` is truthy
            // so it would bypass the fallback and leave nothing to draw on.
            nets: [],
            footprints: [footprint],
            zones: [],
            segments: [],
            vias: [],
            drawings: [],
            groups: [],
        } as unknown as boardProto.I_KicadPCB,
        {
            ...options,
            // In measure mode a click places a point. It must not also latch
            // or clear a pad probe. Hover probes continue.
            onProbe:
                on_probe &&
                ((event) => {
                    if (
                        measuring() &&
                        (event.phase === "activate" || event.phase === "clear")
                    )
                        return;
                    on_probe(event);
                }),
        },
    );
    const { controller, dispose } = footprint_controller(
        result.viewer,
        result.controller,
        options,
    );
    measuring = () => controller.measureMode;
    let disposed = false;
    return {
        canvas: result.canvas,
        viewer: result.viewer,
        controller,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            // The measure tool removes its listeners, overlay and label from
            // the viewer, so it goes before the viewer.
            dispose();
            result.dispose();
        },
    };
}
