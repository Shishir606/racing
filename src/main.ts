import * as THREE from 'three'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { CODE_LENGTH, type CarState, type MapId, type PlayerInfo, type RaceInfo } from '../shared/protocol.ts'
import engineUrl from './assets/engine.pcm?url'
import { CarModel, REAR_WHEEL } from './carModel.ts'
import { HANDHELD } from './device.ts'
import { Effects } from './effects.ts'
import { Minimap, el, formatTime, renderPlayers, setText } from './hud.ts'
import { LapCounter } from './lap.ts'
import { LookControls, REST } from './look.ts'
import { MAPS } from './maps.ts'
import { Connection, RemoteTimeline } from './net.ts'
import { RaceHud } from './raceHud.ts'
import { CAR_HALF_WIDTH, STEP, TOP_SPEED, handbrake, spawn, stepCar, type CarBody, type Controls } from './physics.ts'
import { Sound } from './sound.ts'
import { TouchControls } from './touch.ts'
import { EDGE, loadTrack, locate, placeOnTrack, sampleAt, sampleCount, trackLength, wrapAngle, type TrackHit } from './track.ts'
import { buildWorld } from './world.ts'

// ---------- Renderer ----------
// The scene is drawn into `picture` below, so the page's own canvas needs no depth buffer.
const renderer = new THREE.WebGLRenderer({ canvas: el<HTMLCanvasElement>('view'), depth: false, powerPreference: 'high-performance' })
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 2600)
const effects = new Effects(scene)
const minimap = new Minimap()
const sound = new Sound(engineUrl)

// Draw in high dynamic range first, so bright things can glow before being fitted to the screen.
// These are the game's largest buffers: this format packs a pixel into 4 bytes, half of what HalfFloatType takes.
const HDR = { format: THREE.RGBFormat, type: THREE.UnsignedInt101111Type } as const
const picture = new THREE.WebGLRenderTarget(1, 1, { samples: HANDHELD ? 2 : 4, ...HDR })
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.22, 0.5, 1.1)
for (const t of [bloom.renderTargetBright, ...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical]) Object.assign(t.texture, HDR)
const output = new OutputPass()
output.renderToScreen = true
// Soft leaf edges leave the picture slightly see-through; keep the page behind from showing.
output.material.fragmentShader = output.material.fragmentShader.replace(/\}\s*$/, 'gl_FragColor.a = 1.0;\n}')
function draw(dt: number) {
  renderer.setRenderTarget(picture)
  renderer.render(scene, camera)
  bloom.render(renderer, picture, picture, dt, false)
  output.render(renderer, picture, picture, dt, false)
}

let mapId: MapId = 'hills'
let world: ReturnType<typeof buildWorld>
function loadMap(id: MapId) {
  const { points, theme } = MAPS[id]
  mapId = id
  loadTrack(points, theme.venue)
  world?.dispose()
  world = buildWorld(renderer, scene, theme)
  renderer.toneMappingExposure = theme.exposure
  effects.clear()
  minimap.show(points)
}
loadMap(mapId)

// Phone screens are so dense that 1.5 already looks sharp, and it keeps them cool.
const maxRatio = Math.min(devicePixelRatio, HANDHELD ? 1.5 : 2)
let ratio = maxRatio
let resized = true
function resize() {
  const { clientWidth, clientHeight } = renderer.domElement
  renderer.setPixelRatio(ratio)
  renderer.setSize(Math.max(1, clientWidth), Math.max(1, clientHeight), false)
  const { width, height } = renderer.domElement
  picture.setSize(width, height)
  const glow = HANDHELD ? 0.5 : 1
  bloom.setSize(width * glow, height * glow)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
}
// Applied just before drawing: resizing clears the canvas, which would otherwise flash.
new ResizeObserver(() => { resized = true }).observe(renderer.domElement)
// Phones may take the graphics card away from a page in the background. Reflections are drawn, not loaded, so redo them.
renderer.domElement.addEventListener('webglcontextrestored', () => loadMap(mapId))

/**
 * Trade a little resolution for a steady frame rate on slower machines. A reduction is kept only
 * if it helps: a browser throttled by a 30 Hz display or battery saver should stay sharp.
 */
