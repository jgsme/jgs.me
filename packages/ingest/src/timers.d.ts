// @jigsaw/media/size は未代入 (undefined) のままの timer を clearTimeout に渡すが、
// lib に DOM の無いここでは workers-types の number | null しか受けない。
declare function clearTimeout(timeoutId: number | undefined): void;
