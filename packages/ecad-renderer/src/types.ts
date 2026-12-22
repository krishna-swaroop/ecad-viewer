import type { boardProto, schematicProto } from "kicad-parser";
import type { KiCanvasProbeDetail } from "../../ecad-viewer-app/src/viewers/base/events";
import type { MeasureState } from "../../ecad-viewer-app/src/viewers/board/measure-tool";
import type {
    ProbeHighlightState,
    ViewerNavigationOptions,
} from "../../ecad-viewer-app/src/viewers/base/viewer";

/** Existing parser POD types; no renderer-specific model is introduced. */
export type Pcb = boardProto.I_KicadPCB;
export type Footprint = boardProto.I_Footprint;
export type Schematic = schematicProto.I_KicadSch;
export type Symbol = schematicProto.I_LibSymbol;
export type ProbeEvent = KiCanvasProbeDetail;
export type RenderNavigationOptions = ViewerNavigationOptions;
export type { MeasureState };

export interface RenderController {
    zoomBy(factor: number): void;
    resetView(): void;
    /** Returns the number of source objects highlighted for this index. */
    setProbeHighlight(index: string, state: ProbeHighlightState): number;
    clearProbeHighlight(): void;
}

/**
 * Layer groups for a footprint review. Each preset also shows Edge.Cuts.
 * "all" shows every layer and ends layer isolation.
 */
export type FootprintLayerPreset = "front" | "back" | "copper" | "all";

export interface FootprintLayerState {
    /** Canonical KiCad layer name. Use it as the key for the controller. */
    name: string;
    /** User-defined layer name, for display only. */
    userName?: string;
    /** CSS colour of the layer. */
    color: string;
    visible: boolean;
    /** True when this layer is isolated. */
    highlighted: boolean;
}

/**
 * The controller that `renderFootprint` returns. A catalog reviewer must
 * inspect the layers of a footprint and measure it before release.
 */
export interface FootprintRenderController extends RenderController {
    /**
     * The layers that the footprint uses, in KiCad UI order. The empty host
     * board has a full default layer stack; those other layers are not
     * included.
     */
    layers(): FootprintLayerState[];
    /** Returns false when the footprint does not use the layer. */
    setLayerVisible(name: string, visible: boolean): boolean;
    /**
     * Isolate one layer, or end the isolation with null. A second call with
     * the isolated layer keeps it isolated. Returns false when the footprint
     * does not use the layer.
     */
    isolateLayer(name: string | null): boolean;
    applyLayerPreset(preset: FootprintLayerPreset): void;
    /**
     * Click two points to measure between them, in millimetres. Pads snap to
     * their centre; Shift places a free point. While the mode is on, a click
     * does not latch or clear a pad probe.
     *
     * The canvas takes clicks only when the render is `selectable`. Without
     * it, turning the mode on does nothing and returns false.
     */
    setMeasureMode(on: boolean): boolean;
    readonly measureMode: boolean;
    /** Clears the points first; leaves the mode on a second call. Returns true when it handled the key. */
    escapeMeasure(): boolean;
}

export interface RenderOptions {
    /** Canvas to render into. A canvas is created when omitted. */
    canvas?: HTMLCanvasElement;
    /** Attach a generated canvas to this element so it receives layout dimensions. */
    container?: HTMLElement;
    /** Whether items can be picked and cross-probed. */
    selectable?: boolean;
    navigation?: Partial<RenderNavigationOptions>;
    onProbe?: (event: ProbeEvent) => void;
    /**
     * Which unit of a multi-unit symbol to draw. Defaults to 1.
     *
     * KiCad splits a multi-unit part (an opamp package, a relay) across units
     * that share one library entry, so a symbol preview is per unit, not per
     * symbol. Ignored by `renderFootprint`.
     */
    unit?: number;
    /**
     * Called after each layer change made through the footprint controller.
     * Ignored except by `renderFootprint`.
     */
    onLayersChange?: (layers: FootprintLayerState[]) => void;
    /**
     * Called when the measure state changes: points, pointer snap, mode on or
     * off. Ignored except by `renderFootprint`.
     */
    onMeasure?: (state: MeasureState) => void;
}

export interface RenderResult<
    TViewer = unknown,
    TController extends RenderController = RenderController,
> {
    canvas: HTMLCanvasElement;
    controller: TController;
    viewer: TViewer;
    dispose(): void;
}
