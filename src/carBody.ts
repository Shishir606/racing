import * as THREE from 'three'
import { noiseTexture } from './surfaces.ts'

export const WHEEL_RADIUS = 0.37
export const AXLES = [1.36, -1.32]
export const ARCH_RADIUS = 0.425

/** Values along the car: [z, value] pairs from tail to nose, joined smoothly. */
type Line = [number, number][]
function along(line: Line) {
  return (z: number) => {
    let i = 0
    while (i < line.length - 2 && z > line[i + 1][0]) i++
    const p = (k: number) => line[Math.max(0, Math.min(line.length - 1, k))]
    const [a, b, c, d] = [p(i - 1), p(i), p(i + 1), p(i + 2)]
    const t = Math.max(0, Math.min(1, (z - b[0]) / (c[0] - b[0]))), h = c[0] - b[0]
    const m0 = i ? ((c[1] - a[1]) / (c[0] - a[0])) * h : c[1] - b[1]
    const m1 = i < line.length - 2 ? ((d[1] - b[1]) / (d[0] - b[0])) * h : c[1] - b[1]
    const t2 = t * t, t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * b[1] + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * c[1] + (t3 - t2) * m1
  }
}

interface Ring { z: number; /** Size of this ring relative to its section, for closing the ends. */ scale: number }
type Section = (z: number) => [x: number, y: number][]

/**
 * Skin a smooth surface over cross-sections. Each section lists control points for the car's left half,
 * from underneath up to the roof line. Texture u runs 0 to 1 over the same span.
 */
