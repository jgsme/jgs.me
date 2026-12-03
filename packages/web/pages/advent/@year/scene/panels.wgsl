// 文字ごとの板。chrome.wgsl が描いた金属の文字の画像から、自分の文字の範囲だけを切り出して貼る。
// 板は厚みのある金属の塊として描く: 同じ文字の形を奥行き方向に SLICES 枚重ねて押し出し、
// 3D で回して遠近をつける。インスタンスは「文字 × 層」で、層は奥から順に描く。
// anim が 0 で元の位置 (画面の前)。0 → 1 で四方へ飛び散り、回りながら手前へ迫る。
// 1 → 2 で、箱の奥の層で元の並びに戻る (少し小さく、少し暗く)。
// 同じ shader を「前」と「奥」の 2 つの描画に使い、layer で自分の出番を決める
struct Panels {
  viewport: vec2f,
  center: vec2f,        // 文字の塊の真ん中 (CSS px)
  anim: f32,
  layer: f32,           // 0 = 前に貼る描画、1 = 箱の奥に貼る描画
  count: f32,
  time: f32,
  atlas: vec2f,              // 金属の文字の画像 (アトラス) の大きさ (CSS px)
  rects: array<vec4f, 32>,   // アトラスの上の各文字の範囲 (CSS px): x0, y0, x1, y1
  homes: array<vec4f, 32>,   // 画面の上で各文字が並ぶ範囲 (CSS px)
}
@group(0) @binding(0) var<uniform> panels: Panels;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,         // 元の位置 (画像の上の座標)
  @location(1) @interpolate(flat) rect: vec4f,
  @location(2) shade: f32,
  @location(3) @interpolate(flat) side: f32,   // 0 = 表の面、1 = 側面 (押し出した厚み)、2 = 裏の面
}

const SLICES: u32 = 40u;
const LETTERS: u32 = 32u;

fn hash(n: f32) -> f32 { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }

// 飛び散る動き。出だしの勢いを抑え (3 乗 → 2 乗弱)、遠くまでゆっくり流れていく
fn ease_out(t: f32) -> f32 { return 1.0 - pow(1.0 - t, 1.5); }
fn ease_in_out(t: f32) -> f32 { return select(1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0, 4.0 * t * t * t, t < 0.5); }

