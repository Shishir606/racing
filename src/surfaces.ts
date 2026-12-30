import * as THREE from 'three'
import { seeded } from './random.ts'

/** Close-up detail worked out in the shader from world position, so it never stretches and needs no downloads. */
export type Surface = 'grass' | 'sand' | 'snow' | 'paving' | 'rock' | 'road' | 'wetRoad' | 'stone'

/**
 * One tileable noise texture shared by every surface.
 * Red is height, green and blue its slope across and up, alpha an unrelated second noise.
 */
function buildNoise() {
  const size = 512, rand = seeded(99)
  const layer = (base: number, octaves: number) => {
    const out = new Float32Array(size * size)
    let amplitude = 1
    for (let o = 0; o < octaves; o++, amplitude *= 0.55) {
      const cells = base << o, step = size / cells
      const lattice = Float32Array.from({ length: cells * cells }, rand)
      for (let y = 0; y < size; y++) {
        const v = y / step, y0 = Math.floor(v), fy = v - y0, sy = fy * fy * (3 - 2 * fy)
        const r0 = (y0 % cells) * cells, r1 = ((y0 + 1) % cells) * cells
        for (let x = 0; x < size; x++) {
          const u = x / step, x0 = Math.floor(u), fx = u - x0, sx = fx * fx * (3 - 2 * fx), x1 = (x0 + 1) % cells
          const a = lattice[r0 + x0] + (lattice[r0 + x1] - lattice[r0 + x0]) * sx
          const b = lattice[r1 + x0] + (lattice[r1 + x1] - lattice[r1 + x0]) * sx
          out[y * size + x] += (a + (b - a) * sy) * amplitude
        }
      }
    }
    let lo = Infinity, hi = -Infinity
    for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
    return out.map((v) => (v - lo) / (hi - lo))
  }
  const height = layer(8, 6), other = layer(4, 6), data = new Uint8Array(size * size * 4)
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)]
  const slope = (d: number) => Math.max(0, Math.min(255, 127.5 + d * 900))
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    data.set([at(x, y) * 255, slope(at(x + 1, y) - at(x - 1, y)), slope(at(x, y + 1) - at(x, y - 1)), other[y * size + x] * 255], (y * size + x) * 4)
  }
  const t = new THREE.DataTexture(data, size, size)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = 8
  t.needsUpdate = true
  return t
}
let shared: THREE.DataTexture | undefined
export const noiseTexture = () => (shared ??= buildNoise())

const PARS = /* glsl */ `
  uniform sampler2D noiseMap;
  uniform vec3 cliffLow, cliffHigh;
  uniform float cliffAt;
  varying vec3 vSpot;
  varying vec3 vFacing;
  vec4 noiseAt(vec2 p) { vec4 t = texture2D(noiseMap, p); t.yz = t.yz * 2.0 - 1.0; return t; }
  /** Rock seen from the side: layered strata broken up by noise. Adds its bumps to \`bump\`. */
  vec3 rockColor(vec3 n, vec3 low, vec3 high, inout vec3 bump, float near) {
    vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
    vec4 a = noiseAt(vSpot.zy / vec2(31.0, 17.0)), b = noiseAt(vSpot.xy / vec2(31.0, 17.0)), c = noiseAt(vSpot.xz / 23.0);
    vec4 d = noiseAt(vSpot.zy / 4.3), e = noiseAt(vSpot.xy / 4.3);
    vec4 big = a * w.x + b * w.z + c * w.y, fine = mix(e, d, w.x / max(0.001, w.x + w.z));
    float layer = vSpot.y * 0.85 + big.r * 3.4;
    float strata = sin(layer) * 0.5 + sin(layer * 2.7 + 1.0) * 0.3 + sin(layer * 6.1) * 0.2;
    bump += (vec3(0.0, a.z, a.y) * w.x + vec3(b.y, b.z, 0.0) * w.z + vec3(c.y, 0.0, c.z) * w.y) * 1.1;
    bump += (vec3(0.0, d.z, d.y) * w.x + vec3(e.y, e.z, 0.0) * w.z) * 0.7 * near;
    bump.y += cos(layer * 2.7 + 1.0) * 0.28 * (1.0 - w.y);
    vec3 col = mix(low, high, clamp(0.5 + strata * 0.4 + (big.r - 0.5) * 0.45, 0.0, 1.0));
    return col * mix(0.68, 1.12, smoothstep(0.15, 0.75, big.r)) * mix(1.0, 0.75 + 0.5 * fine.r, near);
  }`