const WINDOW = 1.5
const quality = { time: 0, frames: 0, before: 0, settledUntil: 3 }
function keepSmooth(dt: number, now: number) {
  if (dt > 0.25 || now < quality.settledUntil) { quality.time = quality.frames = 0; return }
  quality.time += dt
  quality.frames++
  if (quality.time < WINDOW) return
  const average = quality.time / quality.frames
  quality.time = quality.frames = 0
  if (quality.before && average > quality.before * 0.92) {
    ratio = maxRatio
    quality.before = 0
    quality.settledUntil = now + 60
    resize()
  } else if (average > 1 / 50 && ratio > Math.min(0.75, maxRatio)) {
    ratio = Math.max(Math.min(0.75, maxRatio), ratio * 0.8)
    quality.before = average
    resize()
  } else quality.before = 0
}

// ---------- Input ----------
const held = new Set<string>()
const DRIVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']
const touch = new TouchControls()
const look = new LookControls()
const canReset = () => !frozen(performance.now()) && !finished()
addEventListener('keydown', (e) => {
  if (!me || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target instanceof HTMLButtonElement && (e.code === 'Space' || e.code === 'Enter')) return
  if (DRIVE_KEYS.includes(e.code)) { held.add(e.code); touch.show(false); e.preventDefault() }
  if (e.code === 'KeyR' && !e.repeat && canReset()) resetCar()
  if (e.code === 'KeyC') look.reset()
  if (e.code === 'KeyM' && !e.repeat) toggleSound()
})
addEventListener('keyup', (e) => held.delete(e.code))
addEventListener('blur', () => { held.clear(); touch.release() })
const down = (...codes: string[]) => (codes.some((c) => held.has(c)) ? 1 : 0)
function readControls(): Controls {
  const thumbs = touch.read()
  return {
    throttle: down('KeyW', 'ArrowUp') || thumbs.throttle,
    brake: down('KeyS', 'ArrowDown') || thumbs.brake,
    steer: down('KeyA', 'ArrowLeft') - down('KeyD', 'ArrowRight') || thumbs.steer,
    drift: held.has('Space') || thumbs.drift,
  }
}
el('reset').addEventListener('click', () => { if (me && canReset()) resetCar() })
el('reset-view').addEventListener('click', (e) => {
  ;(e.currentTarget as HTMLElement).blur() // so Space goes back to drifting
  look.reset()
})
const showMuted = () => setText(el('mute'), sound.muted ? 'Unmute' : 'Mute')
function toggleSound() { sound.toggle(); showMuted() }
showMuted()
el('mute').addEventListener('click', () => {
  el('mute').blur() // so Space drifts instead of pressing the button
  toggleSound()
})
// iPhones only allow this for videos, so the button appears only where it works.
el('fullscreen').hidden = !document.fullscreenEnabled
el('fullscreen').addEventListener('click', () => {
  const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })
  change.catch(() => {})
})
document.addEventListener('fullscreenchange', () => setText(el('fullscreen'), document.fullscreenElement ? 'Exit full screen' : 'Full screen'))

// ---------- Players ----------
interface Local { info: PlayerInfo; model: CarModel; body: CarBody; previous: CarBody; lastForward: number }
interface Remote { info: PlayerInfo; model: CarModel; timeline: RemoteTimeline; lastForward: number; slide: number; distance: number }
let me: Local | undefined
const others = new Map<number, Remote>()
const lap = new LapCounter()

function addRemote(info: PlayerInfo) {
  const model = new CarModel(info.slot, info.name)
  model.root.visible = false // until the first snapshot says where it is
  scene.add(model.root)
  others.set(info.id, { info, model, timeline: new RemoteTimeline(), lastForward: 0, slide: 0, distance: -1 })
}

function removeRemote(id: number) {
  others.get(id)?.model.dispose()
  others.delete(id)
  minimap.remove(id)
  effects.forget(`${id}:`)
}

function resetCar() {
  if (!me) return
  const hit = locate(me.body.x, me.body.z)
  const s = sampleAt(Math.round(hit.progress * sampleCount))
  me.body = { x: s.x, z: s.z, heading: Math.atan2(s.tx, s.tz), vx: 0, vz: 0, steer: 0, slide: 0 }
  me.previous = { ...me.body }
}

