import { MAP_IDS, type MapId, type RaceEntrant, type RaceInfo } from '../shared/protocol.ts'
import { CAR_COLORS } from './carModel.ts'
import { drawTrack, el, formatTime, setText } from './hud.ts'
import { MAPS } from './maps.ts'

const ordinal = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`

interface Frame {
  /** Milliseconds until "GO"; negative once racing. */
  toGo: number
  /** Current place, or 0 when not racing. */
  place: number
  finished: boolean
  /** Milliseconds until stragglers are cut off. */
  cutOff?: number
}

/** The countdown, race status bar, live place, results table and map picker. */
export class RaceHud {
  private race?: RaceInfo
  private myId = 0
  /** Called on each of 3, 2, 1 and GO. */
  private readonly count: (go: boolean) => void

  constructor(actions: { start(): void; practise(): void; choose(map: MapId): void; count(go: boolean): void }) {
    this.count = actions.count
    const on = (id: string, run: () => void) => el(id).addEventListener('click', (e) => {
      ;(e.currentTarget as HTMLElement).blur() // so Space goes back to drifting
      run()
    })
    on('start', actions.start)
    on('again', actions.start)
    on('practice', actions.practise)
    for (const id of ['change-map', 'again-map']) on(id, () => { el('map-picker').hidden = false })
    on('map-close', () => this.closePicker())
    addEventListener('keydown', (e) => { if (e.code === 'Escape') this.closePicker() })
    el('map-cards').replaceChildren(...MAP_IDS.map((id) => {
      const { name, blurb, points, theme } = MAPS[id]
      const card = document.createElement('button'), title = document.createElement('b'), about = document.createElement('span')
      const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      picture.setAttribute('aria-hidden', 'true')
      picture.style.background = `linear-gradient(${theme.sky.middle} -40%, ${theme.cliff?.[1] ?? theme.ground[1]} 60%)`
      drawTrack(picture, points)
      title.textContent = name
      about.textContent = blurb
      card.type = 'button'
      card.dataset.map = id
      card.append(picture, title, about)
      card.addEventListener('click', () => {
        card.blur()
        this.closePicker()
        actions.choose(id)
      })
      return card
    }))
  }

  private closePicker() { el('map-picker').hidden = true }

  update(race: RaceInfo, myId: number) {
    this.race = race
    this.myId = myId
    if (race.phase === 'racing' || race.hostId !== myId) this.closePicker()
    for (const card of document.querySelectorAll<HTMLElement>('#map-cards button')) {
      card.setAttribute('aria-pressed', String(card.dataset.map === race.map))
    }
    // Finishers first, by time; everyone else keeps grid order.
    const order = [...race.entrants].sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || a.slot - b.slot)
    el('results-rows').replaceChildren(...order.map((e, i) => this.row(e, i + 1, race.phase === 'racing')))
    const place = order.findIndex((e) => e.id === myId), mine = order[place]
    setText(el('results-title'),
      mine?.time === undefined ? (race.phase === 'racing' ? 'Finished' : 'Race over')
        : place === 0 && order.length > 1 ? 'You won!'
          : order.length === 1 ? 'Race complete' : `You finished ${ordinal(place + 1)}`)
  }

  private row(e: RaceEntrant, place: number, racing: boolean) {
    const tr = document.createElement('tr')
    if (e.id === this.myId) tr.className = 'mine'
    const cell = (...content: (string | Node)[]) => {
      const td = document.createElement('td')
      td.append(...content)
      tr.append(td)
      return td
    }
    const dot = document.createElement('i')
    dot.style.background = CAR_COLORS[e.slot]
    cell(e.time === undefined ? '–' : String(place))
    cell(dot, e.name)
    if (e.time === undefined) cell(racing ? 'Racing' : 'Did not finish').className = 'pending'
    else cell(formatTime(e.time / 1000))
    cell(e.best === undefined ? '–' : formatTime(e.best / 1000))
    return tr
  }

  frame({ toGo, place, finished, cutOff }: Frame) {
    const { race } = this
    if (!race) return
    const racing = race.phase === 'racing', isHost = race.hostId === this.myId
    const seconds = cutOff === undefined ? undefined : Math.max(0, Math.ceil(cutOff / 1000))

    const text = toGo > 3000 ? 'Get ready' : toGo > 0 ? String(Math.ceil(toGo / 1000)) : toGo > -900 ? 'GO!' : ''
    const count = el('countdown')
    if (count.textContent !== text) {
      setText(count, text)
      count.className = text === 'Get ready' ? 'words' : ''
      if (text && text !== 'Get ready') this.count(text === 'GO!')
      if (text && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        count.animate([{ transform: 'scale(1.35)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' })
      }
    }

    el('place').hidden = !place || toGo > 0
    setText(el('place-text'), place ? ordinal(place) : '')
    setText(el('place-total'), `of ${race.entrants.length}`)

    let status = ''
    if (!racing) status = isHost ? `Practice on ${MAPS[race.map].name}` : `Practice on ${MAPS[race.map].name}. Waiting for the host to start`
    else if (!place && !finished) status = 'Race in progress. You’re in the next one'
    else if (place && seconds !== undefined) status = `Race ends in ${seconds} s`
    el('status').hidden = finished || !status
    setText(el('status-text'), status)
    el('start').hidden = el('change-map').hidden = racing || !isHost

    el('results').hidden = !finished
    el('again').hidden = el('again-map').hidden = racing || !isHost
    el('practice').hidden = racing
    const waiting = racing ? (seconds === undefined ? '' : `Waiting for the others: ${seconds} s left`) : isHost ? '' : 'Waiting for the host to start the next race.'
    setText(el('results-note'), waiting)
  }
}
