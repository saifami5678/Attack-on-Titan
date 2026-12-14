import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { GRAVITY, type PhysicsManager } from '../physics/PhysicsManager';
import { REGION_SIZE } from '../world/WorldCoordinates';

const RADIUS = 0.34;
const HEIGHT = 1.8;
const HALF_CYLINDER = HEIGHT / 2 - RADIUS;
/** Height of the eyes above the feet. */
export const EYE_HEIGHT = 1.66;
/** Distance from the feet to the middle of the body. */
const CENTRE = HEIGHT / 2;

const MAX_FALL_SPEED = 55;
/** You may still jump this long after stepping off an edge... */
const EDGE_GRACE = 0.12;
/** ...and a jump pressed this long before landing still counts. */
const JUMP_MEMORY = 0.13;
/** The player is kept this far inside the generated region. */
const BORDER = REGION_SIZE / 2 - 12;

const DEGREES = Math.PI / 180;

export interface MoveIntent {
  /** -1 left to 1 right */
  strafe: number;
  /** -1 back to 1 forward */
  advance: number;
  sprint: boolean;
}

export interface MovementSettings {
  walkSpeed: number;
  sprintMultiplier: number;
  jumpHeight: number;
}

/**
 * A person walking through the world: a solid capsule that slides along obstacles,
 * climbs small steps, cannot walk up cliffs and falls under gravity.
 */
