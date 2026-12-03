struct Params { time: f32, aspect: f32, mouse: vec2f, res: vec2f, lights: array<vec4f, 31>, lightColors: array<vec4f, 31> }
@group(0) @binding(0) var<uniform> params: Params;
// ネオンの後ろに置くもの (奥に戻った文字。色は alpha を掛けた値)。ネオンの光はこの上に足す
@group(0) @binding(1) var under: texture_2d<f32>;
@group(0) @binding(2) var under_samp: sampler;

fn hash(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}

fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x), u.y);
}

// 稲妻の揺れ。高い周波数の雑音を重ねて、毎フレーム少しずつ形を変える
fn jag(x: f32, seed: f32, t: f32) -> f32 {
  let k = floor(t * 14.0);                      // 1 秒に 14 回、形が切り替わる
  return (vnoise(vec2f(x * 9.0, seed + k)) - 0.5) * 0.6 + (vnoise(vec2f(x * 31.0, seed * 3.1 + k)) - 0.5) * 0.25;
}

fn glow(d: f32, w: f32) -> f32 {
  return exp(-d / w) * 0.9 + exp(-d * d / (w * w * 0.08)) * 1.6;
}

// 点 p と、a から b へ張った稲妻との距離。両端は固定し、真ん中ほど大きく揺らす
fn arc_dist(p: vec2f, a: vec2f, b: vec2f, seed: f32, t: f32, amp: f32) -> f32 {
  let ab = b - a;
  let len2 = max(dot(ab, ab), 1e-6);
  let u = clamp(dot(p - a, ab) / len2, 0.0, 1.0);
  let n = normalize(vec2f(-ab.y, ab.x));
  let off = jag(u * 1.6, seed, t) * amp * sin(u * 3.14159);
  return length(p - (a + ab * u + n * off));
}

// ネオン管。刃の輪郭だけを管にして光らせる。ところどころ点きが悪く、明滅する。
// 帯の太さと、管の 1 山の長さは行ごとにばらばら。ときどき上下の管のあいだで火花が飛ぶ
struct Row { id: f32, h: f32, y: f32, top: f32, bottom: f32 };

fn neon_row(v: f32) -> Row {
  // 0.42 の大きな帯を、1〜3 本の行に割る
  let BIG = 0.42;
  let band = floor(v / BIG);
  let k = 1.0 + floor(hash(vec2f(band, 5.0)) * 3.0);
  let vb = fract(v / BIG) * k;
  let sub = floor(vb);
  let h = BIG / k;
  let top = band * BIG + sub * h;
  return Row(band * 4.0 + sub, h, fract(vb), top, top + h);
}

// 行ごとの管の形。山の頂点 (x が整数の所) は u = n * period + phase + vel * t にある
struct RowP { period: f32, phase: f32, vel: f32 };

fn row_params(id: f32) -> RowP {
  let period = mix(0.09, 0.75, pow(hash(vec2f(id, 1.0)), 1.4));
  let speed = mix(0.08, 0.5, hash(vec2f(id, 2.0))) * select(-1.0, 1.0, hash(vec2f(id, 3.0)) > 0.3);
  let off = hash(vec2f(id, 4.0)) * 7.0;
  return RowP(period, -off * period, speed * 0.25);
}

// 境目 ev をはさむ上の行 A と下の行 B。A の山の先端 (下向き) と B の谷の角 (上向き) は、
// どちらも境目のすぐそばを横に流れる。2 つがすれ違う (最接近する) 瞬間に火花が出る。
// u に近いすれ違いのうち、いちばん最近のものを (位置 u*, 経過秒) で返す。無ければ経過秒は大きな値
const SPARK_KEEP: f32 = 3.0;   // 火花のあと暗い時間 (秒) の上限
const BIG_LEN: f32 = 1.1;      // 大きい火花が噴き続ける秒数
const BIG_LIFE: f32 = 1.4;     // 大きい火花の粒が消えるまでの秒数

