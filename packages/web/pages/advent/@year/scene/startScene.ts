import {
  clock,
  draw,
  effect,
  frameLoop,
  geometry,
  sampler,
  surface,
  target,
  texture,
} from "vgpu";
import type { Frame, Gpu, Target, Texture } from "vgpu";
import { box } from "vgpu/scene";
import type { AdventDay } from "../adventDays";
import bgShader from "./bg.wgsl";
import copyShader from "./copy.wgsl";
import glassShader from "./glass.wgsl";
import blurShader from "./blur.wgsl";
import chromeShader from "./chrome.wgsl";
import panelsShader from "./panels.wgsl";
import rawShader from "./raw.wgsl";
import rigShader from "./rig.wgsl";

// 試作 6 (spike/advent の spikes/advent/src/g6/main.js) を写したもの。
// 最背面のネオン、中のガラスの箱、最前面の金属の文字を、canvas 1 枚に描く。

export type SceneCell = {
  el: HTMLElement;
  day: number;
  state: AdventDay["state"];
};

export type Scene = {
  // on: 飛び散って箱の奥へ。off: 逆再生で画面の前へ戻す
  scatter(on: boolean): void;
  // 画面の外に出ている間は描かない (トップに埋め込んだ時、スクロールで外れた分)
  pause(on: boolean): void;
  dispose(): void;
};

type Vec2 = [number, number];
type Vec4 = [number, number, number, number];

// 箱の数の上限 (31 日)。bg.wgsl の lights / lightColors と揃える
const MAX_BOXES = 31;
// 光の筋は 箱 × 3 方向。rig.wgsl の beams / beamSrc / colors と揃える
const MAX_BEAMS = MAX_BOXES * 3;
// 文字の数の上限。panels.wgsl の LETTERS と揃える
const MAX_LETTERS = 32;
// 文字が飛び散る (0 → 1) 秒数と、箱の奥で並び直す (1 → 2) 秒数。back は逆再生。
// settle.forward は panels.wgsl の RET と揃える
const ANIM_SEC = {
  scatter: { forward: 2.6, back: 1.2 },
  settle: { forward: 60, back: 1.5 },
};

const FONT_FAMILY = '"Helvetica Neue", "Hiragino Sans", system-ui, sans-serif';

// 文字の組み: 行ごとに右へずらす階段組み。INDENT は行頭のずれ (文字の大きさに対する比)。
// RIGHT の行は、行頭のずれを使わず、塊の右端に揃える
const INDENT = [0, 1.15, 0];
const RIGHT = [false, false, true];

// 金属の文字を描く画像 (アトラス) は画面より横に ATLAS_X 倍広く、文字を 1 字ずつ離して並べる。
// 字間を詰めた組みのまま切り出すと、隣の文字とはみ出し合って形が欠けるため
const ATLAS_X = 1.8;

type TitleLayout = {
  canvas: HTMLCanvasElement;
  glyph: number;
  baselines: number[];
  center: Vec2;
  // rects: アトラスの上の文字の範囲。homes: 画面の上で文字が並ぶ範囲 (大きさは同じ)
  rects: Vec4[];
  homes: Vec4[];
};

const context2d = (c: HTMLCanvasElement) => {
  const ctx = c.getContext("2d");
  if (ctx === null) throw new Error("2D canvas が使えない");
  return ctx;
};

