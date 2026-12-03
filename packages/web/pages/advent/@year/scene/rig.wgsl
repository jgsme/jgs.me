// 画面の外 (左右と下) にある照明機材から、箱へ伸びる光の筋。箱の手前に足し算で重ねる。
// 機材そのものは描かない。機材は首を振って狙った箱へ向き、箱の色で光の筋を当てる

struct Rig {
  viewport: vec2f,
  time: f32,
  dpr: f32,
  fixtures: array<vec4f, 8>,   // 機材ごと: xy = 首の付け根 (CSS px)、z = 向き (ラジアン)、w = 点き具合
  fixColors: array<vec4f, 8>,  // 機材ごとの光の色
  beams: array<vec4f, 93>,     // 箱 × 3 方向: xy = 狙う所 (CSS px)、z = 光の当たる半径、w = 強さ
  beamSrc: array<vec4f, 93>,   // x = 光を当てる機材の番号
  colors: array<vec4f, 93>,    // 光の色 (左 G / 右 B / 下 R)
}
@group(0) @binding(0) var<uniform> rig: Rig;

struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f }

@vertex fn vs_main(@builtin(vertex_index) i: u32) -> Out {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: Out;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = vec2f(p[i].x * 0.5 + 0.5, 0.5 - p[i].y * 0.5);
  return o;
}

fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x), u.y);
}

// 回転した角丸の長方形までの距離
fn sd_box(p: vec2f, c: vec2f, ang: f32, half: vec2f, r: f32) -> f32 {
  let d = p - c;
  let cs = cos(ang);
  let sn = sin(ang);
  let q = vec2f(d.x * cs + d.y * sn, -d.x * sn + d.y * cs);
  let a = abs(q) - half + r;
  return length(max(a, vec2f(0.0))) + min(max(a.x, a.y), 0.0) - r;
}

// 機材の頭の大きさ (CSS px)
const HEAD = vec2f(56.0, 34.0);

fn head_center(f: vec4f) -> vec2f {
  return f.xy + vec2f(cos(f.z), sin(f.z)) * 22.0;
}
fn lens_center(f: vec4f) -> vec2f {
  return f.xy + vec2f(cos(f.z), sin(f.z)) * (22.0 + HEAD.x);
}

@fragment fn fs_main(in: Out) -> @location(0) vec4f {
  let p = in.uv * rig.viewport;
  let t = rig.time;
  var light = vec3f(0.0);

  // 光の筋: 機材のレンズから箱へ、だんだん広がる円錐
  for (var i = 0; i < 93; i++) {
    let b = rig.beams[i];
    if (b.w <= 0.01) { continue; }
    let fi = i32(rig.beamSrc[i].x);
    let src = lens_center(rig.fixtures[fi]);
    let to = b.xy - src;
    let L = length(to);
    let d = to / max(L, 1.0);
    let rel = p - src;
    let along = dot(rel, d);
    if (along < 0.0 || along > L * 1.25) { continue; }
    let perp = abs(rel.x * d.y - rel.y * d.x);
    let k = along / L;
    let r = mix(14.0, b.z, k);
    let cone = 1.0 - smoothstep(r * 0.55, r * 1.05, perp);
    // 筋の中の漂う埃
    let dust = 0.75 + 0.5 * vnoise(p * 0.02 + vec2f(t * 0.3, -t * 0.2));
    // 箱を過ぎると弱まる。根元はまぶしい
    let past = 1.0 - smoothstep(1.0, 1.25, k);
    let root = 1.0 + 2.5 * exp(-along / 40.0);
    let col = rig.colors[i].rgb;
    light += col * cone * dust * past * root * b.w * 0.42;
    // 箱に当たった所の照り
    light += col * exp(-length(p - b.xy) / (b.z * 0.9)) * b.w * 0.35;
  }

  return vec4f(light, 0.0);
}