// 火花のうち 2 割強は大きい火花。長く噴き続け、粒が重力で降りそそぐ
fn is_big(key: f32, n: f32, m: f32) -> bool {
  return hash(vec2f(key + n * 0.517, m * 2.71 + 5.0)) > 0.76;
}

// すれ違い 1 回ぶんの情報。ua / ub は今の A の先端と B の角の位置、ustar はすれ違った位置
struct Cross { ua: f32, ub: f32, ustar: f32, since: f32, big: bool, va: f32, vb: f32, ha: f32, hb: f32 };

// u の近くで、いちばん最近のすれ違い。無ければ since が大きな値
fn last_cross(ev: f32, u: f32, t: f32, radius: f32, only_big: bool) -> Cross {
  let ra = neon_row(ev - 1e-4);
  let rb = neon_row(ev + 1e-4);
  let pa = row_params(ra.id);
  let pb = row_params(rb.id);
  let w = pa.vel - pb.vel;                     // B から見た A の先端の速さ
  var best = Cross(0.0, 0.0, 0.0, 99.0, false, pa.vel, pb.vel, ra.h, rb.h);
  if (abs(w) < 0.004) { return best; }
  let key = floor(ev * 997.0 + 0.5);
  let keep = select(SPARK_KEEP, BIG_LEN + BIG_LIFE, only_big);
  // A の先端のうち、すれ違いの位置が u の近くになりうるものだけを見る
  let reach = abs(pa.vel) * keep + radius;
  let n0 = floor((u - reach - pa.phase - pa.vel * t) / pa.period);
  let n1 = ceil((u + reach - pa.phase - pa.vel * t) / pa.period);
  for (var n = n0; n <= n1; n += 1.0) {
    if (n - n0 > 14.0) { break; }
    let ua = n * pa.period + pa.phase + pa.vel * t;
    // A の先端の位置を B の山の並びの座標で見る
    let s = (ua - pb.phase - pb.vel * t) / pb.period;
    var m = floor(s);
    var since = (s - m) * pb.period / w;
    if (w < 0.0) { m = ceil(s); since = (m - s) * pb.period / -w; }
    // すれ違いがすべて火花になるとうるさいので、組み合わせごとに 45% だけ
    if (hash(vec2f(key + n * 0.731, m * 1.37)) < 0.55) { continue; }
    let big = is_big(key, n, m);
    if (only_big && !big) { continue; }
    let ub = m * pb.period + pb.phase + pb.vel * t;
    let ustar = ua - pa.vel * since;
    // 放電はすれ違った後も先端どうしをつなぎ続けるので、今の 2 点と、すれ違った位置の両方を見る
    let lo = min(min(ua, ub), ustar);
    let hi = max(max(ua, ub), ustar);
    if (u > lo - radius && u < hi + radius && since < best.since) {
      best = Cross(ua, ub, ustar, since, big, pa.vel, pb.vel, ra.h, rb.h);
    }
  }
  return best;
}

// 点と線分の距離
fn seg_dist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
  return length(pa - ba * h);
}

// 行 rr の管が、u の位置でどれだけ明るく / 暗くなっているか (火花の直後の明るさと、そのあとの暗さ)
fn row_spark_state(rr: Row, u: f32, t: f32) -> vec2f {
  var flash = 0.0;
  var dark = 0.0;
  for (var e = 0; e < 2; e++) {
    let ev = select(rr.bottom, rr.top, e == 0);
    let cr = last_cross(ev, u, t, 0.2, false);
    let dur = select(0.25, BIG_LEN, cr.big);
    let since = cr.since;
    if (since > SPARK_KEEP + dur) { continue; }
    let key = floor(ev * 997.0 + 0.5) + floor(cr.ustar * 50.0);
    let gap = abs(cr.ua - cr.ub);
    let snap = 1.0 - smoothstep(select(0.07, 0.28, cr.big), select(0.12, 0.4, cr.big), gap);
    let burst = (1.0 - smoothstep(dur * 0.6, dur, since)) * snap;
    // 火花の両端の管は一瞬明るくなる
    let near = max(exp(-abs(u - cr.ua) / 0.06), exp(-abs(u - cr.ub) / 0.06));
    flash = max(flash, burst * near);
    // そのあと: 火花の出た場所の管が明滅し、しばらく暗いまま、ゆっくり戻る
    let flick = step(0.5, hash(vec2f(key, floor(t * 18.0))));
    let after = since - dur;
    let place = exp(-abs(u - cr.ustar) / 0.06);
    let blink = select(1.0, flick, after > 0.0 && after < 0.65);
    let recover = smoothstep(0.95, SPARK_KEEP, after);
    dark = max(dark, place * (1.0 - recover) * blink * step(0.0, after));
  }
  return vec2f(flash, dark);
}

