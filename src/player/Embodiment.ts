import { Vector3, Vector4 } from 'three';
import type { View } from '../core/Configuration';
import type { Character } from '../people/Characters';
import type { GroundSpot } from '../people/Footwork';
import type { PhysicsManager } from '../physics/PhysicsManager';
import type { QualityPreset } from '../rendering/QualityPresets';
import type { WorldManager } from '../world/WorldManager';
import { FollowCamera } from './FollowCamera';
import type { Knives } from './Knives';
import { PlayerAvatar } from './PlayerAvatar';
import type { PlayerController } from './PlayerController';

/** Beyond this distance a person is smaller than a pixel or two. */
const VISIBLE_DISTANCE = 320;
/** Closer to the middle of the head than this, the view would be inside it. */
const INSIDE_HEAD = 0.24;
/** Only the head of a swimmer can be seen, so the view comes closer by this factor. */
const SWIM_DISTANCE = 0.62;
/** The view never dips below the surface: the world under water is not drawn. */
const ABOVE_WATER = 0.14;
/** Height above the feet where the light on the body is judged. */
const CHEST = 1.2;
/** How quickly the light on the body follows a change of room, per second. */
const ROOM_LIGHT_RATE = 5;

export interface Look {
  yaw: number;
  pitch: number;
}

/** What the body makes heard. */
export interface BodySounds {
  footfall(spot: Vector3, speed: number, waterDepth: number): void;
  splash(x: number, y: number, z: number, strength: number): void;
}

export interface ViewSettings {
  view: View;
  /** Metres behind the body. */
  cameraDistance: number;
  /** Whether the view moves along with the head while walking. */
  headBob: boolean;
}

/**
 * Ties the solid body that walks, the person that is drawn and the two ways of seeing
 * through them together: out of their eyes, or from behind their shoulder.
 */
export class Embodiment {
  private avatar: PlayerAvatar | null = null;
  private preset: QualityPreset | null = null;
  private physics: PhysicsManager | null = null;
  private player: PlayerController | null = null;
  private readonly camera = new FollowCamera();
  private readonly roomLight = new Vector4(0, 0, 0, 1);
  private readonly roomWanted = new Vector4();
  private knives: Knives | null = null;

  constructor(
    private readonly world: WorldManager,
    private readonly sounds: BodySounds,
  ) {}

  /** Loads a person and lets them take the place of the current one. */
  async dress(character: Character, preset: QualityPreset): Promise<void> {
    if (this.avatar?.character === character && this.preset === preset) return;
    const next = await PlayerAvatar.load(character, this.world.uniforms, preset, {
      probe: (x, z, near) => this.probe(x, z, near),
      disturbWater: (x, z, strength) => this.world.disturbWater(x, z, strength),
      footfall: (spot, speed, waterDepth) => this.sounds.footfall(spot, speed, waterDepth),
      splash: (x, y, z, strength) => this.sounds.splash(x, y, z, strength),
    });
    const { avatar: old } = this;
    if (old) {
      next.moveTo(old.yaw);
      next.object.visible = old.object.visible;
      old.dispose();
    }
    next.knives = this.knives;
    this.avatar = next;
    this.preset = preset;
    this.world.scene.add(next.object);
  }

  /** Puts knives in the hands of whoever is played. */
  arm(knives: Knives | null): void {
    this.knives = knives;
    if (this.avatar) this.avatar.knives = knives;
  }

  /** Starts in a new world. */
  enter(physics: PhysicsManager, player: PlayerController, yaw: number): void {
    this.physics = physics;
    this.player = player;
    this.avatar?.moveTo(yaw);
  }

  /** Call after the player was moved somewhere else. */
  moved(yaw: number): void {
    this.avatar?.moveTo(yaw);
    this.camera.reset();
  }

  /** Lets a standing body turn to face a direction. */
  turnTo(yaw: number): void {
    this.avatar?.turnTo(yaw);
  }

  resetCamera(): void {
    this.camera.reset();
  }

  /** Direction the body faces. */
  get yaw(): number {
    return this.avatar?.yaw ?? 0;
  }

  /** Solid ground below a foot. */
  private probe(x: number, z: number, near: number): GroundSpot | null {
    return this.physics?.groundBelow(x, z, near, this.player?.bodyCollider, true) ?? null;
  }

  /** Moves the drawn body. Runs in every mode, so that nobody freezes when left alone. */
  update(seconds: number, blend: number, look: Look | null, view: View): void {
    const { avatar, player } = this;
    if (!avatar || !player) return;
    avatar.update(seconds, player, blend, look, view);
    // Indoors the body is lit as the walls around it are; the change eases over a door's width.
    const { x, y, z } = avatar.object.position;
    this.world.roomLightOn(x, y + CHEST, z, this.roomWanted);
    this.roomLight.lerp(this.roomWanted, 1 - Math.exp(-ROOM_LIGHT_RATE * seconds));
    avatar.roomLight = this.roomLight;
  }

  /** Works out where the view belongs while being the player. */
  viewpoint(seconds: number, look: Look, settings: ViewSettings, out: Vector3): Vector3 {
    const { avatar, player, physics } = this;
    if (!avatar || !player || !physics) return out;
    if (settings.view === 'first') {
      avatar.eyePosition(player, settings.headBob ? 0.7 : 0, out);
      const level = this.world.waterLevelAt(out.x, out.z);
      if (level !== null) out.y = Math.max(out.y, level + ABOVE_WATER);
      return out;
    }
    const feet = avatar.object.position;
    const nearer = player.medium === 'water' ? SWIM_DISTANCE : 1;
    return this.camera.place(
      seconds,
      feet,
      avatar.shoulderHeight(player),
      look.yaw,
      look.pitch,
      settings.cameraDistance * nearer,
      (from, direction, reach, radius) =>
        physics.freeDistance(from, direction, reach, radius, player.bodyCollider),
      (x, z) => this.world.waterLevelAt(x, z),
      out,
    );
  }

  /** Where the wires of the grapple gear leave the reels on the drawn body, or null without a body. */
  reelPosition(side: 0 | 1, out: Vector3): Vector3 | null {
    return this.avatar?.reelPosition(side, out) ?? null;
  }

  /** Hides what the viewer must not see: their own head from inside, and tiny far-away people. */
  showTo(eye: Vector3): void {
    const { avatar, player } = this;
    if (!avatar || !player) return;
    avatar.object.visible = eye.distanceTo(avatar.object.position) < VISIBLE_DISTANCE;
    avatar.showsHead = eye.distanceTo(avatar.eyePosition(player, 1, new Vector3())) > INSIDE_HEAD;
  }

  dispose(): void {
    this.avatar?.dispose();
    this.avatar = null;
  }
}
