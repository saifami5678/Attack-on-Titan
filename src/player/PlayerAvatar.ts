import { Vector3, type Object3D, type Texture, type Vector4 } from 'three';
import type { View } from '../core/Configuration';
import type { Character } from '../people/Characters';
import { turned, type GroundProbe } from '../people/Footwork';
import { smoothstep } from '../people/Gait';
import { HumanModel, loadHuman } from '../people/HumanModel';
import { HumanMotion, type MotionInput } from '../people/HumanMotion';
import { SWIMMING_DEPTH } from '../people/Swimming';
import { createHumanMaterial, createHumanUniforms, type HumanUniforms } from '../rendering/HumanMaterial';
import type { QualityPreset } from '../rendering/QualityPresets';
import type { WorldUniforms } from '../rendering/WorldShading';
import { createGearModel, type GearModel } from './GearModel';
import { createKnifeModels, type KnifeModels } from './KnifeModel';
import type { Knives } from './Knives';
import type { PlayerController } from './PlayerController';

const DEGREES = Math.PI / 180;
/** Seconds until soaked clothes are dry again. */
const DRYING_SECONDS = 150;
/** Slower than this, people count as standing. */
const STANDING = 0.25;
/** First person: the hips turn this far towards the way one walks. */
const HIPS_TURN = 48 * DEGREES;

export interface AvatarSurroundings {
  probe: GroundProbe;
  /** Called with a place on the water surface and how strongly it is disturbed. */
  disturbWater: (x: number, z: number, strength: number) => void;
  /** Called when a foot touches the ground, with the body's speed and the water depth there. */
  footfall: (spot: Vector3, speed: number, waterDepth: number) => void;
  /** Called for each swimming stroke, and when jumping into deep water; strength 0 to 1. */
  splash: (x: number, y: number, z: number, strength: number) => void;
}

/** Falling faster than this into deep water, in metres per second, makes a big splash. */
const PLUNGE_SPEED = 2.5;

interface AvatarParts {
  model: HumanModel;
  material: ReturnType<typeof createHumanMaterial>;
  uniforms: HumanUniforms;
  textures: Texture[];
  /** The grapple gear on the belt. */
  gear: GearModel;
  /** A knife in each hand. */
  knives: KnifeModels;
}

/** The player's visible body: follows the controller, moves like a person and gets wet. */
export class PlayerAvatar {
  private readonly motion: HumanMotion;
  /** Where the feet are drawn. */
  private readonly place = new Vector3();
  private readonly input: MotionInput = {
    position: new Vector3(),
    velocity: new Vector3(),
    medium: 'ground',
    facing: 0,
    lookYaw: 0,
    lookPitch: 0,
    waterDepth: 0,
  };
  private needsReset = true;
  /** Direction that a standing body should turn to, until it walks off. */
  private wish: number | null = null;
  private sinceRipple = 0;
  /** Water depth at the body in the previous frame. */
  private lastDepth = 0;
  /** Where the controller put the feet in the previous frame. */
  private readonly lastFeet = new Vector3();
  /** Height still to be climbed after the controller hopped onto a step. */
  private climb = 0;
  /** Eye position that ignores the small movements of every step. */
  private readonly calmEye = new Vector3();
  /** The knives in the hands, which move the arms when they slash. */
  knives: Knives | null = null;

  private constructor(
    readonly character: Character,
    private readonly parts: AvatarParts,
    private readonly surroundings: AvatarSurroundings,
  ) {
    this.motion = new HumanMotion(parts.model.skeleton, (spot) => {
      const { waterDepth, velocity } = this.input;
      if (waterDepth > 0.02) surroundings.disturbWater(spot.x, spot.z, Math.min(0.5, 0.2 + waterDepth * 0.4));
      surroundings.footfall(spot, Math.hypot(velocity.x, velocity.z), waterDepth);
    });
    this.motion.adjust = (pose) => this.knives?.shape(pose);
  }