// 近くの管 (自分と上下の行の、前後の山) の光をすべて足す。
// いちばん近い管だけで色を決めると、その管が消えている所で隣の管の光が途切れ、角ばった黒い影ができる
fn neon_tubes(u: f32, v: f32, t: f32, px: f32, mgain: f32) -> vec3f {
  let r0 = neon_row(v);
  var rows = array<Row, 3>(r0, neon_row(r0.top - 1e-4), neon_row(r0.bottom + 1e-4));
  let p = vec2f(u, v);
  var c = vec3f(0.0);
  for (var i = 0; i < 3; i++) {
    let rr = rows[i];
    let rp = row_params(rr.id);
    let st = row_spark_state(rr, u, t);
    let hue = select(vec3f(1.0, 0.25, 0.3), vec3f(1.0, 0.55, 0.85), hash(vec2f(rr.id, 2.0)) > 0.6);
    // 管の太さ (半径)。行ごとに少しずつ違う。中心は白く、外側は色の付いたガラス、その外に光のにじみ
    let T = px * (3.0 + 2.5 * hash(vec2f(rr.id, 9.0)));
    let gain = mgain + 2.5 * st.x;
    let k0 = floor((u - rp.phase - rp.vel * t) / rp.period);
    let ylo = rr.top + 0.15 * rr.h;
    let yhi = rr.top + 0.85 * rr.h;
    for (var k = k0 - 1.0; k <= k0 + 1.0; k += 1.0) {
      let ua = k * rp.period + rp.phase + rp.vel * t;
      let d = min(seg_dist(p, vec2f(ua, ylo), vec2f(ua + rp.period, yhi)), seg_dist(p, vec2f(ua + rp.period, yhi), vec2f(ua + rp.period, ylo)));
      // 管ごとの点灯。ほとんど点いていて、点きの悪い管だけちらつく。火花が当たると点く
      let bad = step(0.82, hash(vec2f(rr.id, k)));
      var on = mix(1.0, step(0.5, hash(vec2f(rr.id * 3.0 + k, floor(t * 12.0)))), bad);
      on = max(on, step(0.2, st.x));
      on *= 1.0 - st.y * 0.92;
      let body = 1.0 - smoothstep(T - px, T + px, d);
      let core = 1.0 - smoothstep(T * 0.35 - px * 0.5, T * 0.35 + px, d);
      let rim = smoothstep(T * 0.3, T, d) * body;
      let outside = max(d - T, 0.0);
      c += hue * (exp(-outside / (px * 9.0)) * 0.55 + exp(-outside / (px * 45.0)) * 0.22) * on * (1.0 + st.x) * gain * 0.8;
      c += mix(hue * 1.2, mix(hue, vec3f(1.0), 0.6), 1.0 - rim) * body * on * gain * 0.9;
      c += vec3f(1.0, 0.95, 0.97) * core * on * gain * (0.7 + 0.3 * st.x);
      // 消えている管も、ガラスの線だけ薄く見せる
      c += vec3f(0.12, 0.03, 0.04) * body * (1.0 - on);
    }
  }
  return c;
}