// 文字の組み (画面の上の位置) を決め、アトラスに 1 字ずつ離して白で描く。
// w, h は画面の大きさ (px)。返す canvas の幅は w * ATLAS_X
const drawTitle = (w: number, h: number, lines: string[]): TitleLayout => {
  const c = document.createElement("canvas");
  c.width = Math.round(w * ATLAS_X);
  c.height = h;
  const ctx = context2d(c);
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, c.width, h);
  ctx.fillStyle = "white";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const setFont = (sz: number) => {
    ctx.font = `900 ${sz}px ${FONT_FAMILY}`;
    ctx.letterSpacing = `${-sz * 0.05}px`;
  };
  // 組んだ塊の幅 (行頭のずれを含む) が画面幅の 84% に、高さが 72% に収まる大きさ
  setFont(100);
  const wAt100 = Math.max(
    ...lines.map((l, i) => (INDENT[i] ?? 0) * 100 + ctx.measureText(l).width),
  );
  const size = Math.min(
    (100 * w * 0.84) / wAt100,
    (h * 0.72) / (lines.length * 1.05),
  );
  setFont(size);
  const lh = size * 1.05;
  const bw = Math.max(
    ...lines.map((l, i) => (INDENT[i] ?? 0) * size + ctx.measureText(l).width),
  );
  const left = (w - bw) / 2;
  const top = h / 2 - (lh * lines.length) / 2 + size * 0.74;
  const rects: Vec4[] = [];
  const homes: Vec4[] = [];
  const pad = size * 0.14;
  const gap = size * 0.4;
  let ax = gap;
  lines.forEach((l, i) => {
    const x = RIGHT[i]
      ? left + bw - ctx.measureText(l).width
      : left + (INDENT[i] ?? 0) * size;
    const by = top + i * lh;
    ax = gap;
    for (let j = 0; j < l.length; j++) {
      const ch = l[j];
      const hx = x + ctx.measureText(l.slice(0, j)).width;
      const cw = ctx.measureText(ch).width;
      ctx.fillText(ch, ax, by);
      rects.push([ax - pad, by - size * 0.86, ax + cw + pad, by + size * 0.2]);
      homes.push([hx - pad, by - size * 0.86, hx + cw + pad, by + size * 0.2]);
      ax += cw + gap;
    }
  });
  return {
    canvas: c,
    glyph: size,
    baselines: lines.map((_, i) => top + i * lh),
    center: [
      left + bw / 2,
      top - size * 0.72 + (lh * (lines.length - 1) + size * 0.72) / 2,
    ],
    rects,
    homes,
  };
};

// 画面の座標系をそのまま 3D に使う: 1 単位 = CSS の 1px、x は右、y は上、z は手前。
// カメラは画面の真ん中の手前 DIST に置き、z=0 の面がちょうど画面に重なる画角にする。
const DIST = 1400;

const mul = (a: Float32Array, b: Float32Array) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
  return o;
};

const camera = (w: number, h: number) => {
  const near = 10;
  const far = 5000;
  const f = DIST / (h / 2);
  const p = new Float32Array([
    f / (w / h),
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    far / (near - far),
    -1,
    0,
    0,
    (near * far) / (near - far),
    0,
  ]);
  const pos = [w / 2, -h / 2, DIST];
  const v = new Float32Array([
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    -pos[0],
    -pos[1],
    -pos[2],
    1,
  ]);
  return { vp: mul(p, v), pos };
};

const rotX = (a: number) =>
  new Float32Array([
    1,
    0,
    0,
    0,
    0,
    Math.cos(a),
    Math.sin(a),
    0,
    0,
    -Math.sin(a),
    Math.cos(a),
    0,
    0,
    0,
    0,
    1,
  ]);
const rotY = (a: number) =>
  new Float32Array([
    Math.cos(a),
    0,
    -Math.sin(a),
    0,
    0,
    1,
    0,
    0,
    Math.sin(a),
    0,
    Math.cos(a),
    0,
    0,
    0,
    0,
    1,
  ]);
const rotZ = (a: number) =>
  new Float32Array([
    Math.cos(a),
    Math.sin(a),
    0,
    0,
    -Math.sin(a),
    Math.cos(a),
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
  ]);
const translate = (x: number, y: number) =>
  new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);

const model = (x: number, y: number, rx: number, ry: number, rz: number) =>
  mul(translate(x, y), mul(rotZ(rz), mul(rotY(ry), rotX(rx))));

// 箱ごとに決まる乱数。リロードしても同じ向きになる
const rng = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
};

// 固定長の uniform の配列に詰める。足りない分は fill で埋める
const padTo = <T>(list: T[], n: number, fill: T): T[] =>
  Array.from({ length: n }, (_, i) => list[i] ?? fill);

// 2D canvas の中身を GPU の画像に写す
const uploadCanvas = (gpu: Gpu, cv: HTMLCanvasElement): Texture => {
  const size: Vec2 = [cv.width, cv.height];
  const tex = texture(gpu, {
    kind: "2d",
    size,
    format: "rgba8unorm",
    usage: ["texture_binding", "copy_dst", "render_attachment"],
  });
  gpu.gpu.queue.copyExternalImageToTexture(
    { source: cv },
    { texture: tex.gpu },
    size,
  );
  return tex;
};

// target の型は destroy を出していないが、offscreen の target は持っている
const destroyTarget = (t: Target) => {
  if ("destroy" in t && typeof t.destroy === "function") t.destroy();
};

