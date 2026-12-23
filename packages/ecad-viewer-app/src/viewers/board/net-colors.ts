import { Color } from "../../base/color";

/** What the copper's colours tell apart. */
export type CopperColorMode = "layer" | "net";

/** Copper on a ground net, which is most of a board and rarely the question. */
const GROUND = Color.from_css("#9aa0a8");
/** Copper on no net, or on a pin left unconnected. */
const NO_NET = Color.from_css("#5f656e");

const GROUND_NAME =
    /^(?:[a-z0-9]{1,8}_)?(?:[a-z]{0,2}gnd[a-z]{0,4}|vss[a-z]{0,2}|earth|chassis)(?:[_-]?[a-z0-9]{1,8})?$/i;

/** Lightness steps, so that two nets of a like hue may still differ. */
const LIGHTNESS = [0.66, 0.73, 0.8] as const;
const CHROMA = 0.17;

/** Successive multiples of it, modulo one, stay as far apart as they can. */
const GOLDEN = 0.6180339887498949;

/** FNV-1a. */
function hash(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    }
    return h >>> 0;
}

/** Whether a net's name says it is a ground. */
export function is_ground_net(name: string): boolean {
    return GROUND_NAME.test(name.slice(name.lastIndexOf("/") + 1));
}

/**
 * A net's colour, from its name alone: the same on every load and revision,
 * whatever other nets the board has. Numbers in a name step the hue, so the
 * members of a bus, which run side by side, do not look alike.
 */
export function net_color(name: string | undefined): Color {
    if (!name || name.startsWith("unconnected-")) return NO_NET;
    if (is_ground_net(name)) return GROUND;

    let steps = 0;
    let weight = 0;
    const stem = name.replace(/\d+/g, (digits) => {
        steps += ++weight * (Number(digits) % 10007);
        return "#";
    });
    const h = hash(stem);
    const hue = (h / 2 ** 32 + steps * GOLDEN) % 1;
    const lightness = LIGHTNESS[(h + steps) % LIGHTNESS.length]!;
    return oklch(lightness, CHROMA, hue * 2 * Math.PI);
}

/** An OKLCH colour, less saturated where sRGB cannot show it as asked. */
function oklch(l: number, chroma: number, hue: number): Color {
    for (let c = chroma; ; c -= 0.01) {
        const a = c * Math.cos(hue);
        const b = c * Math.sin(hue);
        const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
        const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
        const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
        const rgb = [
            4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
            -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
            -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
        ];
        if (c > 0 && rgb.some((v) => v < 0 || v > 1)) continue;
        const [r, g, blue] = rgb.map((v) => {
            const x = Math.max(0, Math.min(1, v));
            return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
        });
        return new Color(r!, g!, blue!, 1);
    }
}