// ---------- Race ----------
let race: RaceInfo = { phase: 'lobby', map: mapId, hostId: 0, startAt: 0, laps: 0, entrants: [] }
/** "GO" on this page's clock. */
let goAt = 0
let myFinish: { startAt: number; time: number; best: number } | undefined
let practising = false
const raceHud = new RaceHud({
  start: () => connection.post({ type: 'start' }),
  practise: () => { practising = true; lap.reset() },
  choose: (map) => connection.post({ type: 'map', map }),
  count: (go) => sound.live?.beep(go),
})
const myEntry = () => (race.phase === 'lobby' ? undefined : race.entrants.find((e) => e.id === me?.info.id))
const inRace = () => race.phase === 'racing' && !!myEntry()
/** Held on the grid until the start. */
const frozen = (time: number) => inRace() && time < goAt
/** Our race is over and the results are up. */
const finished = () => !practising && !!myEntry() && (race.phase === 'results' || myFinish?.startAt === race.startAt)

/** Looking around is for practice and the grid. The camera heads back just before "GO", to be behind the car in time. */
const canLook = (time: number) => !!me && !finished() && (!inRace() || time < goAt - 1000)

/** Put everyone on another map: we go to our grid spot, the others appear once they have loaded it. */
function changeMap(id: MapId) {
  if (id === mapId) return
  loadMap(id)
  for (const other of others.values()) {
    other.timeline = new RemoteTimeline()
    other.model.root.visible = false
    other.distance = -1
  }
  if (!me) return
  sendToGrid(me)
  lap.reset()
}

function sendToGrid(car: Local) {
  car.body = spawn(car.info.slot)
  car.previous = { ...car.body }
  car.lastForward = 0
  snapCamera()
}

function setRace(next: RaceInfo) {
  changeMap(next.map)
  const isNew = next.phase === 'racing' && next.startAt !== race.startAt
  race = next
  if (isNew && me && myEntry()) {
    sendToGrid(me)
    lap.reset()
    practising = false
    goAt = connection.toLocal(race.startAt)
  }
  // Also covers a finish that was lost because the connection dropped at the line.
  if (inRace() && myFinish?.startAt === race.startAt && myEntry()!.time === undefined) connection.post({ type: 'finish', ...myFinish })
  raceHud.update(race, me?.info.id ?? 0)
}

/** Place among everyone racing, based on where cars are drawn so it matches what you see. */
function racePlace(distance: number) {
  let place = 1
  for (const e of race.entrants) {
    if (e.id === me?.info.id) continue
    if (e.time !== undefined || (others.get(e.id)?.distance ?? -Infinity) > distance) place++
  }
  return place
}

const refreshPlayers = () => me && renderPlayers([me.info, ...[...others.values()].map((o) => o.info)], me.info.id)

const connection = new Connection({
  welcome(code, you, players, raceNow) {
    for (const id of [...others.keys()]) removeRemote(id)
    changeMap(raceNow.map)
    connection.post({ type: 'loaded', map: mapId })
    const body = me?.body ?? spawn(you.slot) // keep our place when reconnecting
    if (me) { me.model.dispose(); minimap.remove(me.info.id) }
    const model = new CarModel(you.slot)
    scene.add(model.root)
    const first = !me
    me = { info: you, model, body, previous: { ...body }, lastForward: 0 }
    players.forEach(addRemote)
    refreshPlayers()
    setText(el('room-code'), code)
    history.replaceState(null, '', `?room=${code}`)
    setRace(raceNow)
    if (first) {
      el('menu').hidden = true
      el('hud').hidden = false
      ;(document.activeElement as HTMLElement | null)?.blur()
      snapCamera()
      setTimeout(() => { for (const id of ['help', 'help-keys']) el(id).style.opacity = '0' }, 9000)
    }
  },
  race(next) {
    const changed = next.map !== mapId
    setRace(next)
    if (changed) connection.post({ type: 'loaded', map: mapId })
  },
  joined(player) { addRemote(player); refreshPlayers() },
  left(id) { removeRemote(id); refreshPlayers() },
  state(id, s) { others.get(id)?.timeline.push(s, performance.now()) },
  error(message) {
    setBusy(false)
    setText(el('error'), message)
    el('menu').hidden = false
    el('hud').hidden = true
    if (me) { me.model.dispose(); minimap.remove(me.info.id); me = undefined }
    for (const id of [...others.keys()]) removeRemote(id)
  },
  connection(online) { el('offline').hidden = online },
})