// 箱の数字: 0〜9 を横に並べた画像。白いペンキで箱の面に貼る
const digitTexture = (gpu: Gpu) => {
  const cw = 128;
  const ch = 180;
  const cv = document.createElement("canvas");
  cv.width = cw * 10;
  cv.height = ch;
  const x = context2d(cv);
  x.fillStyle = "black";
  x.fillRect(0, 0, cv.width, ch);
  x.fillStyle = "white";
  x.textAlign = "center";
  x.textBaseline = "middle";
  // 数字はマスの幅いっぱいに横を詰めて描く (マスの間の余白が、そのまま字間になる)
  x.font = `900 ${ch * 0.98}px ${FONT_FAMILY}`;
  const widest = Math.max(
    ...[...Array(10).keys()].map((d) => x.measureText(String(d)).width),
  );
  const sx = (cw * 0.94) / widest;
  for (let d = 0; d < 10; d++) {
    x.save();
    x.translate(cw * (d + 0.5), ch * 0.53);
    x.scale(sx, 1);
    x.fillText(String(d), 0, 0);
    x.restore();
  }
  return uploadCanvas(gpu, cv);
};

// 箱ごとの光の色
const PALETTE: [number, number, number][] = [
  [1.0, 1.0, 1.0], // 白 (R + G + B)
  [1.0, 0.9, 0.15], // 黄 (R + G)
  [1.0, 0.15, 0.85], // マゼンタ (R + B)
  [0.15, 0.9, 1.0], // シアン (G + B)
  [1.0, 0.5, 0.15], // 橙 (R + 少し G)
  [0.55, 0.25, 1.0], // 紫 (B + 少し R)
  [0.25, 1.0, 0.4], // 緑
  [1.0, 0.2, 0.25], // 赤
];
// 数字の面ごとの、その面が正面 (画面の手前) を向き、数字が正立する向き (x / y / z 軸まわりの角度)
const FACE_FRONT: [number, number, number][] = [
  [0, -Math.PI / 2, 0], // +x
  [0, Math.PI / 2, 0], // -x
  [Math.PI / 2, 0, 0], // +y
  [-Math.PI / 2, 0, 0], // -y
  [0, 0, 0], // +z
  [0, Math.PI, 0], // -z
];
// 照明機材: 画面の外の左に 2 台、右に 2 台、下に 4 台 (描かない)。向きは毎フレームなめらかに狙いへ寄せる
const FIXTURES: Vec2[] = [
  [-0.08, 0.32],
  [-0.08, 0.72],
  [1.08, 0.32],
  [1.08, 0.72],
  [0.14, 1.12],
  [0.38, 1.12],
  [0.62, 1.12],
  [0.86, 1.12],
];
// 機材の方向 (0 = 左、1 = 右、2 = 下) と、方向ごとの光の色
const FIX_GROUP = [0, 0, 1, 1, 2, 2, 2, 2];
const FIX_CHANNEL: [number, number, number][] = [
  [0, 1, 0], // 左は G
  [0, 0, 1], // 右は B
  [1, 0, 0], // 下は R
];

/**
 * cells: 各マスの要素・番号・状態。箱は el の上半分の真ん中に置く (最大 31)。
 * title: 金属の文字の行 (["COUNTDOWN", "CALENDAR", "<年>"])。
 */
