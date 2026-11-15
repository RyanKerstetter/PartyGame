import {
  RUNNER_DUCK_HEIGHT,
  RUNNER_HEIGHT,
  RUNNER_WIDTH,
  type Obstacle,
} from '../../../../packages/shared/src/minigames/dodge-run.ts'

// How Dodge Run looks: a penguin on an ice floe, at dusk under the northern lights. The course is the same
// (packages/shared/src/minigames/dodge-run.ts): a penguin stands and jumps, or ducks by belly-sliding; the low and
// tall barriers are seals, the wide one a crack in the ice, and the ones that fly are seagulls (a low one swooping in,
// to slide under; a pair of them, one above the other, that cannot be jumped, only slid under; and a high one gliding
// over, to stay under). What is drawn fills the box the course collides with.

export const WIDTH = 960
export const HEIGHT = 320
export const GROUND = 270

const ICE = '#e8f6fc'
const ICE_SHADE = '#b9dcec'
const ICE_EDGE = '#6fa6c4'
const ICE_DEEP = '#4f8fb5'
const WATER = '#0c2a46'
const PENGUIN = '#1b2230'
const BELLY = '#f4f7fa'
const ORANGE = '#f29b2d'
// Seals are a warm brown with a dark edge and a light belly: nothing else in the picture is that colour, so they stand out
// against the pale ice, the blue sea and the grey icebergs behind.
const SEAL = '#9a5f3a'
const SEAL_BELLY = '#f0d9b0'
const SEAL_SPOT = '#5c3520'
// A thin soft edge, like the seagulls' (GULL_EDGE below): the seals' colours are what make them stand out.
const SEAL_EDGE = 'rgb(36 19 12 / 60%)'
const GULL = '#f4f7fa'
const GULL_WING = '#c4cfdb'
const GULL_TIP = '#2a3340'
// A thin edge round a gull, so that it shows against a pale iceberg behind.
const GULL_EDGE = 'rgb(30 45 70 / 60%)'
const BEAK = '#f5c518'
const INK = '#10151f'

type Context = CanvasRenderingContext2D

const blob = (context: Context, x: number, y: number, radiusX: number, radiusY: number, fill: string, tilt = 0, outline?: string, outlineWidth = 1): void => {
  context.fillStyle = fill
  context.beginPath()
  context.ellipse(x, y, radiusX, radiusY, tilt, 0, Math.PI * 2)
  context.fill()
  if (outline) {
    context.strokeStyle = outline
    context.lineWidth = outlineWidth
    context.stroke()
  }
}

const polygon = (context: Context, points: ReadonlyArray<readonly [number, number]>, fill: string): void => {
  context.fillStyle = fill
  context.beginPath()
  points.forEach(([px, py], index) => (index === 0 ? context.moveTo(px, py) : context.lineTo(px, py)))
  context.closePath()
  context.fill()
}

// ---------------------------------------------------------------- the scene

// A far-off iceberg with its foot at (x, base): `size` times its natural size.
const iceberg = (context: Context, x: number, base: number, size: number, color: string, shade: string): void => {
  const outline = [[0, 0], [26, -46], [52, -34], [84, -86], [112, -52], [140, -64], [172, 0]] as const
  const place = (points: ReadonlyArray<readonly [number, number]>) => points.map(([px, py]) => [x + px * size, base + py * size] as const)
  polygon(context, place(outline), color)
  polygon(context, place([[84, -86], [112, -52], [140, -64], [172, 0], [100, 0]]), shade)
}