function skin(rings: Ring[], section: Section, bend: (p: THREE.Vector3) => void) {
  const steps = 9, position: number[] = [], uv: number[] = [], index: number[] = [], p = new THREE.Vector3()
  let around = 0
  rings.forEach(({ z, scale }, r) => {
    const half = section(z), n = half.length - 1
    const loop = [...half, ...half.slice(1, -1).reverse().map(([x, y]) => [-x, y])]
    const middle = (half[0][1] + half[n][1]) / 2
    around = loop.length * steps
    for (let i = 0; i < around; i++) {
      const k = Math.floor(i / steps), t = (i % steps) / steps
      const c = [-1, 0, 1, 2].map((o) => loop[(k + o + loop.length) % loop.length])
      const w = [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, t ** 3 / 6]
      const x = c.reduce((s, q, j) => s + q[0] * w[j], 0), y = c.reduce((s, q, j) => s + q[1] * w[j], 0)
      p.set(x * scale, middle + (y - middle) * scale, z)
      bend(p)
      position.push(p.x, p.y, p.z)
      const u = i / steps
      uv.push((u > n ? 2 * n - u : u) / n, z)
      if (r < rings.length - 1) {
        const a = r * around + i, b = r * around + ((i + 1) % around)
        index.push(a, b, a + around, b, b + around, a + around)
      }
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** Rings between two ends, with rounded edges and closed faces. */
function rings(tail: number, nose: number, count: number, edge: number): Ring[] {
  const round = [0, 0.3, 0.55, 0.75, 0.9, 0.97, 1].map((t) => ({ t, scale: 1 - 0.13 * (1 - Math.sqrt(1 - t * t)) }))
  const face = [0.72, 0.55, 0.35, 0.15, 0]
  return [
    ...face.toReversed().map((scale) => ({ z: tail, scale })),
    ...round.toReversed().map(({ t, scale }) => ({ z: tail + edge * (1 - t), scale })),
    ...Array.from({ length: count - 1 }, (_, i) => ({ z: tail + edge + ((nose - tail - 2 * edge) * (i + 1)) / count, scale: 1 })),
    ...round.map(({ t, scale }) => ({ z: nose - edge * (1 - t), scale })),
    ...face.map((scale) => ({ z: nose, scale })),
  ]
}

const smooth = THREE.MathUtils.smoothstep
const near = (z: number, at: number, reach: number) => Math.exp(-(((z - at) / reach) ** 2))

export const LENGTH = { nose: 2.24, tail: -2.2 }

/** The painted body below the windows. */
export function lowerBody() {
  const width = along([[-2.2, 0.93], [-1.85, 1.01], [-1.32, 1.045], [-0.72, 0.965], [0, 0.935], [0.7, 0.955], [1.36, 1.03], [1.85, 1.02], [2.24, 0.95]])
  const deck = along([[-2.2, 0.93], [-1.95, 0.965], [-1.4, 0.945], [-0.7, 0.92], [0.2, 0.9], [0.95, 0.865], [1.5, 0.765], [2, 0.64], [2.24, 0.56]])
  const crest = along([[-2.2, 0.9], [-1.9, 0.955], [-1.32, 0.985], [-0.7, 0.895], [0.2, 0.86], [0.8, 0.88], [1.36, 0.895], [1.85, 0.79], [2.24, 0.6]])
  const floor = along([[-2.2, 0.3], [-1.9, 0.23], [-1.3, 0.19], [1.4, 0.18], [2.24, 0.19]])
  const section: Section = (z) => {
    const w = width(z), top = deck(z), high = crest(z), low = floor(z)
    const arch = near(z, AXLES[0], 0.55) + near(z, AXLES[1], 0.6)
    // Between the wheels the doors tuck in below a crisp shoulder.
    const waist = 0.035 * (1 - Math.min(1, arch))
    const shoulder = high - 0.15
    return [
      [0, low], [w * 0.55, low], [w * 0.95, low - 0.01], [w * 1.0, low + 0.09],
      [w * (1.0 - waist), (low + shoulder) / 2 - 0.03], [w * (1.01 - waist * 0.4), shoulder - 0.08],
      [w * 1.0, shoulder + 0.05], [w * 0.92, high + 0.015], [w * 0.74, high + 0.012], [w * 0.5, top + 0.002], [w * 0.22, top + 0.008], [0, top + 0.01],
    ]
  }
  return skin(rings(LENGTH.tail, LENGTH.nose, 96, 0.13), section, (p) => {
    const x = Math.min(1, Math.abs(p.x) / 0.95)
    const front = smooth(p.z, 1.3, 2.24), back = smooth(-p.z, 1.4, 2.2)
    // Seen from above, both ends curve round to the sides; the nose leans back and the tail tucks under.
    p.z -= front * (0.2 * x ** 3 + 0.36 * Math.max(0, p.y - 0.36))
    p.z += back * (0.2 * x ** 3 + 0.5 * Math.max(0, 0.52 - p.y) + 0.25 * Math.max(0, p.y - 0.82))
  })
}

/** Windows, pillars and roof. */
export function cabin() {
  const top = along([[-1.86, 0.93], [-1.45, 1.035], [-0.95, 1.185], [-0.45, 1.29], [-0.05, 1.315], [0.25, 1.265], [0.65, 1.075], [1.08, 0.85]])
  const base = along([[-1.86, 0.56], [-1.3, 0.7], [-0.6, 0.83], [0.2, 0.845], [0.7, 0.81], [1.08, 0.7]])
  const upper = along([[-1.86, 0.5], [-1.3, 0.545], [-0.5, 0.605], [0.1, 0.61], [0.6, 0.63], [1.08, 0.6]])
  const section: Section = (z) => {
    const t = top(z), b = base(z), u = upper(z), foot = Math.min(0.8, t - 0.06), rise = t - foot
    return [
      [0, 0.6], [b * 0.8, 0.6], [b, foot], [b * 0.985, foot + rise * 0.25], [b * 0.55 + u * 0.45, foot + rise * 0.6],
      [u * 1.04, foot + rise * 0.93], [u * 0.8, t], [u * 0.4, t + 0.018], [0, t + 0.024],
    ]
  }
  return skin(rings(-1.86, 1.08, 70, 0.02), section, () => {})
}

const PARS = /* glsl */ `
  uniform sampler2D flakes;
  uniform float brake;
  varying vec3 vBody;
  varying vec2 vSkin;
  float box(vec2 p, vec2 at, vec2 size, float r) { vec2 q = abs(p - at) - size + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  float inside(float d) { float w = fwidth(d) + 1e-5; return 1.0 - smoothstep(-w, w, d); }
  /** A shut line a few millimetres wide that fades rather than sparkles with distance. */
  float gap(float d) { float w = fwidth(d) + 1e-5; return (1.0 - smoothstep(0.0035, 0.0035 + w, abs(d))) * min(1.0, 0.009 / w); }
  float span(float v, float a, float b) { return step(a, v) * step(v, b); }`

/** Everything painted onto the lower body: \`cut\` is shadowed gaps, \`trim\` black plastic, \`lamp\` light. */
const LOWER = /* glsl */ `
  float side = abs(p.x);
  vec2 hubF = p.zy - vec2(${AXLES[0].toFixed(3)}, ${(WHEEL_RADIUS + 0.02).toFixed(3)}), hubR = p.zy - vec2(${AXLES[1].toFixed(3)}, ${(WHEEL_RADIUS + 0.02).toFixed(3)});
  float hub = min(length(hubF), length(hubR));
  if ((side > 0.72 || (side > 0.42 && p.y < 0.5)) && hub < ${ARCH_RADIUS.toFixed(3)}) discard;
  if (side > 0.7) trim = max(trim, inside(hub - ${(ARCH_RADIUS + 0.014).toFixed(3)}));

  // Sills, splitter and rear valance.
  trim = max(trim, inside(p.y - (0.285 + 0.09 * smoothstep(-1.75, -2.0, p.z))));

  float flank = step(0.66, side);
  // Doors, with a slanted front edge.
  float doorFront = p.z - 0.72 + (p.y - 0.6) * 0.16, doorBack = p.z + 0.56 - (p.y - 0.6) * 0.22;
  float inDoor = step(doorFront, 0.0) * step(0.0, doorBack);
  cut = max(cut, flank * step(0.34, p.y) * max(gap(doorFront), gap(doorBack)));
  cut = max(cut, flank * inDoor * gap(p.y - 0.34));
  // Flush handle.
  float handle = box(p.zy, vec2(-0.36, 0.735), vec2(0.095, 0.016), 0.014);
  cut = max(cut, flank * gap(handle) * 0.9);
  // Air intake ahead of the rear wheel.
  float scoop = box(p.zy + vec2(0.0, (p.z + 0.74) * 0.5), vec2(-0.755, 0.62), vec2(0.045, 0.085), 0.03);
  black = max(black, flank * inside(scoop));
  // Vent behind the front wheel.
  float vent = box(p.zy, vec2(0.855, 0.6), vec2(0.022, 0.07), 0.02);
  black = max(black, flank * inside(vent));
  // Bumper joints and fuel flap.
  cut = max(cut, flank * step(0.42, p.y) * step(p.y, 0.86) * max(gap(p.z - 1.83 - (p.y - 0.6) * 0.3), gap(p.z + 1.8)));
  if (p.x < 0.0) cut = max(cut, step(p.y, 0.96) * flank * gap(length(p.zy - vec2(-1.16, 0.865)) - 0.052));

  // Bonnet and boot lid, seen from above.
  float up = step(0.55, facing.y);
  float bonnet = box(vec2(side, p.z), vec2(0.0, 1.36), vec2(0.63 - (p.z - 1.0) * 0.1, 0.52), 0.1);
  cut = max(cut, up * gap(bonnet));
  float boot = box(vec2(side, p.z), vec2(0.0, -1.98), vec2(0.62, 0.23), 0.06);
  cut = max(cut, up * step(p.z, -1.7) * gap(boot));
  if (p.z > 1.55) {
    vec2 f = vec2(side, p.y);
    float grille = box(f, vec2(0.0, 0.365), vec2(0.47, 0.068), 0.045);
    float corner = box(f + vec2(0.0, (side - 0.7) * -0.25), vec2(0.7, 0.385), vec2(0.13, 0.085), 0.045);
    float opening = max(inside(grille), inside(corner));
    vec2 comb = abs(fract(vec2(p.x * 24.0 + floor(p.y * 28.0) * 0.5, p.y * 28.0)) - 0.5);
    float fade = clamp(1.0 - fwidth(p.x) * 40.0, 0.0, 1.0);
    black = max(black, opening);
    mesh = opening * smoothstep(0.3, 0.42, max(comb.x, comb.y)) * fade;
    cut = max(cut, max(gap(grille - 0.012), gap(corner - 0.012)) * 0.7);
    // Slim swept-back headlights with a bright signature line and two projector lenses.
    vec2 h = f - vec2(0.66, 0.605);
    h.y -= h.x * 0.34;
    float glass = box(h, vec2(0.0), vec2(0.15, 0.045 + clamp(h.x, -0.15, 0.15) * 0.08), 0.03);
    float unit = inside(glass);
    black = max(black, unit);
    cut = max(cut, gap(glass - 0.008) * step(abs(h.x), 0.165));
    float line = inside(abs(glass + 0.012) - 0.0045) * step(h.y, 0.012);
    float lens = max(inside(length(h - vec2(-0.045, 0.004)) - 0.021), inside(length(h - vec2(0.03, 0.006)) - 0.021));
    lamp += vec3(0.9, 0.96, 1.0) * (line * 2.6 + lens * 1.5) * unit;
  }
  if (p.z < -1.72) {
    vec2 r = vec2(side, p.y);
    // A dark panel holding a full-width light bar.
    float panel = box(r, vec2(0.0, 0.745), vec2(0.83, 0.062), 0.04);
    float bar = box(r, vec2(0.0, 0.757), vec2(0.8, 0.009), 0.008);
    float cluster = box(r, vec2(0.64, 0.745), vec2(0.155, 0.04), 0.03);
    float ring = inside(abs(cluster + 0.012) - 0.0065);
    float cells = inside(cluster + 0.022) * smoothstep(0.2, 0.32, abs(fract(side * 26.0) - 0.5));
    black = max(black, inside(panel));
    cut = max(cut, gap(panel - 0.008));
    lamp += vec3(1.0, 0.012, 0.008) * (max(inside(bar), ring) * (0.85 + brake * 2.6) + cells * (0.14 + brake * 2.2));
    // Number plate recess, side vents and the lower valance.
    float recess = box(r, vec2(0.0, 0.545), vec2(0.29, 0.085), 0.03);
    cut = max(cut, gap(recess) * 0.8);
    dim = max(dim, inside(recess) * 0.35);
    float outlet = box(r, vec2(0.76, 0.5), vec2(0.045, 0.085), 0.03);
    black = max(black, inside(outlet));
    trim = max(trim, inside(p.y - 0.43 + smoothstep(0.45, 0.85, side) * 0.1));
  }`

const CABIN = /* glsl */ `
  float side = abs(p.x), u = vSkin.x;
  // Side glass between the waistline and the roof rail, tapering to a point behind the doors.
  float sill = 0.3, rail = 0.605;
  float quarter = mix(rail, sill + 0.05, smoothstep(-0.62, -1.24, p.z));
  float sideGlass = inside(max(max(sill - u, u - quarter) * 0.75, max(-1.2 - p.z, p.z - 0.8)));
  float pillar = 1.0 - inside(abs(p.z + 0.58 - (p.y - 1.0) * 0.3) - 0.03);
  float windscreen = inside(max((0.7 - u) * 0.7, 0.27 - p.z + (1.0 - u) * 0.12));
  float backlight = inside(max((0.715 - u) * 0.7, max(p.z + 0.66 - (1.0 - u) * 0.12, -1.5 - p.z)));
  float roofLight = inside(box(vec2(side, p.z), vec2(0.0, -0.17), vec2(0.42, 0.3), 0.08));
  glass = max(max(sideGlass * pillar, windscreen), max(backlight, roofLight));
  trim = max(trim, sideGlass * (1.0 - pillar));
  // Black rubber around every pane.
  float seal = max(inside(max(max(sill - 0.022 - u, u - quarter - 0.018) * 0.75, max(-1.23 - p.z, p.z - 0.84))),
    max(inside(max((0.683 - u) * 0.7, 0.245 - p.z + (1.0 - u) * 0.12)), inside(max((0.698 - u) * 0.7, max(p.z + 0.635 - (1.0 - u) * 0.12, -1.525 - p.z)))));
  trim = max(trim, seal);
  // Heating wires in the rear window and louvres over the engine.
  float wires = backlight * (1.0 - smoothstep(0.08, 0.16, abs(fract(p.z * 24.0) - 0.5))) * clamp(1.0 - fwidth(p.z) * 60.0, 0.0, 1.0);
  dim = max(dim, wires * -0.6);
  float louvre = inside(box(vec2(side, p.z), vec2(0.0, -1.64), vec2(0.36, 0.085), 0.03));
  black = max(black, louvre * smoothstep(0.1, 0.2, abs(fract(p.z * 26.0) - 0.5)));
  trim = max(trim, louvre);`

export interface Paint { material: THREE.MeshPhysicalMaterial; /** 0 to 1: how hard the brake lights shine. */ brake: { value: number } }

/** Car paint with its windows, lamps, grilles and shut lines drawn in the shader, so they stay sharp up close. */
export function carPaint(color: string, part: 'lower' | 'cabin', brake = { value: 0 }): Paint {
  const material = new THREE.MeshPhysicalMaterial({
    color, roughness: 0.36, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.25, side: THREE.DoubleSide,
  })
  material.customProgramCacheKey = () => `car-${part}`
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { flakes: { value: noiseTexture() }, brake })
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBody;\nvarying vec2 vSkin;\nvarying vec3 vOut;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBody = position;\nvSkin = uv;\nvOut = normal;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vOut;\n${PARS}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        vec3 p = vBody, facing = normalize(vOut), lamp = vec3(0.0);
        float cut = 0.0, trim = 0.0, black = 0.0, glass = 0.0, mesh = 0.0, dim = 0.0;
        ${part === 'lower' ? LOWER : CABIN}
        // The inside of the shell, glimpsed through the wheel arches.
        if (!gl_FrontFacing) { trim = 1.0; black = 1.0; glass = 0.0; lamp = vec3(0.0); }
        float bare = (1.0 - trim) * (1.0 - black) * (1.0 - glass);
        // Road film gathers low down and behind the wheels.
        float dust = smoothstep(0.62, 0.28, p.y) * (0.35 + 0.65 * texture2D(flakes, p.zy * 0.7).r) * 0.3 * bare;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.09, 0.082, 0.072), dust);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.018), trim);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004), black);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022), mesh);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008, 0.010, 0.012), glass);
        diffuseColor.rgb *= (1.0 - cut * 0.94) * (1.0 - dim);`)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
        float roughnessFactor = mix(mix(roughness, 0.62, max(trim, dust)), 0.05, glass);
        roughnessFactor = mix(roughnessFactor, 0.5, black * (1.0 - glass));`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalness * bare * (1.0 - dust) * (1.0 - cut);')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
        // Metal flakes under the lacquer tilt at random; the lacquer itself stays smooth.
        vec2 flake = texture2D(flakes, (p.zy + p.x) * 9.0).yz * 2.0 - 1.0;
        normal = normalize(normal + vec3(flake, 0.0) * 0.1 * bare * smoothstep(12.0, 3.0, vViewPosition.z));`)
      .replace('#include <clearcoat_normal_fragment_begin>', '#include <clearcoat_normal_fragment_begin>\nfloat lacquer = (1.0 - trim * 0.85) * (1.0 - black * 0.6) * (1.0 - cut);')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.clearcoat *= lacquer;')
      // Keep the sun's mirror image from flaring across the whole car.
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight, vec3(2.6));\n#include <opaque_fragment>')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += lamp;')
  }
  return { material, brake }
}