const SHADE: Record<Surface, string> = {
  grass: /* glsl */ `
    vec4 a = noiseAt(at / 1.6), b = noiseAt(at.yx / 13.0), c = noiseAt(at / 97.0);
    col *= mix(0.62, 1.28, clamp(c.r * 0.65 + b.r * 0.45, 0.0, 1.0));
    col = mix(col, col * vec3(1.42, 1.12, 0.62), smoothstep(0.48, 0.78, c.a * 0.6 + b.a * 0.4) * 0.7);
    col *= mix(1.0, 0.5 + a.r, near * 0.8);
    bump += vec3(a.y, 0.0, a.z) * 0.8 * near + vec3(b.y, 0.0, b.z) * 0.25;`,
  sand: /* glsl */ `
    vec4 a = noiseAt(at / 0.9), b = noiseAt(at / 17.0), c = noiseAt(at.yx / 110.0);
    float wave = at.x * 2.6 + at.y * 1.1 + b.r * 26.0, soft = smoothstep(0.4, 0.65, c.a) * near;
    col *= mix(0.74, 1.2, clamp(c.r * 0.5 + b.r * 0.5, 0.0, 1.0)) * mix(1.0, 0.82 + 0.36 * a.r, near);
    col *= 1.0 + sin(wave) * 0.06 * soft;
    col = mix(col, col * vec3(0.72, 0.66, 0.62), smoothstep(0.62, 0.72, b.a) * 0.6);
    bump += vec3(a.y, 0.0, a.z) * 0.35 * near + vec3(b.y, 0.0, b.z) * 0.3 + vec3(2.6, 0.0, 1.1) * cos(wave) * 0.07 * soft;`,
  snow: /* glsl */ `
    vec4 a = noiseAt(at / 2.3), b = noiseAt(at / 15.0), c = noiseAt(at.yx / 90.0);
    col *= mix(0.86, 1.04, clamp(c.r * 0.4 + b.r * 0.6, 0.0, 1.0));
    bump += vec3(a.y, 0.0, a.z) * 0.22 * near + vec3(b.y, 0.0, b.z) * 0.38;
    // Tiny crystals that catch the light close up.
    float glint = step(0.93, noiseAt(at * 3.1).a * noiseAt(at * 2.3 + cameraPosition.xz * 0.02).r * 1.55);
    rough = mix(0.62, 0.16, glint * near);`,
  paving: /* glsl */ `
    vec4 a = noiseAt(at / 1.4), b = noiseAt(at / 12.0);
    vec2 slab = abs(fract(at / 2.4) - 0.5);
    float gap = smoothstep(0.485, 0.497, max(slab.x, slab.y)) * near;
    float tone = fract(sin(dot(floor(at / 2.4), vec2(12.9, 78.2))) * 43758.5);
    col *= mix(0.65, 1.25, b.r) * (0.88 + 0.24 * tone) * mix(1.0, 0.8 + 0.4 * a.r, near) * (1.0 - 0.55 * gap);
    float damp = smoothstep(0.42, 0.75, b.a);
    rough = mix(0.85, 0.42, damp);
    col *= 1.0 - 0.3 * damp;
    bump += vec3(a.y, 0.0, a.z) * 0.25 * near * (1.0 - damp);`,
  rock: /* glsl */ `
    col = rockColor(facing, col * 0.72, col * 1.18, bump, near);
    col = mix(col, cliffHigh, smoothstep(0.78, 0.95, facing.y + (noiseAt(at / 3.0).r - 0.5) * 0.4) * cliffAt);`,
  road: '',
  wetRoad: '',
  stone: /* glsl */ `
    vec4 a = noiseAt(at / 0.8), b = noiseAt(at / 7.0);
    col *= mix(0.68, 1.12, b.r) * mix(1.0, 0.82 + 0.36 * a.r, near);
    bump += vec3(a.y, 0.0, a.z) * 0.22 * near;`,
}