// The sky, sea and ice, going by as the camera (how far along the course) moves, and the northern lights, which do not.
export function drawScene(context: Context, camera: number, now: number): void {
  const sky = context.createLinearGradient(0, 0, 0, GROUND)
  sky.addColorStop(0, '#0a1630')
  sky.addColorStop(0.55, '#1f4a75')
  sky.addColorStop(1, '#8cc4de')
  context.fillStyle = sky
  context.fillRect(0, 0, WIDTH, HEIGHT)
  // Stars, twinkling.
  context.fillStyle = '#ffffff'
  for (let star = 0; star < 30; star += 1) {
    context.globalAlpha = 0.35 + 0.35 * Math.sin(now / 500 + star * 1.7)
    context.fillRect((((star * 83.7 - camera * 0.01) % WIDTH) + WIDTH) % WIDTH, (star * 37.3) % 110, 2, 2)
  }
  // The northern lights: two slow ribbons.
  const ribbons = [['#5ef2b0', 62], ['#9b8cff', 100]] as const
  ribbons.forEach(([color, base], band) => {
    context.globalAlpha = 0.17
    context.fillStyle = color
    context.beginPath()
    context.moveTo(0, base)
    for (let px = 0; px <= WIDTH; px += 24) context.lineTo(px, base + Math.sin(px / 140 + now / 1600 + band * 2) * 18)
    for (let px = WIDTH; px >= 0; px -= 24) context.lineTo(px, base + 36 + Math.sin(px / 110 + now / 1300 + band) * 10)
    context.closePath()
    context.fill()
  })
  context.globalAlpha = 1
  // The sea far off, with icebergs on it: two layers, the nearer going by faster. Their feet are below the edge of the
  // floe (the floe is drawn over them), the nearer ones further down, so they sit behind it rather than hovering above.
  context.fillStyle = '#2a6a94'
  context.fillRect(0, GROUND - 42, WIDTH, 42)
  for (const [speed, size, color, shade, gap, sunk] of [[0.1, 0.55, '#7fb0cc', '#5e93b3', 280, 4], [0.26, 0.9, '#cfe9f5', '#9cc7dc', 380, 14]] as const) {
    const scrolled = camera * speed
    const first = Math.floor(scrolled / gap)
    for (let tile = first - 1; tile < first + WIDTH / gap + 2; tile += 1) {
      // Each tile has its own size, whichever is on the screen.
      const variety = 0.8 + ((tile * 7 + 100) % 3) * 0.22
      iceberg(context, tile * gap - scrolled, GROUND + sunk, size * variety, color, shade)
    }
  }
  // The floe: its snowy top, and its face going down into the water.
  const face = context.createLinearGradient(0, GROUND, 0, HEIGHT)
  face.addColorStop(0, ICE)
  face.addColorStop(0.3, '#cfe9f5')
  face.addColorStop(1, ICE_DEEP)
  context.fillStyle = face
  context.fillRect(0, GROUND, WIDTH, HEIGHT - GROUND)
  context.fillStyle = '#ffffff'
  context.fillRect(0, GROUND, WIDTH, 3)
  // The scratches a belly-slide leaves, and hairline cracks in the ice, going by with the ground.
  context.fillStyle = ICE_SHADE
  for (let mark = 0; mark < WIDTH + 90; mark += 90) context.fillRect(mark - (camera % 90), GROUND + 12, 34, 3)
  context.strokeStyle = 'rgb(255 255 255 / 55%)'
  context.lineWidth = 1.5
  for (let tile = -1; tile < WIDTH / 260 + 1; tile += 1) {
    const x = tile * 260 - (camera % 260)
    context.beginPath()
    context.moveTo(x, GROUND + 28)
    context.lineTo(x + 18, GROUND + 33)
    context.lineTo(x + 30, GROUND + 29)
    context.lineTo(x + 52, GROUND + 38)
    context.lineTo(x + 66, GROUND + 35)
    context.stroke()
  }
}

// Snow falling in front of everything.
export function drawSnow(context: Context, camera: number, now: number): void {
  context.fillStyle = '#ffffff'
  for (let flake = 0; flake < 36; flake += 1) {
    const across = ((flake * 151) % WIDTH) - camera * (0.25 + (flake % 3) * 0.12) - now * 0.012 * (flake % 4)
    const x = ((across % WIDTH) + WIDTH) % WIDTH
    const y = (((flake * 59) % GROUND) + (now / 1000) * (18 + (flake % 5) * 7)) % GROUND
    context.globalAlpha = 0.35 + (flake % 4) * 0.12
    const size = flake % 3 === 0 ? 3 : 2
    context.fillRect(x, y, size, size)
  }
  context.globalAlpha = 1
}

// ---------------------------------------------------------------- the penguin