  static async load(
    character: Character,
    worldUniforms: WorldUniforms,
    preset: QualityPreset,
    surroundings: AvatarSurroundings,
  ): Promise<PlayerAvatar> {
    const files = await loadHuman(character, preset.personTextureSize, preset.anisotropy);
    const uniforms = createHumanUniforms();
    const material = createHumanMaterial(worldUniforms, uniforms, files.colour, files.detail);
    const model = new HumanModel(files, material, preset.personDetail);
    const textures = [files.colour, files.detail];
    const { skeleton } = model;
    const beltHeight = skeleton.hipCentre.y + 0.09;
    const gear = createGearModel(model.outlineAt(beltHeight), beltHeight, skeleton.rest('pelvis'));
    model.attach('pelvis', gear.group);
    const knives = createKnifeModels(skeleton);
    model.attach('left_hand', knives.knives[0]);
    model.attach('right_hand', knives.knives[1]);
    return new PlayerAvatar(character, { model, material, uniforms, textures, gear, knives }, surroundings);
  }

  get object(): Object3D {
    return this.parts.model.root;
  }

  /** Direction the body faces. */
  get yaw(): number {
    return this.motion.yaw;
  }

  /** Stands still somewhere else, without walking there. */
  moveTo(yaw: number): void {
    this.motion.yaw = yaw;
    this.wish = null;
    this.needsReset = true;
  }

  turnTo(yaw: number): void {
    this.wish = yaw;
  }

  /**
   * @param look where the viewer looks; null keeps the eyes straight ahead
   */
  update(
    seconds: number,
    player: PlayerController,
    blend: number,
    look: { yaw: number; pitch: number } | null,
    view: View,
  ): void {
    const { input, motion } = this;
    this.follow(seconds, player, blend);
    input.position.copy(this.place);
    input.velocity.copy(player.motion);
    input.medium = player.medium;
    input.waterDepth = player.waterDepth;
    input.harness = player.flying ? 1 : 0;
    input.lookYaw = look?.yaw ?? motion.yaw;
    input.lookPitch = look?.pitch ?? 0;
    input.facing = this.chooseFacing(look, view, player.speed);
    if (this.needsReset) {
      motion.reset(input, this.surroundings.probe);
      motion.update(1 / 60, input, this.surroundings.probe);
      motion.eyes(this.calmEye);
      this.parts.uniforms.uWet.value.set(0, 0, 0);
      this.needsReset = false;
    }
    motion.update(seconds, input, this.surroundings.probe);
    this.getWet(seconds, player);

    const { root } = this.parts.model;
    root.position.copy(this.place);
    root.rotation.y = motion.yaw + Math.PI;
    this.parts.model.applyPose();
    if (seconds > 0) this.calmEye.lerp(motion.eyes(new Vector3()), 1 - Math.exp(-5 * seconds));
  }

  /** Follows the controller, but climbs kerbs and steps gradually instead of in one hop. */
  private follow(seconds: number, player: PlayerController, blend: number): void {
    const { place, lastFeet } = this;
    player.drawnPosition(blend, place);
    if (this.needsReset) {
      this.climb = 0;
    } else if (player.medium === 'ground') {
      const rise = place.y - lastFeet.y;
      const along = Math.hypot(place.x - lastFeet.x, place.z - lastFeet.z);
      // Steeper than any slope one can walk up, so this must have been a step.
      if (Math.abs(rise) > 0.03 + along * 1.2) this.climb += rise;
    }
    lastFeet.copy(place);
    this.climb = Math.max(-0.45, Math.min(0.45, this.climb * Math.exp(-11 * seconds)));
    place.y -= this.climb;
  }

