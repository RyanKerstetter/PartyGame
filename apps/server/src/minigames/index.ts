import type { AnyServerMinigame } from '../minigame.js'
import bumperCars from './bumper-cars.js'
import chaosCircuit from './chaos-circuit.js'
import circleDraw from './circle-draw.js'
import coinRecall from './coin-recall.js'
import coinRush from './coin-rush.js'
import colorClash from './color-clash.js'
import colorMixer from './color-mixer.js'
import crossfire from './crossfire.js'
import crumble from './crumble.js'
import dodgeball from './dodgeball.js'
import dodgeRun from './dodge-run.js'
import duckShoot from './duck-shoot.js'
import echoSequence from './echo-sequence.js'
import estimation from './estimation.js'
import exactTime from './exact-time.js'
import hammerThrow from './hammer-throw.js'
import packIt from './pack-it.js'
import quickDraw from './quick-draw.js'
import ringOut from './ring-out.js'
import robotRumble from './robot-rumble.js'
import slingshot from './slingshot.js'
import stack from './stack.js'
import tanks from './tanks.js'
import tugOfWar from './tug-of-war.js'
import twoCars from './two-cars.js'

// The server half of every minigame in the catalog (packages/shared/src/minigames/catalog.ts), by id.
export const serverMinigames: ReadonlyMap<string, AnyServerMinigame> = new Map(
  [
    exactTime,
    quickDraw,
    circleDraw,
    estimation,
    colorMixer,
    coinRush,
    crumble,
    slingshot,
    robotRumble,
    tugOfWar,
    stack,
    ringOut,
    crossfire,
    dodgeRun,
    duckShoot,
    tanks,
    chaosCircuit,
    colorClash,
    echoSequence,
    hammerThrow,
    coinRecall,
    bumperCars,
    packIt,
    twoCars,
    dodgeball,
  ].map((minigame) => [minigame.info.id, minigame]),
)