// A penguin whose feet are `y` up from the ground, standing at `x` (the left of its box): upright, waddling as it
// slides (`stride` is how far it has gone), or on its belly if `ducking`, or tipped over and dazed if `crashed`. `color`
// is its scarf, so that each player's can be told.
export function drawPenguin(context: Context, x: number, y: number, ducking: boolean, color: string, stride: number, crashed: boolean, now: number): void {
  const feet = GROUND - y
  const airborne = y > 0
  context.save()
  if (ducking) {
    context.translate(x + 15, feet)
    bellySlide(context, color, airborne || crashed ? 0 : stride, crashed)
  } else {
    context.translate(x + 14, feet)
    if (crashed) context.rotate(-1.25)
    else context.rotate(airborne ? -0.12 : Math.sin(stride / 14) * 0.07)
    upright(context, color, stride, airborne, crashed)
  }
  context.restore()
  if (crashed) {
    // Stars going round its head.
    const height = ducking ? RUNNER_DUCK_HEIGHT : RUNNER_HEIGHT
    context.fillStyle = '#ffe28a'
    context.font = '700 14px system-ui, sans-serif'
    context.textAlign = 'center'
    for (let star = 0; star < 3; star += 1) {
      const angle = now / 260 + (star * Math.PI * 2) / 3
      context.fillText('★', x + RUNNER_WIDTH / 2 + Math.cos(angle) * 15, feet - height - 4 + Math.sin(angle) * 4)
    }
  }
}

// Drawn with its feet at the origin, facing right.
function upright(context: Context, color: string, stride: number, airborne: boolean, crashed: boolean): void {
  const swing = airborne || crashed ? 0 : Math.sin(stride / 14) * 5
  // The scarf's tail, flying behind.
  const flutter = Math.sin(stride / 9) * 3
  polygon(context, [[-3, -36], [-17, -33 + flutter], [-19, -38 + flutter], [-3, -40]], color)
  // Feet.
  const lift = airborne ? 5 : 0
  blob(context, -6 + swing, -2 - lift, 6, 2.8, ORANGE)
  blob(context, 7 - swing, -2 - lift, 6, 2.8, ORANGE)
  // The far flipper, then the body, belly and head.
  blob(context, -9, -29, 3.4, 10, PENGUIN, airborne ? 2.4 : 0.35)
  blob(context, 0, -26, 14, 24, PENGUIN)
  blob(context, 4, -24, 9, 18, BELLY)
  blob(context, 3, -43, 9.5, 9, PENGUIN)
  blob(context, 8, -41, 5, 5.5, BELLY)
  blob(context, 7.5, -45, 2.6, 2.6, '#ffffff')
  blob(context, 8.3, -45, 1.2, 1.2, INK)
  polygon(context, [[12, -43], [21, -40], [12, -37.5]], ORANGE)
  // The scarf, and the near flipper held out behind (or up, in the air).
  blob(context, 2, -34.5, 10.5, 3.4, color)
  blob(context, -4, -28, 3.6, 11, PENGUIN, airborne ? 2.7 : 0.45 + Math.sin(stride / 14) * 0.2)
}

// Drawn with its belly on the ground at the origin, facing right, with a spray of ice behind.
function bellySlide(context: Context, color: string, stride: number, crashed: boolean): void {
  if (!crashed) {
    context.fillStyle = '#ffffff'
    for (let flake = 0; flake < 6; flake += 1) {
      const spread = (flake * 7 + (stride * 0.6) % 7)
      context.globalAlpha = 0.85 - flake * 0.12
      context.beginPath()
      context.arc(-20 - spread, -2 - ((Math.sin(stride / 6 + flake * 2) + 1) * 4), 2.6 - flake * 0.25, 0, Math.PI * 2)
      context.fill()
    }
    context.globalAlpha = 1
  }
  const flutter = Math.sin(stride / 9) * 2
  // The scarf's tail, and the feet sticking out behind.
  polygon(context, [[8, -14], [-8, -17 + flutter], [-10, -13 + flutter], [8, -10]], color)
  blob(context, -17, -9, 4.5, 2.6, ORANGE, -0.4)
  blob(context, -3, -6, 9, 3, PENGUIN, 0.15)
  blob(context, 0, -10, 14, 9.5, PENGUIN)
  blob(context, 1, -3.5, 12.5, 3, BELLY)
  blob(context, 11, -12, 6.5, 6, PENGUIN)
  blob(context, 13.5, -10.5, 3.4, 3, BELLY)
  blob(context, 13, -14, 1.8, 1.8, '#ffffff')
  blob(context, 13.6, -14, 0.9, 0.9, INK)
  polygon(context, [[16.5, -12.5], [24, -10.5], [16.5, -8.5]], ORANGE)
  blob(context, 6.5, -10.5, 2.2, 7, color, 0.15)
}