export class PlayerController {
  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;
  /** Feet position now and at the previous step, for smooth drawing in between. */
  private readonly feet = new Vector3();
  private readonly previousFeet = new Vector3();
  private readonly velocity = new Vector3();
  private readonly drawn = new Vector3();
  private onGround = false;
  private sinceGround = Infinity;
  private sinceJumpPressed = Infinity;
  private strideDistance = 0;
  private bobStrength = 0;
  private landingDip = 0;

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
    this.controller = world.createCharacterController(0.02);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setMaxSlopeClimbAngle(48 * DEGREES);
    this.controller.setMinSlopeSlideAngle(52 * DEGREES);
    this.controller.enableAutostep(0.42, 0.18, false);
    this.controller.enableSnapToGround(0.35);
    this.feet.copy(start);
    this.previousFeet.copy(start);
  }

  get position(): Readonly<Vector3> {
    return this.feet;
  }

  get grounded(): boolean {
    return this.onGround;
  }

  /** Horizontal speed in metres per second. */
  get speed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  get verticalSpeed(): number {
    return this.velocity.y;
  }

  pressJump(): void {
    this.sinceJumpPressed = 0;
  }

  /** Moves the player instantly, e.g. when switching from observer mode. */
  teleport(position: Vector3): void {
    this.feet.copy(position);
    this.previousFeet.copy(position);
    this.velocity.set(0, 0, 0);
    this.onGround = false;
    this.sinceGround = Infinity;
    this.sinceJumpPressed = Infinity;
    const centre = { x: position.x, y: position.y + CENTRE, z: position.z };
    this.body.setTranslation(centre, true);
    this.body.setNextKinematicTranslation(centre);
    this.physics.world.propagateModifiedBodyPositionsToColliders();
  }

  /** One fixed step of walking, jumping and falling. Run before the physics world steps. */
  step(seconds: number, intent: MoveIntent, yaw: number, settings: MovementSettings): void {
    this.previousFeet.copy(this.feet);
    this.sinceGround = this.onGround ? 0 : this.sinceGround + seconds;
    this.sinceJumpPressed += seconds;

    // Convert "forward" and "right" into world directions using where the player looks.
    const length = Math.hypot(intent.strafe, intent.advance);
    const speed = settings.walkSpeed * (intent.sprint ? settings.sprintMultiplier : 1);
    let targetX = 0;
    let targetZ = 0;
    if (length > 0) {
      const strafe = intent.strafe / length;
      const advance = intent.advance / length;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      // Walking backwards is slower, as it is for people.
      const pace = advance < 0 ? speed * 0.7 : speed;
      targetX = (strafe * cos - advance * sin) * pace;
      targetZ = (-strafe * sin - advance * cos) * pace;
    }

    // Feet grip firmly on the ground and barely at all in the air.
    const grip = this.onGround ? (length > 0 ? 11 : 14) : 1.8;
    const ease = 1 - Math.exp(-grip * seconds);
    this.velocity.x += (targetX - this.velocity.x) * ease;
    this.velocity.z += (targetZ - this.velocity.z) * ease;

    if (this.sinceJumpPressed < JUMP_MEMORY && this.sinceGround < EDGE_GRACE) {
      this.velocity.y = Math.sqrt(2 * GRAVITY * settings.jumpHeight);
      this.sinceJumpPressed = Infinity;
      this.sinceGround = Infinity;
      this.onGround = false;
    } else if (this.onGround) {
      // A gentle constant push keeps contact while walking downhill.
      this.velocity.y = -1.5;
    } else {
      this.velocity.y = Math.max(-MAX_FALL_SPEED, this.velocity.y - GRAVITY * seconds);
    }

    const rising = this.velocity.y > 0;
    if (rising) this.controller.disableSnapToGround();
    else this.controller.enableSnapToGround(0.35);

    const desired = {
      x: this.velocity.x * seconds,
      y: this.velocity.y * seconds,
      z: this.velocity.z * seconds,
    };
    this.controller.computeColliderMovement(this.collider, desired);
    const moved = this.controller.computedMovement();
    const landed = this.controller.computedGrounded() && !rising;

    if (landed && !this.onGround) {
      this.landingDip = Math.min(0.16, Math.max(0, -this.velocity.y - 2) * 0.022);
    }
    // Bumping your head stops the climb; being blocked by a wall stops the push.
    if (rising && moved.y < desired.y * 0.5) this.velocity.y = 0;
    this.onGround = landed;
    this.feet.x = Math.min(BORDER, Math.max(-BORDER, this.feet.x + moved.x));
    this.feet.y += moved.y;
    this.feet.z = Math.min(BORDER, Math.max(-BORDER, this.feet.z + moved.z));

    const travelled = Math.hypot(moved.x, moved.z);
    if (travelled < Math.hypot(desired.x, desired.z) * 0.5) {
      this.velocity.x = moved.x / seconds;
      this.velocity.z = moved.z / seconds;
    }
    if (this.onGround) this.strideDistance += travelled;

    this.body.setNextKinematicTranslation({
      x: this.feet.x,
      y: this.feet.y + CENTRE,
      z: this.feet.z,
    });
  }

  /** Rescues the player if they somehow end up beneath the land. */
  keepAbove(groundHeight: number | null): void {
    if (groundHeight === null || this.feet.y > groundHeight - 1.5) return;
    console.warn('Player was below the ground and has been moved back up');
    this.teleport(new Vector3(this.feet.x, groundHeight + 0.1, this.feet.z));
  }

  /**
   * Where the eyes are right now.
   * @param blend 0..1 between the previous and current physics steps
   */
  eyePosition(blend: number, frameSeconds: number, headBob: boolean, out: Vector3): Vector3 {
    this.drawn.lerpVectors(this.previousFeet, this.feet, blend);
    const moving = this.onGround && headBob ? Math.min(1, this.speed / 4) : 0;
    this.bobStrength += (moving - this.bobStrength) * (1 - Math.exp(-8 * frameSeconds));
    this.landingDip *= Math.exp(-9 * frameSeconds);
    const stride = this.strideDistance * 2.1;
    const bob = Math.sin(stride * 2) * 0.026 * this.bobStrength;
    return out.set(this.drawn.x, this.drawn.y + EYE_HEIGHT + bob - this.landingDip, this.drawn.z);
  }

  get bodyCollider(): RAPIER.Collider {
    return this.collider;
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }
}
