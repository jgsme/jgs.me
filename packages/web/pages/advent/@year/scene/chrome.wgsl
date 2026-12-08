// 「COUNTDOWN CALENDAR <年>」の鏡面の金属の文字を、透明な画像 (色は alpha を掛けた値) に描く。
// この画像を文字ごとの板 (panels.wgsl) が切り出して、画面の前か、箱の奥に貼る。
// 文字は浮き彫り: ぼかした文字 (field) の傾きを面の向きにして、縁は丸く面取りされ、真ん中は平ら。
// 映り込みは、スタジオ照明を式で描いた環境と、背景のネオンを混ぜる。考え方は vgpu の examples/environment-map を手本にした
struct Chrome {
  viewport: vec2f,      // CSS px
  time: f32,
  glyph: f32,           // 文字の大きさ (CSS px)
  mouse: vec2f,         // CSS px。ここに点光源がある
  baselines: vec4f,     // 各行のベースライン (CSS px)
}
@group(0) @binding(0) var<uniform> chrome: Chrome;
@group(0) @binding(1) var scene: texture_2d<f32>;   // 映り込みに使う背景
@group(0) @binding(2) var field: texture_2d<f32>;   // 文字をぼかした形 (面取りの傾き)
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var sharp: texture_2d<f32>;   // 文字そのもの (形)

fn ink_at(p: vec2f) -> f32 {
  return textureSampleLevel(sharp, samp, p / chrome.viewport, 0.0).r;
}

fn field_at(p: vec2f) -> f32 {
  return textureSampleLevel(field, samp, p / chrome.viewport, 0.0).r;
}

// 文字の面の傾き (画面の xy、y は下向き)。縁ほど外へ倒れ、真ん中は平ら
fn slope_at(p: vec2f) -> vec2f {
  let e = 2.0;
  let gx = field_at(p + vec2f(e, 0.0)) - field_at(p - vec2f(e, 0.0));
  let gy = field_at(p + vec2f(0.0, e)) - field_at(p - vec2f(0.0, e));
  var s = -vec2f(gx, gy) / (2.0 * e) * 11.0;
  let l = length(s);
  if (l > 0.92) { s = s / l * 0.92; }
  return s;
}

fn scene_at(uv: vec2f) -> vec3f {
  return textureSampleLevel(scene, samp, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).rgb;
}

// スタジオの環境: 上に大きな白い天井灯、地平線に細く明るい線、下は暗い赤 (ネオンの照り返し)
fn studio(r: vec3f) -> vec3f {
  let up = r.y;
  var c = mix(vec3f(0.05, 0.015, 0.02), vec3f(0.28, 0.06, 0.07), smoothstep(-0.9, -0.05, up));
  c = mix(c, vec3f(0.55, 0.58, 0.66), smoothstep(-0.02, 0.06, up));
  c = mix(c, vec3f(1.6, 1.65, 1.75), smoothstep(0.55, 0.8, up));
  c += vec3f(1.4, 1.3, 1.3) * exp(-abs(up - 0.01) * 60.0);
  c += vec3f(1.2) * smoothstep(0.82, 0.92, abs(r.x)) * smoothstep(-0.3, 0.2, up);
  return c;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let p = uv * chrome.viewport;
  let cov = ink_at(p);
  if (cov <= 0.001) {
    return vec4f(0.0);
  }
  let sl = slope_at(p);
  let n = normalize(vec3f(sl.x, -sl.y, sqrt(max(1.0 - dot(sl, sl), 0.06))));
  let r = reflect(vec3f(0.0, 0.0, -1.0), n);
  // 映り込みは面の向きだけで決める (行の高さで空 / 地平線 / 床を塗り分けると、文字が回ったときに模様だけ付いてこない)
  let mirror = scene_at(uv + vec2f(r.x, -r.y) * 0.18);
  let env = studio(r) * 0.95 + mirror * mix(0.9, 0.35, n.z * n.z);
  // マウスの位置にある点光源の鋭いハイライト
  let toL = normalize(vec3f((chrome.mouse - p) * vec2f(1.0, -1.0) / chrome.viewport.y, 0.55));
  let spec = pow(max(dot(r, toL), 0.0), 80.0) * 3.0;
  let fres = 0.75 + 0.25 * pow(1.0 - n.z, 3.0);
  var metal = env * vec3f(0.92, 0.94, 0.98) * fres + vec3f(spec);
  metal *= 0.82 + 0.18 * smoothstep(0.0, 0.25, n.z);
  metal = metal / (1.0 + max(metal - vec3f(1.0), vec3f(0.0)) * 0.6);
  return vec4f(metal * cov, cov);
}