// ---------------------------------------------------------------- the obstacles

// A seal: a pup sitting up, or (`rearing`) a big one come up out of a hole in the ice. Its box is `width` by `height`
// standing on the ground, and it faces left, the way the penguin comes from.
function seal(context: Context, x: number, width: number, height: number, rearing: boolean): void {
  const cx = x + width / 2
  const base = GROUND
  if (rearing) blob(context, cx, base, 17, 4.5, WATER)
  // A shadow on the ice, so it is standing on it. Not under the big one, which is up out of a hole: the hole is
  // under it, and a see-through shadow over the hole looked like a smudge.
  if (!rearing) blob(context, cx, base + 1, width * 0.75, 4, 'rgb(15 35 60 / 38%)')
  const bodyHeight = rearing ? 26 : 19
  const bodyWidth = width / 2
  blob(context, cx, base - bodyHeight + (rearing ? 2 : 0), bodyWidth, bodyHeight, SEAL, 0, SEAL_EDGE)
  blob(context, cx - 2, base - bodyHeight * 0.8, bodyWidth * 0.62, bodyHeight * 0.7, SEAL_BELLY)
  // A pale shine along its back.
  blob(context, cx + 3, base - bodyHeight * 1.55, bodyWidth * 0.45, 1.8, 'rgb(255 236 205 / 55%)', -0.25)
  // Spots on its back, and a flipper at its side.
  for (const [dx, dy, size] of [[5, 0.55, 1.8], [7, 0.95, 1.5], [3, 1.3, 1.6]] as const) blob(context, cx + dx, base - bodyHeight * dy, size, size, SEAL_SPOT)
  blob(context, cx + 1, base - bodyHeight * 0.75, 2.6, bodyHeight * 0.38, SEAL_SPOT, -0.35)
  const headY = base - height + 9.5
  blob(context, cx - 1, headY, 9.5, 9.5, SEAL, 0, SEAL_EDGE)
  blob(context, cx - 8, headY + 2.5, 5.5, 4, SEAL_BELLY, 0, SEAL_EDGE)
  blob(context, cx - 12, headY + 1, 1.7, 1.5, INK)
  blob(context, cx - 3, headY - 3, 1.8, 1.8, INK)
  context.strokeStyle = SEAL_EDGE
  context.lineWidth = 1
  context.beginPath()
  for (const slant of [-3, 0, 3]) {
    context.moveTo(cx - 9, headY + 3 + slant * 0.3)
    context.lineTo(cx - 17, headY + 3 + slant)
  }
  context.stroke()
  // A flipper on the ice.
  blob(context, cx + width * 0.35, base - 5, 6, 2.8, SEAL, -0.3, SEAL_EDGE)
}

