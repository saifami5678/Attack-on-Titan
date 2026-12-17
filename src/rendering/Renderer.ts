import { NoToneMapping, PCFShadowMap, WebGLRenderer, type PerspectiveCamera, type Scene } from 'three';
import { PostProcessing } from './PostProcessing';
import type { QualityPreset } from './QualityPresets';

export interface RenderStatistics {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  width: number;
  height: number;
  /** Milliseconds the graphics chip spent on a recent frame, or null if it cannot be measured. */
  gpuMilliseconds: number | null;
}

interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/** Measures how long the graphics chip works on a frame. Results arrive a few frames later. */
class GpuTimer {
  private readonly gl: WebGL2RenderingContext;
  private readonly extension: TimerExtension | null;
  private active: WebGLQuery | null = null;
  private waiting: WebGLQuery | null = null;
  milliseconds: number | null = null;

  constructor(renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.extension = this.gl.getExtension(
      'EXT_disjoint_timer_query_webgl2',
    ) as TimerExtension | null;
  }

  begin(): void {
    if (!this.extension) return;
    if (this.waiting && this.gl.getQueryParameter(this.waiting, this.gl.QUERY_RESULT_AVAILABLE)) {
      const invalid = this.gl.getParameter(this.extension.GPU_DISJOINT_EXT) as boolean;
      const nanoseconds = this.gl.getQueryParameter(this.waiting, this.gl.QUERY_RESULT) as number;
      if (!invalid) {
        const sample = nanoseconds / 1e6;
        this.milliseconds =
          this.milliseconds === null ? sample : this.milliseconds * 0.85 + sample * 0.15;
      }
      this.gl.deleteQuery(this.waiting);
      this.waiting = null;
    }
    if (!this.waiting) {
      this.active = this.gl.createQuery();
      if (this.active) this.gl.beginQuery(this.extension.TIME_ELAPSED_EXT, this.active);
    }
  }

  end(): void {
    if (!this.extension || !this.active) return;
    this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.waiting = this.active;
    this.active = null;
  }
}

export interface FrameLook {
  /** Camera exposure. */
  exposure: number;
  /** 0 in daylight, 1 in the darkest night. */
  night: number;
  /** How strongly to balance a dark foreground against a bright sky, 0 to 1. */
  relief: number;
}

/** Owns the connection to the graphics chip and the size of the picture. */
export class Renderer {
  readonly webgl: WebGLRenderer;
  private readonly post: PostProcessing;
  private readonly timer: GpuTimer;
  private preset: QualityPreset | null = null;
  private scale = 1;
  private width = 1;
  private height = 1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    onContextLost: () => void,
  ) {
    this.webgl = new WebGLRenderer({
      canvas,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    // Brightness compression happens once, in PostProcessing.
    this.webgl.toneMapping = NoToneMapping;
    this.webgl.shadowMap.enabled = true;
    this.webgl.shadowMap.type = PCFShadowMap;
    this.webgl.info.autoReset = false;
    this.post = new PostProcessing(this.webgl);
    this.timer = new GpuTimer(this.webgl);
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      onContextLost();
    });
  }

  get graphicsChip(): string {
    const gl = this.webgl.getContext();
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  applyQuality(preset: QualityPreset, renderScale: number): void {
    this.preset = preset;
    this.scale = renderScale;
    this.resize();
  }

  /** Matches the picture to the window. Call whenever the window changes size. */
  resize(): void {
    if (!this.preset) return;
    const ratio = window.devicePixelRatio * this.scale;
    this.width = Math.max(1, Math.round(window.innerWidth * ratio));
    this.height = Math.max(1, Math.round(window.innerHeight * ratio));
    this.webgl.setPixelRatio(1);
    // The page stretches the canvas to the full window; only its resolution changes here.
    this.webgl.setSize(this.width, this.height, false);
    this.post.configure(this.preset, this.width, this.height);
  }

  get aspect(): number {
    return this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
  }

  get pictureHeight(): number {
    return this.height;
  }

  /** Gets new materials ready, so that the first picture with them does not freeze the app. */
  prepare(scene: Scene, camera: PerspectiveCamera): Promise<void> {
    return this.post.prepare(scene, camera);
  }

  /** @param prepare extra drawing to do first, such as painting clouds */
  render(
    scene: Scene,
    camera: PerspectiveCamera,
    look: FrameLook,
    prepare: (webgl: WebGLRenderer) => void,
  ): void {
    this.webgl.info.reset();
    this.timer.begin();
    prepare(this.webgl);
    this.post.render(scene, camera, look);
    this.timer.end();
  }

  get statistics(): RenderStatistics {
    const { render, memory } = this.webgl.info;
    return {
      drawCalls: render.calls,
      triangles: render.triangles,
      geometries: memory.geometries,
      textures: memory.textures,
      width: this.width,
      height: this.height,
      gpuMilliseconds: this.timer.milliseconds,
    };
  }
}