@vertex fn vs_main(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> Out {
  var o: Out;
  let li = ii % LETTERS;           // 文字
  let k = ii / LETTERS;            // 描く順番 (0 が最初 = いちばん奥)
  let i = f32(li);
  let ra = panels.rects[li];
  let rc = panels.homes[li];
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));
  let corner = corners[vi];
  let rest = mix(rc.xy, rc.zw, corner);
  let c = (rc.xy + rc.zw) * 0.5;
  let a = panels.anim;
  // 自分の出番でなければ、画面の外に潰す
  let front = (a < 1.0);
  let back = (a >= 1.0);
  let mine = select(front, back, panels.layer > 0.5) && (i < panels.count);
  if (!mine) {
    o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    return o;
  }
  // 飛び散った姿: 真ん中から外へ、文字ごとにばらばらの距離・回転・裏返り・大きさ
  let away = normalize(c - panels.center + (vec2f(hash(i), hash(i + 7.0)) - 0.5) * 600.0);
  // 画面の外まで大きく吹き飛ぶ。何周も回って裏返り、手前へ迫るように大きくなる
  // 散り終わりには必ず画面の外に出る距離 (画面の対角線ぶん以上)。大きくなった文字の幅も見込む
  let dist = length(panels.viewport) * (1.05 + 0.45 * hash(i + 3.0));
  let spin = (hash(i + 11.0) - 0.5) * 14.0;
  let flip = (hash(i + 17.0) - 0.5) * 18.0;          // 板が横に裏返る (幅が cos で縮む)
  let grow = 1.4 + 1.6 * hash(i + 23.0);
  let e = ease_out(clamp(a, 0.0, 1.0));
  // 戻りは 1 字ずつ、ばらばらの順番で。2 段に分ける:
  //   入る (ENTER 秒): 画面の外から、元の位置の近く (NEAR) までサッと入ってくる
  //   収まる (SETTLE 秒): そこから元の位置へ、とてもゆっくり
  // 文字の出番は、最初の字が戻り始めてすぐ、最後の字は STAGGER 秒後
  let RET = 60.0;        // 1 → 2 の長さ (秒)。startScene.ts と揃える
  let ENTER = 1.2;
  let SETTLE = 25.0;
  let STAGGER = 30.0;
  let key = hash(i + 41.0);
  var rank = 0.0;
  for (var j = 0; j < 32; j++) {
    let fj = f32(j);
    if (fj >= panels.count) { break; }
    let kj = hash(fj + 41.0);
    if (kj < key || (kj == key && fj < i)) { rank += 1.0; }
  }
  let t0 = select(0.0, rank / (panels.count - 1.0) * STAGGER, panels.count > 1.0);
  let tr = (a - 1.0) * RET - t0;
  let qT = 1.0 - pow(1.0 - clamp(tr / ENTER, 0.0, 1.0), 3.0);
  let sT = 1.0 - pow(1.0 - clamp((tr - ENTER) / SETTLE, 0.0, 1.0), 2.5);
  let rgo = 0.55 * qT + 0.45 * sT;   // 回転や大きさは、2 段を通してほどける
  let rgo2 = rgo;
  // 戻り先 (奥の層) は、塊の真ん中に向かって少し縮める
  let backScale = 0.92;
  let backC = panels.center + (c - panels.center) * backScale;
  let kick = sin(clamp(a, 0.0, 1.0) * 3.14159) * 0.25;
  var center = c + away * dist * e;
  var rot = spin * e;
  var fl = flip * e;
  var sc = mix(1.0, grow, e) + kick;
  if (a > 1.0) {
    let ex = c + away * dist;
    // 収まる手前の位置: 元の位置から、飛んでいった向きに少しずれた所
    let near = backC + away * panels.viewport.y * 0.18;
    center = mix(mix(ex, near, qT), backC, sT);
    rot = spin * (1.0 - rgo);
    fl = flip * (1.0 - rgo);
    sc = mix(grow, backScale, rgo);
    // 戻ったあとは、自分の位置のまわりで自由に漂う。収まり具合 (sT) に合わせて動きが立ち上がる
    let t = panels.time;
    let ph = hash(i + 51.0) * 100.0;
    let sp = 0.6 + 0.8 * hash(i + 53.0);
    let g = (rc.w - rc.y);
    center += vec2f(
      sin(t * 0.37 * sp + ph) + 0.5 * sin(t * 0.83 * sp + ph * 1.7),
      cos(t * 0.29 * sp + ph * 1.3) + 0.5 * sin(t * 0.71 * sp + ph * 0.6),
    ) * g * 0.09 * sT;
    rot += sin(t * 0.23 * sp + ph) * 0.12 * sT;
    fl += sin(t * 0.31 * sp + ph * 2.1) * 0.35 * sT;
    // ときどき 1 回転する: 文字ごとの周期 (11〜25 秒) の中の 1.6 秒だけ
    let period = 11.0 + 14.0 * hash(i + 57.0);
    let ct = fract((t + ph) / period) * period;
    let turn = smoothstep(0.0, 1.6, ct);
    let axis = hash(i + 59.0);
    rot += select(0.0, turn * 6.2831853, axis < 0.35) * sT;
    fl += select(0.0, turn * 6.2831853, axis >= 0.35) * sT;
  }
  // 3D の向き: x 軸まわりの傾き → y 軸まわりの裏返り → 画面内の回転
  let tilt = (hash(i + 29.0) - 0.5) * 7.0 * select(e, 1.0 - clamp(rgo2, 0.0, 1.0), a > 1.0);
  let cy = cos(fl);
  let sy = sin(fl);
  let cx = cos(tilt);
  let sx = sin(tilt);
  let cz = cos(rot);
  let sz = sin(rot);
  let rotate = mat3x3f(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
  let rotY = mat3x3f(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  let rotZ = mat3x3f(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0);
  let R = rotZ * rotY * rotate;
  // 手前を向いた法線 (z は画面の手前が正)
  let n = R * vec3f(0.0, 0.0, 1.0);
  // 厚み: 文字の高さの 16%。大きくなった分だけ厚くなる
  let thick = (rc.w - rc.y) * 0.16 * sc;
  // 層の並び: 表の面が手前を向いていれば、裏 (奥) から描く。裏返っていれば表から描く
  let kk = select(k, SLICES - 1u - k, n.z > 0.0);
  let slice = f32(kk) / f32(SLICES - 1u);     // 0 = 表、1 = 裏
  // 画面の y は下向きなので、3D (y 上向き) との間で反転する
  let l3 = vec3f((rest.x - c.x) * sc, -(rest.y - c.y) * sc, -thick * slice);
  let w3 = R * l3;
  // 遠近: 画面の中心から見る。手前 (z が大きい) ほど大きく
  let F = panels.viewport.y * 1.6;
  let persp = F / max(F - w3.z, 1.0);
  let sc0 = panels.viewport * 0.5;
  let p3 = center + vec2f(w3.x, -w3.y);
  let pos = sc0 + (p3 - sc0) * persp;
  let ndc = vec2f(pos.x / panels.viewport.x * 2.0 - 1.0, 1.0 - pos.y / panels.viewport.y * 2.0);
  o.pos = vec4f(ndc, 0.0, 1.0);
  o.uv = mix(ra.xy, ra.zw, corner) / panels.atlas;
  o.rect = ra;
  o.side = select(select(1.0, 2.0, kk == SLICES - 1u), 0.0, kk == 0u);
  // 面の明るさ: 正面を向くほど明るい。側面は暗い金属、少し光をはじく。奥の層では全体に少し暗く
  let facing = abs(n.z);
  let face = 0.7 + 0.45 * facing;
  let edge = 0.32 + 0.35 * (1.0 - facing) + 0.25 * max(n.x, 0.0);
  o.shade = select(face, edge, o.side == 1.0) * select(1.0, 0.82, panels.layer > 0.5 && a >= 1.0);
  return o;
}

@fragment fn fs_main(in: Out) -> @location(0) vec4f {
  let c = textureSampleLevel(tex, samp, in.uv, 0.0);
  // 文字の影 (右下に落ちる)。自分の板の範囲の中だけ
  let off = vec2f(5.0, 12.0) / panels.atlas;
  let su = in.uv - off;
  let sp = su * panels.atlas;
  var sh = 0.0;
  if (in.side == 0.0 && sp.x >= in.rect.x && sp.x < in.rect.z && sp.y >= in.rect.y && sp.y < in.rect.w) {
    sh = textureSampleLevel(tex, samp, su, 0.0).a * 0.5;
  }
  if (in.side == 1.0) {
    // 側面: 文字の形だけを使い、暗い鉄色に。押し出しの筋が見えるよう少し赤みを帯びた照り返しを足す
    let col = (vec3f(0.42, 0.42, 0.46) + c.rgb * 0.25) * in.shade + vec3f(0.12, 0.02, 0.03) * c.a;
    return vec4f(col * c.a, c.a);
  }
  if (in.side == 2.0) {
    return vec4f(c.rgb * in.shade * 0.6, c.a);
  }
  let a = c.a + (1.0 - c.a) * sh;
  return vec4f(c.rgb * in.shade, a);
}
