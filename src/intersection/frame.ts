import type { Direction } from '../survey/types.ts'

export type VehicleBody = 'car' | 'van' | 'truck' | 'bus'
export type Paint = 'red' | 'blue' | 'green' | 'white' | 'grey' | 'dark'
export type BodySize = readonly [length: number, width: number]
export const pedestrianSize: BodySize = [0.6, 0.58]
export type Point = { x: number; y: number }
export type Placement = Point & { yaw: number }

// Render coordinates are metres on the road surface, (X, -Z) in Three.js.
// The origin is the intersection centre. Yaw is in radians CCW from +X.
// The centre of the body, not the bumper, is the reference point.
export interface Motion extends Placement {
  speed: number
  travelled: number
  initialYaw: number
  curvature: number
  frontTravel: number
  rearTravel: number
  frontTurn: number
}
export interface RenderActor {
  index: number
  agent: { id: string; body: VehicleBody | 'walk'; paint?: Paint; start: number }
  pose: Motion
  size: BodySize
}
export type Light = 'red' | 'amber' | 'green'
export type Lights = Record<
  Direction,
  {
    left: Light
    straight: Light
    walkIn: boolean
    walkOut: boolean
    // The optional permissions describe walkers starting on the median.
    walkInFromRefuge?: boolean
    walkOutFromRefuge?: boolean
  }
>
export interface Queue {
  dir: Direction
  m: number
  endPoint: Point | null
  tail: null
}
export interface IntersectionFrame {
  time: number
  visible: RenderActor[]
  queues: Queue[]
  lights: Lights | null
  // A source can supply history for the selected actor only. No access to
  // the whole dataset or a page-specific playback clock is needed to draw.
  trace?: (time: number) => Placement
}
export interface Highlight {
  index: number | null
  follow: boolean
}
