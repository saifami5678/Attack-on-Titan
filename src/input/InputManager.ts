/**
 * Collects keyboard and mouse activity and translates it into named actions, so the
 * rest of the code asks "is the player moving forward?" and never mentions keys.
 */
export type HeldAction =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'sprint'
  | 'zoom'
  /** The hooks of the grapple gear. */
  | 'hookLeft'
  | 'hookRight';

export type TapAction =
  | 'jump'
  | 'pause'
  | 'slower'
  | 'faster'
  | 'debug'
  | 'hideInterface'
  | 'menu'
  | 'inspect'
  | 'switchMode'
  | 'becomePlayer'
  | 'changeView'
  /** A slash of the knives. */
  | 'slash';

// Codes describe positions on the keyboard, so WASD works on any keyboard layout.
// Q and E fly down and up while observing, and work the hooks while playing.
const HELD_KEYS: Readonly<Record<string, readonly HeldAction[]>> = {
  KeyW: ['forward'],
  ArrowUp: ['forward'],
  KeyS: ['back'],
  ArrowDown: ['back'],
  KeyA: ['left'],
  ArrowLeft: ['left'],
  KeyD: ['right'],
  ArrowRight: ['right'],
  KeyE: ['up', 'hookRight'],
  KeyQ: ['down', 'hookLeft'],
  ShiftLeft: ['sprint'],
  ShiftRight: ['sprint'],
  KeyZ: ['zoom'],
};

/** Mouse buttons that work the hooks while the mouse steers the view. */
const HOOK_BUTTONS: Readonly<Partial<Record<HeldAction, number>>> = { hookLeft: 0, hookRight: 2 };

/** Mouse buttons (left, middle, right) and their bits in `PointerEvent.buttons`. */
const BUTTON_BITS: readonly (readonly [button: number, bit: number])[] = [[0, 1], [1, 4], [2, 2]];

/**
 * Buttons pressed and let go since `held` was right, read from the `buttons` of a pointer
 * event. Browsers send "pointerdown" only for the first button pressed and "pointerup" only
 * for the last one let go: a second button pressed, or one of two let go, comes as a
 * "pointermove". Without comparing every event, the second hook would never fire, and a hook
 * whose button was let go first would stay out.
 */
export function buttonChanges(held: ReadonlySet<number>, buttons: number): { pressed: number[]; released: number[] } {
  const pressed: number[] = [];
  const released: number[] = [];
  for (const [button, bit] of BUTTON_BITS) {
    const down = (buttons & bit) !== 0;
    if (down && !held.has(button)) pressed.push(button);
    if (!down && held.has(button)) released.push(button);
  }
  return { pressed, released };
}

export const TAP_KEYS: Readonly<Record<string, TapAction>> = {
  Space: 'jump',
  KeyP: 'pause',
  BracketLeft: 'slower',
  BracketRight: 'faster',
  F3: 'debug',
  KeyH: 'hideInterface',
  KeyM: 'menu',
  KeyV: 'switchMode',
  KeyB: 'becomePlayer',
  KeyC: 'changeView',
  KeyF: 'slash',
};

/** Taps of the mouse buttons while the mouse steers the view: the left one also inspects, the middle one slashes. */
export const BUTTON_TAPS: Readonly<Partial<Record<number, TapAction>>> = { 0: 'inspect', 1: 'slash' };

/** Radians the view turns per pixel of mouse movement at sensitivity 1. */
const RADIANS_PER_PIXEL = 0.0021;
/** A press that moves less than this is a click, not a drag. */
const CLICK_PIXELS = 6;

export interface LookChange {
  yaw: number;
  pitch: number;
}