export const startScene = async (
  gpu: Gpu,
  canvas: HTMLCanvasElement,
  allCells: SceneCell[],
  title: string[],
  // 描画を続けられなくなった (device lost・frame が投げた) ときに 1 回だけ呼ぶ。
  // dispose した後は呼ばない
  onFail: (reason: unknown) => void,
): Promise<Scene> => {
  const cells = allCells.slice(0, MAX_BOXES);
  const s = surface(gpu, canvas, { dpr: [1, 2] });
  const linearS = sampler(gpu, {
    minFilter: "linear",
    magFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const lights: Vec4[] = cells.map(() => [0, 0, 0, 1]);
  let bgTarget = target(gpu, { size: s.size, format: "rgba16float" });
  let sceneTarget = target(gpu, {
    size: s.size,
    format: "rgba16float",
    depth: true,
  });
  // 奥に戻った文字。ネオンの背景はこの上に光を重ねるので、文字はネオンの後ろに見える
  let underTarget = target(gpu, { size: s.size, format: "rgba16float" });
  // 金属の文字の画像 (透明な所は alpha 0)
  const atlasPx = (): Vec2 => [Math.round(s.size[0] * ATLAS_X), s.size[1]];
  let chromeTarget = target(gpu, { size: atlasPx(), format: "rgba16float" });

  // 文字の大きさ・行・文字ごとの板 (CSS px)
  let glyph = 100;
  let baselines: Vec4 = [0, 0, 0, 2];
  let rects: Vec4[] = [];
  let homes: Vec4[] = [];
  let center: Vec2 = [0, 0];

  // 文字の形: CSS px の半分の解像度で描いてぼかす (液体の面は細部を要らない)
  const fieldSize = (): Vec2 => [
    Math.max(2, Math.floor((innerWidth * ATLAS_X) / 2)),
    Math.max(2, Math.floor(innerHeight / 2)),
  ];
  let fsz = fieldSize();
  const mkField = () => {
    const mask = uploadCanvas(
      gpu,
      drawTitle(fsz[0] / ATLAS_X, fsz[1], title).canvas,
    );
    // 白で出す文字は画面の解像度で描く
    const layout = drawTitle(s.size[0], s.size[1], title);
    const k = s.size[0] / innerWidth;
    glyph = layout.glyph / k;
    const bl = layout.baselines.map((y) => y / k);
    baselines = [bl[0] ?? 0, bl[1] ?? 0, bl[2] ?? 0, title.length - 1];
    rects = layout.rects.map((r) => r.map((v) => v / k) as Vec4);
    homes = layout.homes.map((r) => r.map((v) => v / k) as Vec4);
    center = [layout.center[0] / k, layout.center[1] / k];
    const sharp = uploadCanvas(gpu, layout.canvas);
    const a = target(gpu, { size: fsz, format: "rgba8unorm" });
    const b = target(gpu, { size: fsz, format: "rgba8unorm" });
    return { mask, a, b, sharp };
  };
  let fieldT = mkField();
  const blurH = effect(gpu, blurShader);
  const blurV = effect(gpu, blurShader);
  // ぼかしの半径 (field の px)。金属の文字の面取りの幅になる
  const BLUR = 5;
  const bindBlur = () => {
    const texel = [1 / fsz[0], 1 / fsz[1]];
    blurH.set({
      blur: { texel, dir: [1, 0], radius: BLUR },
      src: fieldT.mask,
      samp: linearS,
    });
    blurV.set({
      blur: { texel, dir: [0, 1], radius: BLUR },
      src: fieldT.a,
      samp: linearS,
    });
  };
  let needBlur = true;
  const chromeFx = effect(gpu, chromeShader);
  // 文字ごとの板: 同じ shader で「箱の奥」と「画面の前」の 2 回描く
  const mkPanels = () =>
    draw(gpu, {
      shader: panelsShader,
      vertices: 6,
      // 文字 32 × 厚みの層 40 (panels.wgsl の LETTERS / SLICES と揃える)
      instances: MAX_LETTERS * 40,
      blend: "premultiplied",
    });
  const panelsBack = mkPanels();
  const panelsFront = mkPanels();
  const rawScene = draw(gpu, { shader: rawShader, vertices: 3 });
  // 照明機材と光の筋 (箱の手前に重ねる)
  const rig = draw(gpu, {
    shader: rigShader,
    vertices: 3,
    blend: "premultiplied",
  });

  const bg = effect(gpu, bgShader, {
    set: {
      params: {
        time: 0,
        aspect: s.size[0] / s.size[1],
        mouse: [0.7, 0.3],
        res: s.size,
        lights: padTo<Vec4>([], MAX_BOXES, [0, 0, 0, 1]),
        lightColors: padTo<Vec4>([], MAX_BOXES, [0, 0, 0, 1]),
      },
      under: underTarget,
      under_samp: linearS,
    },
  });
  const copy = draw(gpu, {
    shader: copyShader,
    vertices: 3,
    depth: { write: false, compare: "always" },
  });
  copy.set({ src: bgTarget, samp: linearS });

  const cube = geometry(gpu, box({ size: 1 }));
  const digitTex = digitTexture(gpu);
  const glasses = cells.map(() => {
    const d = draw(gpu, { shader: glassShader, geometry: cube, cull: "back" });
    d.set({ scene_tex: bgTarget, scene_samp: linearS, digits: digitTex });
    return d;
  });

  bindBlur();
  const bindTitle = () => {
    chromeFx.set({
      scene: bgTarget,
      field: fieldT.b,
      sharp: fieldT.sharp,
      samp: linearS,
    });
    panelsBack.set({ tex: chromeTarget, samp: linearS });
    panelsFront.set({ tex: chromeTarget, samp: linearS });
    rawScene.set({ src: sceneTarget, samp: linearS });
  };
  bindTitle();

  s.onResize(() => {
    [bgTarget, sceneTarget, underTarget, chromeTarget].forEach(destroyTarget);
    bgTarget = target(gpu, { size: s.size, format: "rgba16float" });
    sceneTarget = target(gpu, {
      size: s.size,
      format: "rgba16float",
      depth: true,
    });
    underTarget = target(gpu, { size: s.size, format: "rgba16float" });
    bg.set({ under: underTarget });
    chromeTarget = target(gpu, { size: atlasPx(), format: "rgba16float" });
    fieldT.mask.destroy();
    destroyTarget(fieldT.a);
    destroyTarget(fieldT.b);
    fieldT.sharp.destroy();
    fsz = fieldSize();
    fieldT = mkField();
    bindBlur();
    bindTitle();
    needBlur = true;
    copy.set({ src: bgTarget });
    glasses.forEach((g) => g.set({ scene_tex: bgTarget }));
    bg.set({ params: { aspect: s.size[0] / s.size[1], res: s.size } });
  });

  // 箱ごとの向き (数字の面がこちらを向いて正立した所から少しだけ傾ける)・揺れの速さ・光の色。
  // 時間とともにゆっくり回っていくのは、フレームごとの揺れと回転で付く
  const poses = cells.map((_, i) => {
    const r = rng(i * 7919 + 101);
    const face = Math.floor(r() * 6);
    const [bx, by, bz] = FACE_FRONT[face];
    return {
      rx: bx + (r() - 0.5) * 0.7,
      ry: by + (r() - 0.5) * 0.8,
      rz: bz + (r() - 0.5) * 0.5,
      speed: 0.15 + r() * 0.25,
      phase: r() * 10,
      face,
      color: PALETTE[Math.floor(r() * PALETTE.length)],
    };
  });
  const lightColors = padTo<Vec4>(
    poses.map((p) => [...p.color, 1]),
    MAX_BOXES,
    [0, 0, 0, 1],
  );
  const fixAim = FIXTURES.map(([fx, fy]) => Math.atan2(0.5 - fy, 0.5 - fx));
  const fixPower = FIXTURES.map(() => 0);
  const level = cells.map((c) => (c.state === "today" ? 0.3 : 0));
  let mouse: Vec2 = [0.7, 0.3];
  let mouseT: Vec2 = [0.7, 0.3];
  const onPointerMove = (e: PointerEvent) => {
    mouseT = [e.clientX / innerWidth, e.clientY / innerHeight];
  };
  addEventListener("pointermove", onPointerMove);
  const time = clock(gpu);
  let prev = 0;
  // 文字の動き: 0 = 画面の前で並んでいる、1 = 飛び散った、2 = 箱の奥で並び直した。
  // 0 → 1 は 2.6 秒、1 → 2 は 60 秒 (1 字ずつ)。戻すときは逆再生
  let anim = 0;
  let animWant = 0;

  let disposed = false;
  let failed = false;
  const fail = (reason: unknown) => {
    if (disposed || failed) return;
    failed = true;
    onFail(reason);
  };
  // dispose (gpu.dispose) でも device は lost になるが、そのときは disposed が立っている
  void gpu.lost.then(fail);

  let paused = false;
  const loop = frameLoop(gpu, (f) => {
    // タブが裏に回っている間と、画面の外に出ている間は何も描かない
    if (document.hidden || paused) return;
    try {
      drawFrame(f);
    } catch (e) {
      // 投げ直すと vgpu がこの frame を取り消して loop を止める。
      // 後始末は loop の外 (次の task) で
      setTimeout(() => fail(e));
      throw e;
    }
  });

  function drawFrame(f: Frame) {
    const t = time.time;
    const dt = Math.max(0, Math.min(0.05, t - prev));
    prev = t;
    mouse = [
      mouse[0] + (mouseT[0] - mouse[0]) * 0.25,
      mouse[1] + (mouseT[1] - mouse[1]) * 0.25,
    ];
    const W = innerWidth;
    const H = innerHeight;
    const cam = camera(W, H);
    {
      // 散る (0 → 1) は 2.6 秒。戻り (1 → 2) は 1 字ずつ超スローに 60 秒。逆再生は速く
      const phase = anim < 1 ? ANIM_SEC.scatter : ANIM_SEC.settle;
      const seconds = animWant ? phase.forward : phase.back;
      anim = Math.max(
        0,
        Math.min(2, anim + ((animWant ? 1 : -1) * dt) / seconds),
      );
    }

    // 箱ごと: x, y (CSS px)、大きさ、光の強さ
    const boxes: Vec4[] = [];
    cells.forEach((c, i) => {
      const r = c.el.getBoundingClientRect();
      const size = r.width * 0.56;
      const x = r.left + r.width / 2;
      const y = r.top + r.width * 0.5;
      // 光は 0.25 秒ほどで点き、ゆっくり消える。
      // hover はイベントで持たず、毎フレーム :hover を読む。マウスを止めたままスクロールすると
      // pointerleave が来ないことがあり、前の箱に光が残るため
      const on =
        c.state === "done" &&
        (c.el.matches(":hover, :focus-visible") ||
          c.el.hasAttribute("data-lit"));
      // 今日の箱は弱い光で脈打つ
      const pulse = 0.32 + 0.12 * Math.sin(t * 2.2);
      const want = c.state === "today" ? pulse : Number(on);
      const k = want > level[i] ? 6 : 2.5;
      level[i] += (want - level[i]) * Math.min(1, dt * k);
      const lit = level[i];
      const p = poses[i];
      // ばらばらの向きのまま、ゆっくり転がるように揺らす。光が当たると少し回る
      const rx = p.rx + 0.25 * Math.sin(t * p.speed + p.phase) + lit * 0.4;
      const ry = p.ry + t * p.speed * 0.3 + lit * 0.6;
      const rz = p.rz + 0.2 * Math.sin(t * p.speed * 0.8 + p.phase * 2);
      glasses[i].set({
        glass: {
          view_projection: cam.vp,
          model: model(x, -y, rx, ry, rz),
          camera_position: cam.pos,
          ior: 1.5,
          size,
          light: lit,
          murk: c.state === "future" ? 1 : 0,
          dispersion_spread: 0.12,
          num: c.day,
          face: p.face,
          tint: p.color,
        },
      });
      boxes[i] = [x, y, size, lit];
      // スポットライトは立方体の少し上、後ろに置く
      lights[i] = [
        x / W,
        (y - size * 0.15) / H,
        lit,
        size * 0.9 * (s.size[0] / W),
      ];
    });
    bg.set({
      params: {
        time: t,
        mouse,
        lights: padTo<Vec4>(lights, MAX_BOXES, [0, 0, 0, 1]),
        lightColors,
      },
    });

    // 照明機材: 左は G、右は B、下は R の光しか出さない。箱には 3 方向から同時に当てて、
    // 重なった所で箱の色に混ざる (箱の色の r / g / b がそれぞれの強さ)。
    // 箱ごとに、各方向で一番近い機材が担当する。機材は担当の中で一番明るい箱を狙う
    const fixPos: Vec2[] = FIXTURES.map(([fx, fy]) => [fx * W, fy * H]);
    const nearestIn = (g: number, x: number, y: number) => {
      let best = -1;
      let bd = Infinity;
      fixPos.forEach(([fx, fy], j) => {
        if (FIX_GROUP[j] !== g) return;
        const d = Math.hypot(x - fx, y - fy);
        if (d < bd) {
          bd = d;
          best = j;
        }
      });
      return best;
    };
    // 光の筋は 箱 × 3 方向。beamSrc[k] = 機材、k = 箱 * 3 + 方向
    const beamSrc: number[] = [];
    boxes.forEach(([x, y]) => {
      for (let g = 0; g < 3; g++) beamSrc.push(nearestIn(g, x, y));
    });
    fixPos.forEach(([fx, fy], j) => {
      let pick = -1;
      let pl = 0.02;
      boxes.forEach((b, i) => {
        if (beamSrc[i * 3 + FIX_GROUP[j]] === j && b[3] > pl) {
          pl = b[3];
          pick = i;
        }
      });
      // 狙う向き: 担当の箱、無ければ画面の真ん中あたりをゆっくり見回す
      const [tx, ty] =
        pick >= 0
          ? boxes[pick]
          : [
              W * (0.5 + 0.25 * Math.sin(t * 0.2 + j * 1.7)),
              H * (0.5 + 0.2 * Math.cos(t * 0.17 + j)),
            ];
      const aim = Math.atan2(ty - fy, tx - fx);
      let da = aim - fixAim[j];
      da = Math.atan2(Math.sin(da), Math.cos(da));
      fixAim[j] += da * Math.min(1, dt * (pick >= 0 ? 7 : 1.5));
      fixPower[j] += ((pick >= 0 ? pl : 0) - fixPower[j]) * Math.min(1, dt * 8);
    });
    // 機材がまだ向ききっていない間は、光の筋も弱い (向いた分だけ当たる)
    const beams: Vec4[] = [];
    const beamColors: Vec4[] = [];
    boxes.forEach(([x, y, size, lit], i) => {
      const col = poses[i].color;
      for (let g = 0; g < 3; g++) {
        const j = beamSrc[i * 3 + g];
        const [fx, fy] = fixPos[j];
        const a = Math.atan2(y - fy, x - fx) - fixAim[j];
        const off = Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));
        // 左 = G、右 = B、下 = R
        const ch = FIX_CHANNEL[g];
        const amount = col[0] * ch[0] + col[1] * ch[1] + col[2] * ch[2];
        beams.push([
          x,
          y,
          size * 0.75,
          lit * amount * Math.max(0, 1 - off / 0.35),
        ]);
        beamColors.push([...ch, 1]);
      }
    });
    rig.set({
      rig: {
        viewport: [W, H],
        time: t,
        dpr: s.size[0] / W,
        fixtures: fixPos.map(([x, y], j) => [x, y, fixAim[j], fixPower[j]]),
        fixColors: FIXTURES.map((_, j) => [...FIX_CHANNEL[FIX_GROUP[j]], 1]),
        beams: padTo<Vec4>(beams, MAX_BEAMS, [0, 0, 0, 0]),
        beamSrc: padTo<Vec4>(
          beamSrc.map((j) => [j, 0, 0, 0]),
          MAX_BEAMS,
          [0, 0, 0, 0],
        ),
        colors: padTo<Vec4>(beamColors, MAX_BEAMS, [0, 0, 0, 0]),
      },
    });

    if (needBlur) {
      f.pass(fieldT.a, blurH);
      f.pass(fieldT.b, blurV);
      needBlur = false;
    }
    // 金属の文字の画像。映り込みは背景のネオン (1 つ前のフレーム) から
    chromeFx.set({
      chrome: {
        viewport: [W * ATLAS_X, H],
        time: t,
        glyph,
        mouse: [mouse[0] * W, mouse[1] * H],
        baselines,
      },
    });
    f.pass({ target: chromeTarget, clear: [0, 0, 0, 0] }, chromeFx);
    const rectList = padTo<Vec4>(rects, MAX_LETTERS, [0, 0, 0, 0]);
    const homeList = padTo<Vec4>(homes, MAX_LETTERS, [0, 0, 0, 0]);
    const panelParams = (layer: number) => ({
      panels: {
        viewport: [W, H],
        atlas: [W * ATLAS_X, H],
        center,
        anim,
        layer,
        count: Math.min(rects.length, MAX_LETTERS),
        time: t,
        rects: rectList,
        homes: homeList,
      },
    });
    panelsBack.set(panelParams(1));
    panelsFront.set(panelParams(0));
    // 奥: 奥へ戻った文字を描いてから、その上にネオンの光を重ねる (文字はネオンの後ろ)
    f.pass({ target: underTarget, clear: [0, 0, 0, 0] }, (pass) => {
      if (anim >= 1) pass.draw(panelsBack);
    });
    f.pass(bgTarget, bg);
    // 中: 箱 (奥の層ごと屈折させる)
    f.pass({ target: sceneTarget, clear: [0, 0, 0, 1] }, (pass) => {
      pass.draw(copy);
      glasses.forEach((g) => pass.draw(g));
    });
    // 前: 画面の前にある文字
    f.pass({ target: s, clear: [0, 0, 0, 1] }, (pass) => {
      pass.draw(rawScene);
      pass.draw(rig);
      if (anim < 1) pass.draw(panelsFront);
    });
  }

  return {
    scatter: (on) => {
      animWant = on ? 1 : 0;
    },
    pause: (on) => {
      paused = on;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      loop.stop();
      removeEventListener("pointermove", onPointerMove);
      gpu.dispose();
    },
  };
};