fn neon(q: vec2f, uv: vec2f, t: f32, m: vec2f) -> vec3f {
  let px = 1.0 / params.res.y;
  let dir = normalize(vec2f(1.0, -0.38));
  let nrm = vec2f(-dir.y, dir.x);
  let u = dot(q, dir);
  let v = dot(q, nrm);
  let r = neon_row(v);
  let md = length(q - m);

  // 火花: 自分の行の上と下の境目で、先端どうしのすれ違いを見る
  var spark = vec3f(0.0);
  let g = vec2f(0.0, 1.0);
  for (var e = 0; e < 2; e++) {
    let ev = select(r.bottom, r.top, e == 0);
    let cr = last_cross(ev, u, t, 0.2, false);
    let big = cr.big;
    let dur = select(0.25, BIG_LEN, big);
    let since = cr.since;
    if (since > SPARK_KEEP + dur) { continue; }
    let key = floor(ev * 997.0 + 0.5) + floor(cr.ustar * 50.0);
    // 放電の両端: A の山の先端 (境目の少し上) と B の谷の角 (境目の少し下)。先端と一緒に動く
    let ta = vec2f(cr.ua, ev - 0.15 * cr.ha);
    let tbp = vec2f(cr.ub, ev + 0.15 * cr.hb);
    let gap = abs(cr.ua - cr.ub);
    // 先端が離れすぎたら放電は切れる。大きい火花は長く引き伸ばされても粘る
    let snap = 1.0 - smoothstep(select(0.07, 0.28, big), select(0.12, 0.4, big), gap);
    let burst = (1.0 - smoothstep(dur * 0.6, dur, since)) * snap * (0.55 + 0.45 * step(0.35, hash(vec2f(key, floor(t * 45.0)))));
    if (burst > 0.0) {
      let p2 = vec2f(u, v);
      let wob = min(0.02 + gap * 0.12, min(cr.ha, cr.hb) * 0.35);   // 隣の行の外へはみ出さない揺れ幅
      let d1 = arc_dist(p2, ta, tbp, key * 3.0, t * 3.0, wob);
      let d2 = arc_dist(p2, ta, tbp, key * 5.0 + 2.0, t * 3.0 + 0.4, wob * 1.6);
      spark += vec3f(1.0, 0.95, 1.0) * glow(d1, px * 2.2) * burst * 1.6;
      spark += vec3f(1.0, 0.45, 0.75) * exp(-d1 / (px * 22.0)) * burst * 0.8;
      spark += vec3f(1.0, 0.7, 0.95) * glow(d2, px * 0.9) * burst * 0.5 * step(0.04, gap);
      // 両端の接点が白く焼ける
      spark += vec3f(1.0, 0.75, 0.9) * (exp(-length(p2 - ta) / 0.018) + exp(-length(p2 - tbp) / 0.018)) * burst * 0.7;
    }
    // 散る粒 (0.35 秒)。すれ違った点から飛び出し、重力で落ちる
    if (!big && since < 0.35) {
      let mu = (cr.ua + cr.ub) * 0.5 - (cr.va + cr.vb) * 0.5 * since;   // 生まれた時の両端の真ん中
      let origin = dir * mu + nrm * ev;
      for (var k = 0; k < 10; k++) {
        let fk = f32(k);
        let ang = hash(vec2f(key + fk, 11.0)) * 6.2831853;
        let spd = 0.2 + hash(vec2f(key, fk + 20.0)) * 0.5;
        let vel = vec2f(cos(ang), sin(ang) - 0.6) * spd;
        let pos = origin + vel * since + 0.5 * g * 2.2 * since * since;
        let tail = pos - (vel + g * 2.2 * since) * 0.025;
        let pa = q - tail;
        let ba = pos - tail;
        let hh = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
        let d = length(pa - ba * hh);
        let life = 1.0 - smoothstep(0.06, 0.35, since + hash(vec2f(key, fk)) * 0.08);
        spark += vec3f(1.0, 0.85, 0.7) * glow(d, px * 0.9) * life * (0.6 + 0.4 * hh);
      }
    }
  }

  // 大きい火花の粒。すれ違った点から上向きに噴き上がり、重力で降りそそぐ。
  // 粒は何行も下まで落ちるので、自分より上の境目をさかのぼって探す
  var ev2 = r.bottom;
  var cur = r;
  for (var j = 0; j < 12; j++) {
    if (ev2 < v - 1.3) { break; }
    let cr = last_cross(ev2, u, t, 0.7, true);
    if (cr.since < BIG_LEN + BIG_LIFE) {
      let key = floor(ev2 * 997.0 + 0.5) + floor(cr.ustar * 50.0);
      for (var k = 0; k < 26; k++) {
        let fk = f32(k);
        let born = hash(vec2f(key, fk + 40.0)) * BIG_LEN;   // 噴いているあいだ、ばらばらに出る
        let age = cr.since - born;
        // 生まれた瞬間の、放電の両端の真ん中から出る
        let mu = (cr.ua + cr.ub) * 0.5 - (cr.va + cr.vb) * 0.5 * age;
        let origin = dir * mu + nrm * ev2;
        let life = BIG_LIFE * (0.6 + 0.4 * hash(vec2f(key, fk + 60.0)));
        if (age < 0.0 || age > life) { continue; }
        let ang = -1.5708 + (hash(vec2f(key + fk, 13.0)) - 0.5) * 2.4;  // 上向き ±70°
        let spd = 0.25 + hash(vec2f(key, fk + 21.0)) * 0.55;
        let vel = vec2f(cos(ang), sin(ang)) * spd;
        let G = 1.9;
        let pos = origin + vel * age + 0.5 * vec2f(0.0, G) * age * age;
        let vnow = vel + vec2f(0.0, G) * age;
        let tail = pos - vnow * 0.03;
        let pa2 = q - tail;
        let ba2 = pos - tail;
        let hh = clamp(dot(pa2, ba2) / max(dot(ba2, ba2), 1e-6), 0.0, 1.0);
        let d = length(pa2 - ba2 * hh);
        let k01 = age / life;
        // 白 → 橙 → 赤と冷えていき、ちかちか瞬く
        let col = mix(mix(vec3f(1.0, 0.95, 0.85), vec3f(1.0, 0.55, 0.2), smoothstep(0.0, 0.4, k01)), vec3f(0.8, 0.12, 0.08), smoothstep(0.4, 1.0, k01));
        let tw = 0.6 + 0.4 * step(0.3, hash(vec2f(key + fk, floor(t * 30.0))));
        spark += col * glow(d, px * 0.9) * (1.0 - k01) * tw * (0.5 + 0.5 * hh);
      }
    }
    ev2 = cur.top;
    cur = neon_row(cur.top - 1e-4);
  }

  let c = vec3f(0.015, 0.0, 0.004) + neon_tubes(u, v, t, px, 1.0 + 1.5 * exp(-md * md * 12.0));
  return c + spark;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let t = params.time;
  let q = vec2f(uv.x * params.aspect, uv.y);
  let m = vec2f(params.mouse.x * params.aspect, params.mouse.y);
  var c = neon(q, uv, t, m);
  // 上下を締める
  c *= mix(0.55, 1.0, smoothstep(0.0, 0.35, uv.y) * smoothstep(1.0, 0.7, uv.y));
  c += (hash(uv * 977.0 + t) - 0.5) * 0.03;
  c += textureSampleLevel(under, under_samp, uv, 0.0).rgb;

  // 立方体の後ろから当たるスポットライト。xy = 画面上の位置 (uv)、z = 強さ、w = 半径 (px)
  let px = uv * params.res;
  for (var i = 0; i < 31; i++) {
    let l = params.lights[i];
    if (l.z <= 0.001) { continue; }
    let d = (px - l.xy * params.res) / l.w;
    let r2 = dot(d, d);
    let core = exp(-r2 * 2.2) * 2.6;
    let halo = exp(-sqrt(r2) * 1.1) * 0.55;
    // 後ろ上から差す筋
    let beam = exp(-abs(d.x + d.y * 0.25) * 2.2) * smoothstep(1.0, -3.0, d.y) * 0.35;
    c += params.lightColors[i].rgb * l.z * (core + halo + beam) * 0.6;
  }
  return vec4f(c, 1.0);
}
