/**
 * Calm music, one piece at a time with a long silence in between, so that the sounds of the
 * world are heard too. Pieces are streamed from their files rather than loaded whole: a
 * four-minute piece would otherwise take about 90 MB of memory.
 */
import { SeededRandom, hashText } from '../world/WorldSeed';
import { MUSIC, audioUrl, type MusicPiece } from './SoundLibrary';
import { pickOther } from './SoundMath';

/** Seconds of quiet before the first piece, and between pieces. */
export const FIRST_SILENCE = { min: 20, max: 45 };
export const SILENCE_BETWEEN = { min: 70, max: 170 };
const FADE_IN = 4;
const FADE_OUT = 2.5;

export type MusicState = 'resting' | 'playing' | 'fading';

export class MusicPlayer {
  private readonly random = new SeededRandom(hashText('sounds/music'));
  private readonly fader: GainNode;
  private state: MusicState = 'resting';
  private restLeft: number;
  private last = -1;
  private element: HTMLAudioElement | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private piece: MusicPiece | null = null;
  private fadeLeft = 0;
  private readonly problems: string[] = [];

  constructor(
    private readonly context: AudioContext,
    output: AudioNode,
  ) {
    this.fader = new GainNode(context, { gain: 0 });
    this.fader.connect(output);
    this.restLeft = this.random.range(FIRST_SILENCE.min, FIRST_SILENCE.max);
  }

  get status(): { state: MusicState; piece: string | null; silenceLeft: number; problems: readonly string[] } {
    return {
      state: this.state,
      piece: this.piece?.title ?? null,
      silenceLeft: this.state === 'resting' ? this.restLeft : 0,
      problems: this.problems,
    };
  }

  /** Holds the piece while the page cannot be seen, and goes on with it afterwards. */
  setHidden(hidden: boolean): void {
    const { element } = this;
    if (!element || this.state !== 'playing') return;
    if (hidden) {
      element.pause();
      return;
    }
    element.play().catch((error: unknown) => {
      if (this.element !== element) return;
      this.problems.push(`${this.piece?.file ?? 'music'}: ${error instanceof Error ? error.message : String(error)}`);
      this.finish();
    });
  }

  /** Ends the current silence, so that the next piece starts now (used by the tests). */
  endSilence(): void {
    if (this.state === 'resting') this.restLeft = 0;
  }

  update(seconds: number, enabled: boolean): void {
    if (this.state === 'playing' && !enabled) this.fadeOut();
    if (this.state === 'fading') {
      this.fadeLeft -= seconds;
      if (this.fadeLeft <= 0) this.finish();
      return;
    }
    if (this.state !== 'resting' || !enabled) return;
    this.restLeft -= seconds;
    if (this.restLeft <= 0) this.play();
  }

  private play(): void {
    this.last = pickOther(MUSIC.length, this.last, this.random.next());
    const piece = MUSIC[this.last];
    const element = new Audio(audioUrl(piece.file));
    element.preload = 'auto';
    const source = this.context.createMediaElementSource(element);
    const level = new GainNode(this.context, { gain: piece.level });
    source.connect(level).connect(this.fader);
    element.addEventListener('ended', () => {
      if (this.element === element) this.finish();
    });
    element.addEventListener('error', () => {
      if (this.element !== element) return;
      this.problems.push(`${piece.file}: the browser could not play it`);
      this.finish();
    });
    this.element = element;
    this.source = source;
    this.piece = piece;
    this.state = 'playing';
    const now = this.context.currentTime;
    this.fader.gain.cancelScheduledValues(now);
    this.fader.gain.setValueAtTime(0, now);
    this.fader.gain.linearRampToValueAtTime(1, now + FADE_IN);
    element.play().catch((error: unknown) => {
      if (this.element !== element) return;
      this.problems.push(`${piece.file}: ${error instanceof Error ? error.message : String(error)}`);
      this.finish();
    });
  }

  private fadeOut(): void {
    const now = this.context.currentTime;
    this.fader.gain.cancelScheduledValues(now);
    this.fader.gain.setValueAtTime(this.fader.gain.value, now);
    this.fader.gain.linearRampToValueAtTime(0, now + FADE_OUT);
    this.state = 'fading';
    this.fadeLeft = FADE_OUT + 0.1;
  }

  /** Stops the piece and waits in silence for the next. */
  private finish(): void {
    const stopped = this.state === 'fading';
    const { element } = this;
    if (element) {
      element.pause();
      // Lets the browser let go of the file.
      element.removeAttribute('src');
      element.load();
    }
    this.source?.disconnect();
    this.element = null;
    this.source = null;
    this.piece = null;
    this.state = 'resting';
    // Turning the music off and on again brings the next piece soon.
    this.restLeft = stopped ? 3 : this.random.range(SILENCE_BETWEEN.min, SILENCE_BETWEEN.max);
  }
}
