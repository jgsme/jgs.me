// vgpu の examples/transmission の glass.wgsl をもとに、
// 背景を 1 枚の画像として屈折させ、反射はスタジオ照明を式で描くように変えたもの。
const SAMPLES: i32 = 7;

struct Glass {
  view_projection: mat4x4f,
  model: mat4x4f,
  camera_position: vec3f,
  ior: f32,
  size: f32,
  light: f32,
  murk: f32,
  dispersion_spread: f32,
  num: f32,      // 箱の番号 (1〜31)
  face: f32,     // 数字を入れる面 (0〜5: +x -x +y -y +z -z)
  tint: vec3f,   // この箱に当たる光の色
};
@group(0) @binding(0) var<uniform> glass: Glass;
@group(0) @binding(1) var scene_tex: texture_2d<f32>;
@group(0) @binding(2) var scene_samp: sampler;
// 数字 0〜9 を横に並べた画像 (白い数字、黒地)
@group(0) @binding(3) var digits: texture_2d<f32>;

// 面の上の点 (立方体のローカル座標) が数字の上にあるか (0〜1)。数字の面でなければ 0
fn digit_mask(local: vec3f) -> f32 {
  let a = abs(local);
  var f = 0.0;
  var uv = vec2f(0.0);
  if (a.x >= a.y && a.x >= a.z) {
    f = select(1.0, 0.0, local.x > 0.0);
    uv = vec2f(select(local.z, -local.z, local.x > 0.0), -local.y);
  } else if (a.y >= a.z) {
    f = select(3.0, 2.0, local.y > 0.0);
    uv = vec2f(local.x, select(-local.z, local.z, local.y > 0.0));
  } else {
    f = select(5.0, 4.0, local.z > 0.0);
    uv = vec2f(select(-local.x, local.x, local.z > 0.0), -local.y);
  }
  if (abs(f - glass.face) > 0.5) { return 0.0; }
  uv += 0.5;   // 0〜1、y は下向き
  // 2 桁を、面の幅の 64%・高さの 82% に縦長に並べる (字間は詰める)
  let box = vec2f(0.64, 0.82);
  let q = (uv - (1.0 - box) * 0.5) / box;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { return 0.0; }
  let d0 = floor(glass.num / 10.0);
  let d1 = glass.num - d0 * 10.0;
  let left = q.x < 0.5;
  let d = select(d1, d0, left);
  let fx = fract(q.x * 2.0);
  let tuv = vec2f((d + fx) / 10.0, q.y);
  return textureSampleLevel(digits, scene_samp, tuv, 0.0).r;
}

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) world_position: vec3f,
  @location(1) world_normal: vec3f,
  @location(2) local: vec3f,
};

@vertex
fn vs_main(@location(0) position: vec3f, @location(1) normal: vec3f) -> VertexOut {
  let world = glass.model * vec4f(position * glass.size, 1.0);
  var out: VertexOut;
  out.position = glass.view_projection * world;
  out.world_position = world.xyz;
  out.world_normal = (glass.model * vec4f(normal, 0.0)).xyz;
  out.local = position;
  return out;
}

struct Exit { position: vec3f, normal: vec3f, distance: f32 };

fn trace_exit(entry: vec3f, dir: vec3f) -> Exit {
  let rot = mat3x3f(glass.model[0].xyz, glass.model[1].xyz, glass.model[2].xyz);
  let inv = transpose(rot);
  let le = inv * (entry - glass.model[3].xyz);
  let ld = inv * dir;
  let h = glass.size * 0.5;
  let safe = sign(ld) * max(abs(ld), vec3f(1e-6));
  let cand = select(vec3f(1e9), (sign(ld) * h - le) / safe, abs(ld) > vec3f(1e-5));
  let dist = min(cand.x, min(cand.y, cand.z));
  var n = vec3f(0.0);
  if (cand.x <= cand.y && cand.x <= cand.z) { n.x = sign(ld.x); }
  else if (cand.y <= cand.z) { n.y = sign(ld.y); }
  else { n.z = sign(ld.z); }
  return Exit(entry + dir * dist, normalize(rot * n), dist);
}