// A crack across the ice: its lips heaved up either side of a dark gap down into the ice.
function crack(context: Context, x: number, width: number, height: number): void {
  const base = GROUND
  // The gap, going down into the ice, and dark between the lips above it.
  polygon(context, [[x + 27, base], [x + width - 27, base], [x + width - 30, base + 14], [x + width - 28, base + 26], [x + 33, base + 36], [x + 32, base + 20], [x + 29, base + 10]], WATER)
  polygon(context, [[x + 28, base], [x + 28.5, base - height * 0.25], [x + width - 28.5, base - height * 0.25], [x + width - 28, base]], '#1b4468')
  const left = [[x, base], [x + 4, base - height * 0.35], [x + 10, base - height * 0.65], [x + 17, base - height], [x + 25, base - height * 0.6], [x + 28, base - height * 0.25], [x + 29, base]] as const
  const right = [[x + width - 29, base], [x + width - 28, base - height * 0.3], [x + width - 24, base - height * 0.9], [x + width - 16, base - height * 0.55], [x + width - 10, base - height * 0.78], [x + width - 4, base - height * 0.35], [x + width, base]] as const
  for (const lip of [left, right]) {
    polygon(context, lip, ICE)
    context.strokeStyle = ICE_EDGE
    context.lineWidth = 2
    context.lineJoin = 'round'
    context.beginPath()
    lip.forEach(([px, py], index) => (index === 0 ? context.moveTo(px, py) : context.lineTo(px, py)))
    context.stroke()
  }
  // The inner faces of the lips, in shade.
  polygon(context, [[x + 17, base - height], [x + 25, base - height * 0.6], [x + 28, base - height * 0.25], [x + 29, base], [x + 22, base]], ICE_SHADE)
  polygon(context, [[x + width - 24, base - height * 0.9], [x + width - 29, base - height * 0.4], [x + width - 29, base], [x + width - 18, base]], ICE_SHADE)
}

// A seagull in a box `width` by `height` whose top is at `top`, facing left: swooping in low, nose down and flapping
// hard, or gliding high with slow beats.
function gull(context: Context, x: number, top: number, width: number, height: number, now: number, swooping: boolean, scale = 1): void {
  const cx = x + width / 2
  const cy = top + height / 2
  const flap = Math.sin(now / (swooping ? 70 : 170) + x * 0.05)
  context.save()
  context.translate(cx, cy)
  context.scale(scale, scale)
  if (swooping) context.rotate(-0.28)
  const wing = (reach: number, color: string): void => {
    const tipX = 8 + reach * 3
    const tipY = -flap * 9 * (reach === 0 ? 1 : 0.7) - 1
    context.fillStyle = color
    context.beginPath()
    context.moveTo(-6, 0)
    context.quadraticCurveTo(2, -flap * 13, tipX, tipY)
    context.quadraticCurveTo(4, -flap * 3 + 5, 7, 2)
    context.closePath()
    context.fill()
    context.strokeStyle = GULL_EDGE
    context.lineWidth = 1
    context.stroke()
    // The dark tip.
    context.strokeStyle = GULL_TIP
    context.lineWidth = 2.2
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(tipX - 4, tipY + (flap > 0 ? 1.5 : -1.5))
    context.lineTo(tipX, tipY)
    context.stroke()
  }
  wing(1, GULL_WING)
  // The body, a tail, then the head and beak.
  polygon(context, [[10, 0], [19, -1.5], [18, 3], [10, 4]], GULL)
  blob(context, 0, 1, 12, 5, GULL, 0, GULL_EDGE)
  blob(context, -12, -1, 4.6, 4.2, GULL, 0, GULL_EDGE)
  polygon(context, [[-15.5, -1.5], [-22, 1 + (swooping ? 1.5 : 0)], [-15.5, 1.5]], BEAK)
  blob(context, -13, -2, 1.1, 1.1, INK)
  wing(0, GULL)
  context.restore()
}

export function drawObstacle(context: Context, obstacle: Obstacle, x: number, now: number): void {
  switch (obstacle.kind) {
    case 'low':
      seal(context, x, obstacle.width, obstacle.height, false)
      return
    case 'tall':
      seal(context, x, obstacle.width, obstacle.height, true)
      return
    case 'wide':
      crack(context, x, obstacle.width, obstacle.height)
      return
    case 'flock': {
      // Two swooping gulls, one above the other (beating out of step), filling the box between them.
      const each = obstacle.height / 2
      gull(context, x, GROUND - obstacle.y - each, obstacle.width, each, now, true, 1.2)
      gull(context, x + 4, GROUND - obstacle.y - obstacle.height, obstacle.width, each, now + 130, true, 1.2)
      return
    }
    case 'drone':
    case 'high':
      gull(context, x, GROUND - obstacle.y - obstacle.height, obstacle.width, obstacle.height, now, obstacle.kind === 'drone')
  }
}
