/**
 * The building blocks that make sound: a recording played over and over, and a single
 * sound played once at a place in the world. Levels change smoothly, never in jumps,
 * because a sudden change of loudness is heard as a click.
 */

/** Seconds that a change of loudness takes to mostly happen. */
const SMOOTHING = 0.35;

export interface LoopOptions {
  /**
   * Heard from one direction, placed in the world by `place`. Otherwise the sound is
   * spread around the listener: the same recording plays twice, half its length apart,
   * a little to the left and a little to the right.
   */
  positional?: boolean;
  /** Playback speed; below 1 the sound is also deeper. */
  rate?: number;
  /** Adds a gentle low-pass filter whose cut-off can be changed with `muffle`. */
  filtered?: boolean;
}

/** A looping recording whose loudness, direction and brightness follow the world. */
export class LoopVoice {
  private readonly gain: GainNode;
  private readonly filter: BiquadFilterNode | null;
  private readonly panner: PannerNode | null;
  private readonly sources: AudioBufferSourceNode[] = [];
  private readonly sides: StereoPannerNode[] = [];
  private current = 0;

  constructor(
    private readonly context: BaseAudioContext,
    output: AudioNode,
    buffer: AudioBuffer,
    options: LoopOptions = {},
  ) {
    this.gain = context.createGain();
    this.gain.gain.value = 0;
    this.filter = options.filtered ? context.createBiquadFilter() : null;
    if (this.filter) {
      this.filter.type = 'lowpass';
      this.filter.frequency.value = 16_000;
      this.filter.Q.value = 0.5;
    }
    this.filter?.connect(this.gain);
    const input: AudioNode = this.filter ?? this.gain;
    let last: AudioNode = this.gain;

    if (options.positional) {
      this.panner = context.createPanner();
      this.panner.panningModel = 'equalpower';
      // The code works out how loud the source is; the panner only gives it a direction.
      this.panner.distanceModel = 'linear';
      this.panner.rolloffFactor = 0;
      this.gain.connect(this.panner);
      last = this.panner;
      this.sources.push(this.start(buffer, input, options.rate ?? 1, 0));
    } else {
      this.panner = null;
      for (const [side, offset] of [[-0.6, 0], [0.6, 0.5]] as const) {
        const pan = context.createStereoPanner();
        pan.pan.value = side;
        pan.connect(input);
        this.sides.push(pan);
        this.sources.push(this.start(buffer, pan, options.rate ?? 1, offset * buffer.duration));
      }
    }
    last.connect(output);
  }

  private start(buffer: AudioBuffer, to: AudioNode, rate: number, offset: number): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    source.connect(to);
    source.start(this.context.currentTime, offset);
    return source;
  }

  /** The loudness the voice is heading for. */
  get level(): number {
    return this.current;
  }

  setLevel(level: number, smoothing = SMOOTHING): void {
    const value = Math.max(0, level);
    if (Math.abs(value - this.current) < 1e-4) return;
    this.current = value;
    this.gain.gain.setTargetAtTime(value, this.context.currentTime, smoothing);
  }

  /** Lowers the cut-off of the filter: far-away sounds lose their high notes. */
  muffle(cutoff: number): void {
    this.filter?.frequency.setTargetAtTime(cutoff, this.context.currentTime, SMOOTHING);
  }

  setRate(rate: number): void {
    for (const source of this.sources) source.playbackRate.setTargetAtTime(rate, this.context.currentTime, 0.5);
  }

  /** Puts the source in the world, in metres, so that it is heard from that direction. */
  place(x: number, y: number, z: number): void {
    const { panner } = this;
    if (!panner) return;
    const time = this.context.currentTime;
    panner.positionX.setTargetAtTime(x, time, 0.15);
    panner.positionY.setTargetAtTime(y, time, 0.15);
    panner.positionZ.setTargetAtTime(z, time, 0.15);
  }

  stop(): void {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    for (const side of this.sides) side.disconnect();
    this.filter?.disconnect();
    this.gain.disconnect();
    this.panner?.disconnect();
  }
}

export interface OneShot {
  buffer: AudioBuffer;
  /** Loudness: 1 = as prepared by the library. */
  level: number;
  rate?: number;
  /** Where in the world, in metres. */
  x: number;
  y: number;
  z: number;
  /** Up to this distance the sound is at full loudness; beyond it, it gets quieter. */
  near: number;
  /** Optional low-pass cut-off in Hz, for sounds heard through water or from far away. */
  cutoff?: number;
}

/** Plays a recording once at a place in the world. The nodes are freed when it ends. */
export function playOnce(context: BaseAudioContext, output: AudioNode, sound: OneShot): void {
  const source = context.createBufferSource();
  source.buffer = sound.buffer;
  source.playbackRate.value = sound.rate ?? 1;
  const gain = context.createGain();
  gain.gain.value = sound.level;
  const panner = new PannerNode(context, {
    panningModel: 'equalpower',
    distanceModel: 'inverse',
    refDistance: sound.near,
    rolloffFactor: 1,
    positionX: sound.x,
    positionY: sound.y,
    positionZ: sound.z,
  });
  let chain: AudioNode = source;
  if (sound.cutoff !== undefined) {
    const filter = new BiquadFilterNode(context, { type: 'lowpass', frequency: sound.cutoff, Q: 0.5 });
    source.connect(filter);
    chain = filter;
  }
  chain.connect(gain).connect(panner).connect(output);
  source.addEventListener('ended', () => {
    source.disconnect();
    chain.disconnect();
    gain.disconnect();
    panner.disconnect();
  });
  source.start();
}
