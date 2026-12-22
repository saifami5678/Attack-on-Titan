import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import type { Medium } from '../people/HumanMotion';
import { SWIMMING_DEPTH } from '../people/Swimming';
import { GRAVITY, SOLID_SEARCH, type PhysicsManager } from '../physics/PhysicsManager';
import { REGION_SIZE } from '../world/WorldCoordinates';

const RADIUS = 0.34;
const HEIGHT = 1.8;
const HALF_CYLINDER = HEIGHT / 2 - RADIUS;
/** Distance from the feet to the middle of the body. */
const CENTRE = HEIGHT / 2;

/** Gap that the body always keeps from solid things. */
const SKIN = 0.02;

const MAX_FALL_SPEED = 55;
/** You may still jump this long after stepping off an edge... */
const EDGE_GRACE = 0.12;
/** ...and a jump pressed this long before landing still counts. */
const JUMP_MEMORY = 0.13;
/** The player is kept this far inside the generated region. */
const BORDER = REGION_SIZE / 2 - 12;

/** In water deeper than this, people swim... */
const SWIM_FROM = 1.38;
/** ...and they stand up again once it is a little shallower. */
const STAND_FROM = 1.22;
const SWIM_SPEED = 0.95;
const FAST_SWIM_SPEED = 1.5;

const DEGREES = Math.PI / 180;

/** Steering in the air while the gear carries the body: leaning and swinging the legs, as on a swing. */
const AIR_STEER = 3.5;
/** Air resistance: a body falling freely would reach about MAX_FALL_SPEED. */
const AIR_DRAG = GRAVITY / (MAX_FALL_SPEED * MAX_FALL_SPEED);
/** Fastest that the gear ever carries anybody, in metres per second. */
const TOP_FLIGHT_SPEED = 42;
/** How quickly the ground slows a body that a wire drags along it. */
const DRAG_ALONG_GROUND = 2.5;

/** The steepest ground that a person can walk up. */
const STEEPEST_CLIMB = 48 * DEGREES;

/**
 * Share of the usual speed on ground that rises by `grade` metres per metre (negative going
 * down). Gentle slopes cost nothing. A staircase (about 0.6) takes a little over half the
 * flat speed, as measured on real people. Steep descents are taken carefully too.
 */
export function slopePace(grade: number): number {
  if (grade > 0) return 1 / (1 + 1.4 * Math.max(0, grade - 0.06));
  return 1 / (1 + 0.9 * Math.max(0, -grade - 0.18));
}

export interface MoveIntent {
  /** -1 left to 1 right */
  strafe: number;
  /** -1 back to 1 forward */
  advance: number;
  sprint: boolean;
  /** True when the body turns to face where it goes, so that it never walks backwards. */
  facesTravel?: boolean;
}

/** Something that pulls the body through the air, such as the grapple gear. */
export interface Propulsion {
  /** True while it moves the body. */
  readonly carrying: boolean;
  /** Adds its pulls and pushes to the velocity for one step, and keeps its wires from stretching. */
  propel(seconds: number, feet: Readonly<Vector3>, velocity: Vector3, grounded: boolean): void;
}

export interface MovementSettings {
  /** Metres per second. */
  walkSpeed: number;
  sprintMultiplier: number;
  /** How high the feet rise, in metres. */
  jumpHeight: number;
}

/**
 * A person walking through the world: a solid capsule that slides along obstacles, climbs
 * small steps, cannot walk up cliffs, falls under gravity, wades and swims.
 */
export class PlayerController {
  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;
  /** Feet position now and at the previous step, for smooth drawing in between. */
  private readonly feet = new Vector3();
  private readonly previousFeet = new Vector3();
  private readonly velocity = new Vector3();
  private readonly downwards = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private onGround = false;
  private isSwimming = false;
  private depth = 0;
  private sinceGround = Infinity;
  private sinceJumpPressed = Infinity;
  /** How much the ground under the body rises per metre towards +x and +z. */
  private readonly rise = { x: 0, z: 0 };
  /**
   * Carried by the gear, or still flying after it let go. The body then keeps its momentum
   * instead of slowing to a walk, until it lands.
   */
  private launched = false;
  /**
   * Keeps the body out of things that are not in the physics world, such as Titans: may change
   * its velocity before each move. Gets three balls that make up the body.
   */
  fend: ((centres: readonly Vector3[], radius: number, velocity: Vector3, seconds: number) => void) | null = null;
  private readonly balls = [new Vector3(), new Vector3(), new Vector3()];