  private chooseFacing(look: { yaw: number } | null, view: View, speed: number): number {
    const { velocity } = this.input;
    if (speed < STANDING) {
      return view === 'first' && look ? look.yaw : (this.wish ?? this.motion.yaw);
    }
    this.wish = null;
    const travel = Math.atan2(-velocity.x, -velocity.z);
    if (view === 'third' || !look) return travel;
    // Seen from inside, the hips turn partly towards the way one walks; the eyes stay ahead.
    const aside = turned(travel - look.yaw);
    const backwards = Math.abs(aside) > 100 * DEGREES;
    const hips = backwards ? turned(aside + Math.PI) : aside;
    return look.yaw + Math.max(-HIPS_TURN, Math.min(HIPS_TURN, hips));
  }

  private getWet(seconds: number, player: PlayerController): void {
    const wet = this.parts.uniforms.uWet.value;
    const depth = player.waterDepth;
    wet.x = this.place.y;
    if (depth > wet.y || wet.z < 0.05) wet.y = depth;
    if (depth > 0.02) wet.z = Math.min(1, wet.z + seconds * 4);
    else wet.z = Math.max(0, wet.z - seconds / DRYING_SECONDS);

    // Swimmers and waders leave a trail of rings; swimmers are heard with every stroke.
    this.sinceRipple += seconds * (0.35 + player.speed);
    if (depth > 0.3 && this.sinceRipple > 0.75) {
      this.sinceRipple = 0;
      const strength = smoothstep(0, 1.2, player.speed) * 0.45 + 0.12;
      this.surroundings.disturbWater(this.place.x, this.place.z, strength);
      if (player.medium === 'water') {
        this.surroundings.splash(this.place.x, this.place.y + depth, this.place.z, strength * 0.9);
      }
    }
    if (seconds > 0) {
      if (this.lastDepth < 0.3 && depth >= 0.3 && player.motion.y < -PLUNGE_SPEED) {
        this.surroundings.splash(this.place.x, this.place.y + depth, this.place.z, 1);
      }
      this.lastDepth = depth;
    }
  }

  /** How the room around the body lights it: see HumanUniforms.uRoom. */
  set roomLight(light: Vector4) {
    this.parts.uniforms.uRoom.value.copy(light);
  }

  /** The head is hidden from the one who looks out of it. Its shadow stays. */
  set showsHead(visible: boolean) {
    this.parts.model.showsHead = visible;
  }

  /**
   * World position of the eyes.
   * @param liveliness 1 moves the view exactly as the head moves, 0 keeps it calm
   */
  eyePosition(player: PlayerController, liveliness: number, out: Vector3): Vector3 {
    const eye = this.motion.eyes(new Vector3()).lerp(this.calmEye, 1 - liveliness);
    if (player.medium === 'water') eye.y = Math.max(eye.y, SWIMMING_DEPTH + 0.09);
    // Never lean so far forwards that the view would enter a wall the body stands against.
    const ahead = Math.hypot(eye.x, eye.z);
    if (ahead > 0.24) {
      eye.x *= 0.24 / ahead;
      eye.z *= 0.24 / ahead;
    }
    return this.motion.toWorld(eye, this.place, out);
  }

  /** Where a wire of the grapple gear leaves its reel, as drawn now. */
  reelPosition(side: 0 | 1, out: Vector3): Vector3 {
    const reel = this.parts.gear.reels[side];
    reel.updateWorldMatrix(true, false);
    return reel.getWorldPosition(out);
  }

  /** Height above the feet that a camera behind the body should look past. */
  shoulderHeight(player: PlayerController): number {
    return player.medium === 'water' ? SWIMMING_DEPTH + 0.2 : this.parts.model.skeleton.eyes.y - 0.06;
  }

  dispose(): void {
    const { model, material, textures, gear, knives } = this.parts;
    gear.dispose();
    knives.dispose();
    model.root.removeFromParent();
    model.dispose();
    material.dispose();
    for (const texture of textures) {
      if (texture.image instanceof ImageBitmap) texture.image.close();
      texture.dispose();
    }
  }
}