// ---------- Menu ----------
const nameInput = el<HTMLInputElement>('name'), codeInput = el<HTMLInputElement>('code')
nameInput.value = localStorage.getItem('name') ?? ''
const invite = new URLSearchParams(location.search).get('room')?.slice(0, CODE_LENGTH).toUpperCase() ?? ''
codeInput.value = invite
if (invite.length === CODE_LENGTH) {
  // Opened from a friend's link: joining them is the obvious next step.
  setText(el('menu-title'), 'Join the race')
  setText(el('accept'), `Join room ${invite}`)
  setText(el('create'), 'Create a new room')
  el('accept').hidden = false
  el('create').classList.add('quiet')
  el('or').hidden = el('join-row').hidden = true
}
function setBusy(busy: boolean) {
  for (const id of ['create', 'join', 'accept']) el<HTMLButtonElement>(id).disabled = busy
}
function enter(code?: string) {
  setText(el('error'), '')
  setBusy(true)
  const name = nameInput.value.trim() || 'Racer'
  localStorage.setItem('name', name)
  connection.enter(name, code)
}
el('create').addEventListener('click', () => enter())
el('menu-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const code = codeInput.value.trim().toUpperCase()
  if (code.length === CODE_LENGTH) enter(code)
  else setText(el('error'), `Enter the ${CODE_LENGTH}-letter room code.`)
})
const canShare = HANDHELD && !!navigator.share
const copyLabel = canShare ? 'Invite' : 'Copy link'
setText(el('copy-text'), copyLabel)
el('copy').addEventListener('click', async (e) => {
  ;(e.currentTarget as HTMLElement).blur() // so Space drifts instead of pressing the button
  if (canShare) return navigator.share({ title: document.title, url: location.href }).catch(() => {}) // closed without sharing
  let text = 'Copied'
  try { await navigator.clipboard.writeText(location.href) } catch { text = 'Copy the address bar' }
  setText(el('copy-text'), text)
  setTimeout(() => setText(el('copy-text'), copyLabel), 1800)
})

// ---------- Camera ----------
const view = { yaw: 0, y: 0, fov: 60, orbit: 0, lift: REST.lift, distance: REST.distance, ready: false }
const focus = new THREE.Vector3()
function snapCamera() { view.ready = false; look.reset() }

function chase(dt: number, position: THREE.Vector3, body: CarBody, orbiting: boolean) {
  const speed = Math.hypot(body.vx, body.vz)
  // Look partly along the direction of travel so slides swing the car, not the world.
  const forward = body.vx * Math.sin(body.heading) + body.vz * Math.cos(body.heading)
  const travel = forward > 4 ? wrapAngle(Math.atan2(body.vx, body.vz) - body.heading) : 0
  const yaw = body.heading + travel * 0.55
  if (!view.ready) Object.assign(view, { yaw, y: position.y, fov: 60, orbit: 0, lift: REST.lift, distance: REST.distance, ready: true })
  view.yaw += wrapAngle(yaw - view.yaw) * (1 - Math.exp(-6.5 * dt))
  view.y += (position.y - view.y) * (1 - Math.exp(-10 * dt))
  view.fov += (58 + 17 * Math.min(1, speed / TOP_SPEED) ** 1.5 - view.fov) * (1 - Math.exp(-3 * dt))
  // Circle the car once its race is done, and swing back behind it afterwards.
  if (orbiting) view.orbit += dt * 0.3
  else if (look.moved) view.orbit += (look.orbit - view.orbit) * (1 - Math.exp(-18 * dt))
  else view.orbit = wrapAngle(view.orbit) * Math.exp(-5 * dt)
  const ease = 1 - Math.exp((look.moved ? -18 : -5) * dt)
  view.lift += (look.lift - view.lift) * ease
  view.distance += (look.distance - view.distance) * ease
  // Look up the road when driving normally, and at the car itself when viewing it from elsewhere.
  const away = Math.hypot(view.orbit, view.lift - REST.lift, (view.distance - REST.distance) / 4)
  const ahead = 5 * Math.max(0, 1 - away * 2)
  const back = view.distance * Math.cos(view.lift), sin = Math.sin(view.yaw + view.orbit), cos = Math.cos(view.yaw + view.orbit)
  const x = position.x - sin * back, z = position.z - cos * back
  // Stay above the road or the hillside, whichever way the car is seen from.
  const y = Math.max(view.y + 1.05 + view.distance * Math.sin(view.lift), world.terrain(x, z).height + 0.65)
  camera.position.set(x, y, z)
  camera.lookAt(position.x + sin * ahead, view.y + 1.05, position.z + cos * ahead)
  focus.set(position.x + sin * 45, position.y, position.z + cos * 45)
}