  constructor(
    private readonly physics: PhysicsManager,
    start: Vector3,
  ) {
    const { world } = physics;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(start.x, start.y + CENTRE, start.z),
    );
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(HALF_CYLINDER, RADIUS),
      this.body,
    );
    this.controller = world.createCharacterController(SKIN);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setMaxSlopeClimbAngle(STEEPEST_CLIMB);
    this.controller.setMinSlopeSlideAngle(52 * DEGREES);
    this.controller.enableAutostep(0.42, 0.18, false);
    this.controller.enableSnapToGround(0.35);
    this.feet.copy(start);
    this.previousFeet.copy(start);
  }

  get position(): Readonly<Vector3> {
    return this.feet;
  }

  /** Current velocity in metres per second. */
  get motion(): Readonly<Vector3> {
    return this.velocity;
  }

  get grounded(): boolean {
    return this.onGround;
  }

  /** What carries the body. Tiny hops over bumps still count as standing on the ground. */
  get medium(): Medium {
    if (this.isSwimming) return 'water';
    return this.onGround || this.sinceGround < EDGE_GRACE ? 'ground' : 'air';
  }

  /** How far the water reaches above the feet, 0 on dry land. */
  get waterDepth(): number {
    return this.depth;
  }

  /** Horizontal speed in metres per second. */
  get speed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  get verticalSpeed(): number {
    return this.velocity.y;
  }

  /** True while the gear carries the body, and afterwards until it lands. */
  get flying(): boolean {
    return this.launched;
  }

  get bodyCollider(): RAPIER.Collider {
    return this.collider;
  }

  pressJump(): void {
    this.sinceJumpPressed = 0;
  }

  /** Moves the player instantly, e.g. when becoming the player somewhere else. */
  teleport(position: Vector3): void {
    this.feet.copy(position);
    this.previousFeet.copy(position);
    this.velocity.set(0, 0, 0);
    this.onGround = false;
    this.isSwimming = false;
    this.depth = 0;
    this.sinceGround = Infinity;
    this.sinceJumpPressed = Infinity;
    this.rise.x = 0;
    this.rise.z = 0;
    this.launched = false;
    this.placeBody();
  }

  /** Puts the solid body where the feet are, without waiting for the physics engine's next step. */
  private placeBody(): void {
    const { x, y, z } = this.feet;
    this.body.setTranslation({ x, y: y + CENTRE, z }, false);
    this.physics.world.propagateModifiedBodyPositionsToColliders();
  }

  /**
   * One fixed step of walking, jumping, falling or swimming. Run before the physics world steps.
   * @param waterLevel height of the water surface here, or null where there is none
   * @param propulsion the gear that may carry the body through the air
   */
  step(
    seconds: number,
    intent: MoveIntent,
    yaw: number,
    settings: MovementSettings,
    waterLevel: number | null = null,
    propulsion: Propulsion | null = null,
  ): void {
    this.previousFeet.copy(this.feet);
    this.sinceGround = this.onGround ? 0 : this.sinceGround + seconds;
    this.sinceJumpPressed += seconds;
    this.depth = waterLevel === null ? 0 : Math.max(0, waterLevel - this.feet.y);
    if (this.depth > SWIM_FROM) this.isSwimming = true;
    else if (this.depth < STAND_FROM) this.isSwimming = false;

    if (propulsion?.carrying) this.launched = true;
    else if (this.onGround || this.isSwimming) this.launched = false;
    if (this.launched) {
      this.fly(seconds, intent, yaw, settings, propulsion);
    } else {
      this.steer(seconds, intent, yaw, settings);
      if (this.isSwimming && waterLevel !== null) this.float(seconds, waterLevel);
      else this.jumpOrFall(seconds, settings);
    }
    if (this.fend) {
      const [low, middle, high] = this.balls;
      low.copy(this.feet).setY(this.feet.y + RADIUS);
      middle.copy(this.feet).setY(this.feet.y + CENTRE);
      high.copy(this.feet).setY(this.feet.y + HEIGHT - RADIUS);
      this.fend(this.balls, RADIUS, this.velocity, seconds);
    }
    this.move(seconds);
  }

  /** Swinging on the wires and flying after them: momentum stays, air and ground slow it a little. */
  private fly(
    seconds: number,
    intent: MoveIntent,
    yaw: number,
    settings: MovementSettings,
    propulsion: Propulsion | null,
  ): void {
    const { velocity } = this;
    const length = Math.hypot(intent.strafe, intent.advance);
    if (length > 0) {
      const strafe = intent.strafe / length;
      const advance = intent.advance / length;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      velocity.x += (strafe * cos - advance * sin) * AIR_STEER * seconds;
      velocity.z += (-strafe * sin - advance * cos) * AIR_STEER * seconds;
    }
    if (this.onGround) {
      // Dragged along the ground by a wire: the feet slide and slow the body down.
      const grip = Math.exp(-DRAG_ALONG_GROUND * seconds);
      velocity.x *= grip;
      velocity.z *= grip;
      velocity.y = -GRAVITY * seconds;
    } else {
      velocity.y -= GRAVITY * seconds;
    }
    velocity.multiplyScalar(1 / (1 + AIR_DRAG * velocity.length() * seconds));
    propulsion?.propel(seconds, this.feet, velocity, this.onGround);
    // Only a pull stronger than gravity lifts a body off the ground.
    if (this.onGround && velocity.y <= 0) velocity.y = -0.35;
    if (this.sinceJumpPressed < JUMP_MEMORY && this.sinceGround < EDGE_GRACE) {
      velocity.y = Math.max(velocity.y, Math.sqrt(2 * GRAVITY * settings.jumpHeight));
      this.sinceJumpPressed = Infinity;
      this.sinceGround = Infinity;
      this.onGround = false;
    }
    const speed = velocity.length();
    if (speed > TOP_FLIGHT_SPEED) velocity.multiplyScalar(TOP_FLIGHT_SPEED / speed);
    velocity.y = Math.max(-MAX_FALL_SPEED, velocity.y);
  }

  /** How steeply the ground under the body rises in a direction, in metres per metre. */
  private gradeTowards(x: number, z: number): number {
    const length = Math.hypot(x, z);
    return length > 1e-6 ? (this.rise.x * x + this.rise.z * z) / length : 0;
  }

  private topSpeed(intent: MoveIntent, settings: MovementSettings, grade: number): number {
    if (this.isSwimming) return intent.sprint ? FAST_SWIM_SPEED : SWIM_SPEED;
    const speed = settings.walkSpeed * (intent.sprint ? settings.sprintMultiplier : 1) * slopePace(grade);
    // Water up to the knees slows a walk a little, up to the hips a lot, and stops any run.
    const drag = 1 / (1 + 1.1 * this.depth + 2.2 * this.depth * this.depth);
    return Math.max(Math.min(speed, 0.7), speed * drag);
  }

  /** Speeds up, slows down and turns towards where the player wants to go. */
  private steer(
    seconds: number,
    intent: MoveIntent,
    yaw: number,
    settings: MovementSettings,
  ): void {
    // Convert "forward" and "right" into world directions using where the player looks.
    const length = Math.hypot(intent.strafe, intent.advance);
    let targetX = 0;
    let targetZ = 0;
    if (length > 0) {
      const strafe = intent.strafe / length;
      const advance = intent.advance / length;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      const towardsX = strafe * cos - advance * sin;
      const towardsZ = -strafe * sin - advance * cos;
      const speed = this.topSpeed(intent, settings, this.gradeTowards(towardsX, towardsZ));
      // Nobody runs backwards.
      const pace = advance < 0 && !intent.facesTravel ? Math.min(speed * 0.7, 2.4) : speed;
      targetX = towardsX * pace;
      targetZ = towardsZ * pace;
    }

    // Feet grip firmly on the ground, weakly in water and barely at all in the air.
    const onFoot = length > 0 ? 8 : 10;
    const grip = this.isSwimming ? 1.7 : this.onGround ? onFoot : 1.2;
    const ease = 1 - Math.exp(-grip * seconds);
    this.velocity.x += (targetX - this.velocity.x) * ease;
    this.velocity.z += (targetZ - this.velocity.z) * ease;
  }

  private jumpOrFall(seconds: number, settings: MovementSettings): void {
    if (this.sinceJumpPressed < JUMP_MEMORY && this.sinceGround < EDGE_GRACE) {
      const height = settings.jumpHeight / (1 + 2 * this.depth);
      this.velocity.y = Math.sqrt(2 * GRAVITY * height);
      this.sinceJumpPressed = Infinity;
      this.sinceGround = Infinity;
      this.onGround = false;
    } else if (this.onGround) {
      // A light constant push keeps contact while walking downhill. Going uphill it would
      // slide people back, and the slope keeps them in contact anyway.
      const uphill = this.gradeTowards(this.velocity.x, this.velocity.z);
      this.velocity.y = -0.35 * Math.min(1, Math.max(0, 1 - uphill / 0.15));
    } else {
      this.velocity.y = Math.max(-MAX_FALL_SPEED, this.velocity.y - GRAVITY * seconds);
      // Water breaks a fall.
      if (this.depth > 0.2) this.velocity.y *= Math.exp(-3.5 * Math.min(1, this.depth) * seconds);
    }
  }

  /** Buoyancy lifts the body until only the head is above the surface, then holds it there. */
  private float(seconds: number, waterLevel: number): void {
    const offset = waterLevel - SWIMMING_DEPTH - this.feet.y;
    const lift = Math.max(-6, Math.min(6, offset * 9)) - this.velocity.y * 3.6;
    this.velocity.y += lift * seconds;
    this.onGround = false;
  }

  /** Moves the body as far as solid things allow. */
  private move(seconds: number): void {
    const rising = this.velocity.y > 0;
    if (rising || this.isSwimming) this.controller.disableSnapToGround();
    else this.controller.enableSnapToGround(0.35);

    // The physics engine slides a body that walks into rising ground along the slope, which
    // leaves less of the pace the steeper it is. People keep their pace, so ask for more.
    const uphill = this.onGround && !this.launched ? this.gradeTowards(this.velocity.x, this.velocity.z) : 0;
    const tilt = this.rise.x * this.rise.x + this.rise.z * this.rise.z;
    const kept = uphill > 0 ? 1 - (uphill * uphill) / (1 + tilt) : 1;
    const desired = {
      x: (this.velocity.x * seconds) / kept,
      y: this.velocity.y * seconds,
      z: (this.velocity.z * seconds) / kept,
    };
    this.controller.computeColliderMovement(this.collider, desired, undefined, SOLID_SEARCH);
    let moved = this.controller.computedMovement();
    let landed = this.controller.computedGrounded() && !rising;
    // On large flat surfaces the physics engine sometimes mistakes the floor for a wall and
    // stops the walk dead. Trying again a hair's breadth higher tells the two apart.
    const wanted = Math.hypot(desired.x, desired.z);
    const progress = Math.hypot(moved.x, moved.z, Math.max(0, moved.y));
    if (landed && wanted > 0.001 && progress < wanted * 0.5 && this.standsOnWalkableGround()) {
      const { x, y, z } = moved;
      this.controller.computeColliderMovement(this.collider, { x: desired.x, y: 0.003, z: desired.z }, undefined, SOLID_SEARCH);
      const again = this.controller.computedMovement();
      const helps = Math.hypot(again.x, again.z) > Math.hypot(x, z) + wanted * 0.2;
      // It must not become a way to creep up walls and cliffs.
      const climbs = again.y > 0.004 + wanted * Math.tan(STEEPEST_CLIMB);
      moved = helps && !climbs ? again : { x, y, z };
      landed = true;
    }

    if (this.launched) {
      // Whatever stopped the body also took that part of its momentum; it slides along the rest.
      if (Math.hypot(moved.x - desired.x, moved.z - desired.z) > 1e-4) {
        this.velocity.x = moved.x / seconds;
        this.velocity.z = moved.z / seconds;
      }
      if (!landed && Math.abs(moved.y - desired.y) > 1e-4) this.velocity.y = moved.y / seconds;
    } else if (rising && moved.y < desired.y * 0.5) {
      // Bumping your head stops the climb; being blocked by a wall stops the push.
      this.velocity.y = 0;
    }
    this.onGround = landed;
    if (landed) this.sinceGround = 0;
    this.feet.x = Math.min(BORDER, Math.max(-BORDER, this.feet.x + moved.x));
    this.feet.y += moved.y;
    this.feet.z = Math.min(BORDER, Math.max(-BORDER, this.feet.z + moved.z));

    // Climbing counts as progress too, or steep stairs would feel like walls.
    const travelled = Math.hypot(moved.x, moved.z, Math.max(0, moved.y));
    if (!this.launched && travelled < wanted * 0.5) {
      this.velocity.x = moved.x / seconds;
      this.velocity.z = moved.z / seconds;
    }
    this.riseOutOfGround();
    this.placeBody();
    this.measureSlope();
  }

  /** Finds how the walkable ground under the middle of the body tilts. */
  private measureSlope(): void {
    this.rise.x = 0;
    this.rise.z = 0;
    if (!this.onGround) return;
    const { x, y, z } = this.feet;
    this.downwards.origin = { x, y: y + CENTRE, z };
    const hit = this.physics.world.castRayAndGetNormal(
      this.downwards, CENTRE + 0.5, true, undefined, SOLID_SEARCH, this.collider,
    );
    if (!hit || hit.normal.y < Math.cos(STEEPEST_CLIMB)) return;
    this.rise.x = -hit.normal.x / hit.normal.y;
    this.rise.z = -hit.normal.z / hit.normal.y;
  }

  /** True when the surface straight below the feet is near and not too steep to walk on. */
  private standsOnWalkableGround(): boolean {
    const { x, y, z } = this.feet;
    this.downwards.origin = { x, y: y + CENTRE, z };
    const hit = this.physics.world.castRayAndGetNormal(
      this.downwards, CENTRE + 0.25, true, undefined, SOLID_SEARCH, this.collider,
    );
    return hit !== null && hit.normal.y > Math.cos(STEEPEST_CLIMB);
  }

  /**
   * The physics engine now and then lets a body sink into a large flat surface while landing
   * on it, and whoever is stuck in the ground cannot walk. A ray from the middle of the body
   * finds the true surface, and the feet return to it.
   */
  private riseOutOfGround(): void {
    const { x, y, z } = this.feet;
    this.downwards.origin = { x, y: y + CENTRE, z };
    const hit = this.physics.world.castRay(
      this.downwards, CENTRE, true, undefined, SOLID_SEARCH, this.collider,
    );
    // Distance 0 means that the middle itself is inside something; a ray cannot help then.
    if (!hit || hit.timeOfImpact <= 0) return;
    const sunk = CENTRE - hit.timeOfImpact;
    if (sunk < 0.004) return;
    this.feet.y += sunk + SKIN;
    this.velocity.y = Math.max(0, this.velocity.y);
    this.onGround = true;
    this.sinceGround = 0;
  }

  /** Rescues the player if they somehow end up beneath the land. */
  keepAbove(groundHeight: number | null): void {
    if (groundHeight === null || this.feet.y > groundHeight - 1.5) return;
    console.warn('Player was below the ground and has been moved back up');
    this.teleport(new Vector3(this.feet.x, groundHeight + 0.1, this.feet.z));
  }

  /**
   * Where the feet are right now.
   * @param blend 0..1 between the previous and current physics steps
   */
  drawnPosition(blend: number, out: Vector3): Vector3 {
    return out.lerpVectors(this.previousFeet, this.feet, blend);
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }
}