fn project_to_uv(p: vec3f) -> vec2f {
  let clip = glass.view_projection * vec4f(p, 1.0);
  let ndc = clip.xy / max(clip.w, 1e-4);
  return vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

fn spectral_weight(t: f32) -> vec3f {
  return vec3f(
    exp(-pow((t - 0.05) / 0.45, 2.0)),
    exp(-pow((t - 0.50) / 0.38, 2.0)),
    exp(-pow((t - 0.95) / 0.45, 2.0)),
  );
}

// 映り込み。上に大きな白い面光源、右に細い帯、あとは暗い赤
fn studio(d: vec3f) -> vec3f {
  let top = smoothstep(0.55, 0.9, d.y) * 1.3;
  let strip = smoothstep(0.82, 0.97, d.x) * smoothstep(-0.4, 0.3, d.y) * 0.8;
  let floor_glow = smoothstep(-0.3, -0.9, d.y) * vec3f(0.35, 0.06, 0.04);
  return vec3f(top + strip) + floor_glow + vec3f(0.03, 0.01, 0.01);
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let gn = normalize(in.world_normal);
  let view = normalize(glass.camera_position - in.world_position);
  // 数字は白いペンキで面に貼り付ける
  let mk = digit_mask(in.local);
  let n = select(-gn, gn, dot(gn, view) > 0.0);
  let incident = -view;
  let facing = clamp(dot(view, n), 0.0, 1.0);
  let reflection = studio(reflect(incident, n));

  var spectrum = vec3f(0.0);
  var total = vec3f(0.0);
  var thickness = 0.0;
  for (var i = 0; i < SAMPLES; i++) {
    let t = (f32(i) + 0.5) / f32(SAMPLES);
    let ior = max(1.0, glass.ior + (t - 0.5) * glass.dispersion_spread);
    let inside = refract(incident, n, 1.0 / ior);
    let ex = trace_exit(in.world_position, inside);
    thickness = ex.distance;
    var out_dir = refract(inside, -ex.normal, ior);
    if (dot(out_dir, out_dir) < 1e-6) { out_dir = reflect(inside, -ex.normal); }
    let p = ex.position + out_dir * glass.size * 2.5;
    let uv = clamp(project_to_uv(p), vec2f(0.001), vec2f(0.999));
    let w = spectral_weight(t);
    spectrum += textureSampleLevel(scene_tex, scene_samp, uv, 0.0).rgb * w;
    total += w;
  }
  var transmitted = spectrum / max(total, vec3f(1e-4));

  // 中身の詰まり: 厚いところほど赤く沈む。まだの日は煙ったガラス
  let th = thickness / glass.size;
  let absorption = mix(vec3f(0.06, 0.22, 0.26), vec3f(1.4, 1.4, 1.3), glass.murk);
  transmitted *= exp(-absorption * th);

  // 後ろから光が当たると、ガラスの中で散って全体がほのかに光る。縁ほど強い
  // 面の上では 1 つの成分が必ず 0.5 なので、2 番目に大きい成分で稜線までの近さを測る
  let a = abs(in.local);
  let edge = a.x + a.y + a.z - max(a.x, max(a.y, a.z)) - min(a.x, min(a.y, a.z));
  let rim = smoothstep(0.38, 0.5, edge);
  let scatter = (glass.light + 0.06 * (1.0 - glass.murk)) * (0.18 + 0.5 * pow(1.0 - facing, 2.0) + 0.35 * rim);
  transmitted += glass.tint * scatter;

  let f0 = pow((glass.ior - 1.0) / (glass.ior + 1.0), 2.0);
  let fresnel = f0 + (1.0 - f0) * pow(1.0 - facing, 5.0);
  var c = mix(transmitted, reflection, fresnel);
  // 稜線を細く光らせて、輪郭を立てる
  c += vec3f(1.0) * smoothstep(0.47, 0.5, edge) * (0.3 - 0.18 * glass.murk + 0.6 * glass.light);
  if (mk > 0.0) {
    // 白いペンキ。少しだけ透ける
    let paint = vec3f(0.95, 0.93, 0.9) * (0.55 + 0.45 * facing) + glass.tint * glass.light * 0.3;
    c = mix(c, paint, mk * 0.94);
  }
  return vec4f(c, 1.0);
}