/** Slow flyover behind the menu. */
function flyover(time: number) {
  const i = (time * 9 / trackLength) * sampleCount
  const point = (k: number) => {
    const a = sampleAt(Math.floor(k)), b = sampleAt(Math.floor(k) + 1), f = k - Math.floor(k)
    return new THREE.Vector3(a.x, a.y, a.z).lerp(new THREE.Vector3(b.x, b.y, b.z), f)
  }
  const p = point(i), ahead = point(i + 40)
  camera.position.set(p.x, p.y + 15, p.z)
  camera.lookAt(ahead.x, ahead.y + 1, ahead.z)
  focus.copy(p).lerp(ahead, 0.7)
}

// ---------- Main loop ----------
/** `time` is the moment of this physics step, so finish times don't depend on frame rate. */
function trackLap(body: CarBody, time: number) {
  if (!lap.update(locate(body.x, body.z).progress, time)) return
  if (!inRace() || finished() || lap.count <= race.laps) return
  myFinish = { startAt: race.startAt, time: time - goAt, best: lap.best }
  connection.post({ type: 'finish', ...myFinish })
  raceHud.update(race, me!.info.id)
}

/** After the flag the car brakes itself to a gentle stop. */
const coast = (body: CarBody): Controls => ({
  throttle: 0, steer: 0, drift: false,
  brake: body.vx * Math.sin(body.heading) + body.vz * Math.cos(body.heading) > 0.5 ? 0.3 : 0,
})

const againstBarrier = ({ lateral, wall }: TrackHit) => Math.abs(lateral) > wall - CAR_HALF_WIDTH - 0.05
/** Nothing but a barrier changes the car's velocity this much in one physics step, in m/s. */
const HIT = 1.5
function hearCrash({ previous: a, body: b }: Local) {
  const impact = Math.hypot(b.vx - a.vx, b.vz - a.vz)
  if (impact > HIT && againstBarrier(locate(b.x, b.z))) sound.live?.crash(impact)
}

const wheelPoint = new THREE.Vector3()
function rearWheels(id: number, model: CarModel, sliding: boolean) {
  for (const side of [1, -1]) {
    wheelPoint.set(side * REAR_WHEEL.x, 0.03, REAR_WHEEL.z).applyQuaternion(model.root.quaternion).add(model.root.position)
    effects.wheel(`${id}:${side}`, wheelPoint, sliding)
  }
}

let last = performance.now(), pending = 0
const shown: CarBody = { x: 0, z: 0, heading: 0, vx: 0, vz: 0, steer: 0, slide: 0 }