const road = (wet: boolean) => /* glsl */ `
    near = 1.0 - smoothstep(5.0, 38.0, distance(vSpot, cameraPosition));
    vec4 a = noiseAt(at / 0.43), b = noiseAt(at / 8.0), c = noiseAt(at.yx / 52.0);
    float across = abs(vMapUv.x - 0.5) * 14.0;
    float paint = smoothstep(0.25, 0.5, col.r);
    // Two darker, smoother grooves where tyres run in each lane.
    float groove = exp(-pow((across - 2.3) / 0.55, 2.0)) + exp(-pow((across - 4.6) / 0.6, 2.0));
    vec3 tar = col * mix(0.72, 1.3, clamp(c.r * 0.5 + b.r * 0.5, 0.0, 1.0)) * mix(1.0, 0.76 + 0.48 * a.r, near) * (1.0 - 0.2 * groove);
    // Hairline cracks, only in the older patches.
    float crack = (1.0 - smoothstep(0.0, 0.008, abs(b.r - 0.5))) * smoothstep(0.58, 0.74, c.a) * near;
    tar *= 1.0 - 0.42 * crack;
    col = mix(tar, col * (0.7 + 0.35 * b.r), paint * smoothstep(0.24, 0.42, a.a + 0.2));
    rough = mix(0.93, 0.76, clamp(groove, 0.0, 1.0));
    float grit = 1.0;
    ${wet ? /* glsl */ `
    float puddle = smoothstep(0.47, 0.6, noiseAt(at / 27.0).a * 0.75 + b.a * 0.25);
    rough = mix(0.42, 0.05, puddle);
    col *= mix(0.8, 0.5, puddle);
    grit = 1.0 - puddle * 0.97;` : ''}
    bump += vec3(a.y, 0.0, a.z) * 0.24 * near * grit;`
SHADE.road = road(false)
SHADE.wetRoad = road(true)

export interface Cliff { low: string; high: string; /** How strongly it applies, 0 to 1. */ amount?: number }

/** Give a standard material close-up detail. On 'grass', 'sand' and 'snow', a cliff turns steep ground to rock. */
export function detail<T extends THREE.MeshStandardMaterial>(material: T, kind: Surface, cliff?: Cliff): T {
  const ground = kind === 'grass' || kind === 'sand' || kind === 'snow'
  material.customProgramCacheKey = () => `surface-${kind}`
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      noiseMap: { value: noiseTexture() },
      cliffLow: { value: new THREE.Color(cliff?.low) }, cliffHigh: { value: new THREE.Color(cliff?.high) },
      cliffAt: { value: cliff ? (cliff.amount ?? 1) : 0 },
    })
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpot;\nvarying vec3 vFacing;')
      .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
        vec4 spot = vec4(transformed, 1.0);
        vec3 facingNow = objectNormal;
        #ifdef USE_INSTANCING
          spot = instanceMatrix * spot;
          facingNow = mat3(instanceMatrix) * facingNow;
        #endif
        vSpot = (modelMatrix * spot).xyz;
        vFacing = mat3(modelMatrix) * facingNow;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        vec3 bump = vec3(0.0);
        float rough = roughness;
        {
          vec3 col = diffuseColor.rgb, facing = normalize(vFacing);
          vec2 at = vSpot.xz;
          float near = 1.0 - smoothstep(18.0, 95.0, distance(vSpot, cameraPosition));
          ${SHADE[kind]}
          ${ground ? /* glsl */ `
          float steep = smoothstep(0.17, 0.3, 1.0 - facing.y + (noiseAt(at / 21.0).r - 0.5) * 0.22) * cliffAt;
          if (steep > 0.0) {
            vec3 rocky = vec3(0.0);
            col = mix(col, rockColor(facing, cliffLow, cliffHigh, rocky, near), steep);
            bump = mix(bump, rocky, steep);
            rough = mix(rough, 0.92, steep);
          }` : ''}
          diffuseColor.rgb = col;
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rough;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
        normal = normalize(normal - (viewMatrix * vec4(bump, 0.0)).xyz);`)
  }
  return material
}

/**
 * Leaves and grass: flat cards lit as part of the whole plant rather than one by one.
 * With \`fadeAt\`, instances shrink away at that distance so far-off ones cost nothing.
 */
export function plantMaterial(map: THREE.Texture, fadeAt = 0) {
  const material = new THREE.MeshStandardMaterial({
    map, vertexColors: true, roughness: 0.82, envMapIntensity: 0.8, side: THREE.DoubleSide, alphaTest: 0.42, alphaToCoverage: true,
  })
  material.customProgramCacheKey = () => `plant-${fadeAt}`
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'))
    if (fadeAt) shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
      transformed *= 1.0 - smoothstep(${(fadeAt * 0.6).toFixed(1)}, ${fadeAt.toFixed(1)}, distance((modelMatrix * instanceMatrix[3]).xyz, cameraPosition));`)
  }
  return material
}