export class InputManager {
  private readonly heldKeys = new Set<string>();
  private readonly heldButtons = new Set<number>();
  /** Buttons pressed while the mouse was captured, so the click that captures it fires no hook. */
  private readonly capturedButtons = new Set<number>();
  /** The right button zooms while observing; while playing it works the right hook. */
  rightButtonZooms = true;
  private lookX = 0;
  private lookY = 0;
  private wheel = 0;
  private enabled = false;
  private dragging = false;
  private dragPixels = 0;
  private captureRefused = false;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onTap: (action: TapAction) => void,
    private readonly onCaptureChange: (captured: boolean) => void,
  ) {
    this.listen(window, 'keydown', this.handleKeyDown);
    this.listen(window, 'keyup', this.handleKeyUp);
    // Without this, switching windows while holding W would leave you walking forever.
    this.listen(window, 'blur', () => this.releaseAll());
    this.listen(document, 'pointerlockchange', () => {
      if (!this.captured) this.releaseAll();
      this.onCaptureChange(this.captured);
    });
    this.listen(document, 'pointermove', this.handlePointerMove);
    this.listen(canvas, 'pointerdown', this.handlePointerDown);
    this.listen(window, 'pointerup', this.handlePointerUp);
    this.listen(canvas, 'contextmenu', (event) => event.preventDefault());
    this.listen(canvas, 'wheel', this.handleWheel, { passive: false });
  }

  private listen<T extends Event>(
    target: EventTarget,
    name: string,
    handler: (event: T) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(name, handler as EventListener, options);
    this.cleanup.push(() => target.removeEventListener(name, handler as EventListener, options));
  }

  /** True while the mouse is hidden and steering the view. */
  get captured(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  /** Input is ignored while the main menu is open. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.releaseAll();
    if (!enabled && this.captured) document.exitPointerLock();
  }

  /** Hides the mouse pointer and lets it steer the view. Must follow a click or key press. */
  async capture(): Promise<void> {
    if (this.captured) return;
    try {
      await this.canvas.requestPointerLock();
      this.captureRefused = false;
    } catch (error) {
      this.captureRefused = true;
      // Browsers refuse for about a second after Esc. Dragging still works meanwhile.
      console.info('The browser did not capture the mouse yet:', error);
    }
  }

  isHeld(action: HeldAction): boolean {
    if (action === 'zoom' && this.rightButtonZooms && this.heldButtons.has(2)) return true;
    const button = HOOK_BUTTONS[action];
    if (button !== undefined && this.capturedButtons.has(button)) return true;
    for (const code of this.heldKeys) if (HELD_KEYS[code]?.includes(action)) return true;
    return false;
  }

  isJumpHeld(): boolean {
    return this.heldKeys.has('Space');
  }

  /** -1, 0 or 1 depending on which of two opposite actions is held. */
  axis(negative: HeldAction, positive: HeldAction): number {
    return Number(this.isHeld(positive)) - Number(this.isHeld(negative));
  }

  /** Mouse movement since the last call, as view rotation. */
  takeLook(sensitivity: number, invertY: boolean): LookChange {
    const scale = RADIANS_PER_PIXEL * sensitivity;
    const change = { yaw: -this.lookX * scale, pitch: -this.lookY * scale * (invertY ? -1 : 1) };
    this.lookX = 0;
    this.lookY = 0;
    return change;
  }

  /** Wheel steps since the last call. Positive = rolled away from you. */
  takeWheel(): number {
    const steps = this.wheel;
    this.wheel = 0;
    return steps;
  }

  private releaseAll(): void {
    this.heldKeys.clear();
    this.heldButtons.clear();
    this.capturedButtons.clear();
    this.dragging = false;
    this.lookX = 0;
    this.lookY = 0;
    this.wheel = 0;
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.enabled) return;
    const target = event.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && target.type === 'text') return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const tap = TAP_KEYS[event.code];
    const held = HELD_KEYS[event.code];
    if (!tap && !held) return;
    // Space would otherwise press the focused button, and arrows would move sliders.
    event.preventDefault();
    this.heldKeys.add(event.code);
    if (tap && !event.repeat) this.onTap(tap);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.heldKeys.delete(event.code);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    this.followButtons(event);
    if (!this.enabled || !(this.captured || this.dragging)) return;
    this.lookX += event.movementX;
    this.lookY += event.movementY;
    this.dragPixels += Math.abs(event.movementX) + Math.abs(event.movementY);
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    this.press(event.button);
  };

  /** Notices buttons pressed or let go while another button is held (see `buttonChanges`). */
  private followButtons(event: PointerEvent): void {
    const { pressed, released } = buttonChanges(this.heldButtons, event.buttons);
    for (const button of released) this.release(button);
    // Only while the mouse steers the view: a press elsewhere, such as on a menu, is not for the game.
    if (this.enabled && (this.captured || this.dragging)) for (const button of pressed) this.press(button);
  }

  private press(button: number): void {
    this.heldButtons.add(button);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (this.captured) {
      this.capturedButtons.add(button);
      const tap = BUTTON_TAPS[button];
      if (tap) this.onTap(tap);
      return;
    }
    if (!this.dragging) {
      this.dragging = true;
      this.dragPixels = 0;
    }
    if (button === 0) void this.capture();
  }

  private release(button: number): void {
    this.heldButtons.delete(button);
    this.capturedButtons.delete(button);
  }

  private readonly handlePointerUp = (event: PointerEvent): void => {
    this.release(event.button);
    for (const button of buttonChanges(this.heldButtons, event.buttons).released) this.release(button);
    // Where the browser will not capture the mouse, a click without dragging still inspects.
    const clicked = this.dragging && event.button === 0 && this.dragPixels < CLICK_PIXELS;
    this.dragging = false;
    if (clicked && this.enabled && this.captureRefused) this.onTap('inspect');
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    // Touchpads send many small movements and mice send few large ones; treat both alike.
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 33 : event.deltaY;
    this.wheel -= pixels / 100;
  };

  dispose(): void {
    for (const remove of this.cleanup) remove();
    this.cleanup.length = 0;
  }
}