function frame(now: number) {
  requestAnimationFrame(frame)
  const elapsed = Math.max(0, (now - last) / 1000)
  last = now
  keepSmooth(elapsed, now / 1000)
  const dt = Math.min(elapsed, 0.25)

  if (me) {
    if (inRace() && now < goAt) goAt = connection.toLocal(race.startAt) // keeps improving as the clock syncs
    const input = readControls()
    pending += dt
    while (pending >= STEP) {
      pending -= STEP
      me.previous = { ...me.body }
      const time = now - pending * 1000
      if (frozen(time)) continue
      stepCar(me.body, finished() ? coast(me.body) : input)
      hearCrash(me)
      trackLap(me.body, time)
    }
    // Draw between the last two physics steps so motion is even at any refresh rate.
    const { previous: a, body: b } = me, f = pending / STEP
    for (const k of ['x', 'z', 'vx', 'vz', 'steer', 'slide'] as const) shown[k] = a[k] + (b[k] - a[k]) * f
    shown.heading = a.heading + wrapAngle(b.heading - a.heading) * f

    const { model } = me
    const hit = placeOnTrack(shown.x, shown.z, shown.heading, model.root.position, model.root.quaternion)
    const forward = shown.vx * Math.sin(shown.heading) + shown.vz * Math.cos(shown.heading)
    model.animate(dt, forward, shown.steer, shown.slide, dt ? (forward - me.lastForward) / dt : 0)
    me.lastForward = forward
    rearWheels(me.info.id, model, shown.slide > 0.45 && Math.abs(forward) > 8)
    sound.live?.update(dt, {
      speed: Math.abs(forward), throttle: finished() ? 0 : input.throttle * (1 - 0.8 * handbrake(input, forward)), slide: shown.slide,
      offRoad: Math.abs(hit.lateral) > EDGE + 0.6, scraping: againstBarrier(hit),
    })
    minimap.move(me.info.id, me.info.slot, shown.x, shown.z, true)
    look.allow(canLook(now))
    chase(dt, model.root.position, shown, finished())
    el('reset-view').hidden = !look.moved
    const distance = lap.distance(locate(shown.x, shown.z).progress)
    const parked = Math.hypot(me.body.vx, me.body.vz) < 0.05
    connection.send(now, parked, () => {
      // Only as many digits as the eye can notice: this is most of the server's traffic.
      const c = me!.body, r = (v: number, digits: number) => Number(v.toFixed(digits))
      return [r(now, 1), r(c.x, 2), r(c.z, 2), r(c.heading, 3), r(c.vx, 2), r(c.vz, 2), r(c.steer, 2), c.slide > 0.45 ? 1 : 0, r(distance, 4)] satisfies CarState
    })

    setText(el('speed'), String(Math.round(Math.hypot(shown.vx, shown.vz) * 3.6)))
    const racing = inRace() && !finished()
    setText(el('lap'), racing || finished() ? `${Math.min(race.laps, Math.max(1, lap.count))}/${race.laps}` : lap.count ? String(lap.count) : '–')
    const clock = racing ? now - goAt : finished() ? (myEntry()?.time ?? myFinish?.time ?? 0) : lap.count ? now - lap.startedAt : 0
    setText(el('time'), formatTime(Math.max(0, clock) / 1000))
    setText(el('best'), lap.best < Infinity ? formatTime(lap.best / 1000) : '–')
    el('touch').hidden = el('tools').hidden = finished()
    raceHud.frame({
      toGo: racing ? goAt - now : -Infinity,
      place: racing ? racePlace(distance) : 0,
      finished: finished(),
      cutOff: race.finishBy === undefined ? undefined : connection.toLocal(race.finishBy) - now,
    })
  } else {
    flyover(now / 1000)
    sound.live?.silence()
  }

  for (const [id, other] of others) {
    const p = other.timeline.sample(now)
    if (!p) continue
    const { model } = other
    other.distance = p.distance
    placeOnTrack(p.x, p.z, p.heading, model.root.position, model.root.quaternion)
    model.clearView(model.root.position.distanceTo(camera.position))
    const forward = p.vx * Math.sin(p.heading) + p.vz * Math.cos(p.heading)
    other.slide += ((p.drifting ? 1 : 0) - other.slide) * (1 - Math.exp(-8 * dt))
    model.animate(dt, forward, p.steer, other.slide, dt ? (forward - other.lastForward) / dt : 0)
    other.lastForward = forward
    rearWheels(id, model, p.drifting && Math.abs(forward) > 8)
    minimap.move(id, other.info.slot, p.x, p.z, false)
  }

  if (resized) { resized = false; resize() }
  // An upright phone is narrow, so open the view up until enough of the road fits across it.
  const fov = me ? view.fov : 55, across = THREE.MathUtils.degToRad(fov * 0.75)
  camera.fov = Math.max(fov, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(across / 2) / camera.aspect)))
  camera.updateProjectionMatrix()
  effects.update(dt, renderer.domElement.height, camera.fov)
  // Five red lights come on one by one, then all go out at "GO".
  const toGo = goAt - now
  world.startLights?.(inRace() && toGo > 0 ? Math.min(5, Math.max(0, Math.ceil((3600 - toGo) / 600))) : 0)
  world.follow(focus, camera.position, me?.model.root)
  draw(dt)
}
requestAnimationFrame(frame)

if (import.meta.env.DEV) {
  Object.assign(window, { game: { draw, loadMap, renderer, camera, look, scene, others, lap, held, get race() { return race }, connection, sound, get me() { return me }, get ratio() { return ratio } } })
}
