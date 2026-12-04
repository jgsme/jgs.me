// 文字の形をぼかす (横 / 縦の 1 回ずつ)。ぼかした形の 0.5 の等高線が液体の縁になり、角が丸く溶ける
struct Blur { texel: vec2f, dir: vec2f, radius: f32 }
@group(0) @binding(0) var<uniform> blur: Blur;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  // 13 タップのガウス
  var sum = 0.0;
  var wsum = 0.0;
  for (var i = -6; i <= 6; i++) {
    let x = f32(i) / 6.0;
    let w = exp(-x * x * 2.2);
    sum += textureSampleLevel(src, samp, uv + blur.dir * blur.texel * f32(i) * blur.radius / 6.0, 0.0).r * w;
    wsum += w;
  }
  let v = sum / wsum;
  return vec4f(v, v, v, 1.0);
}
