import type { SimulationClock } from './SimulationClock';

/**
 * Anything that changes as simulated time passes. Later phases (weather,
 * creatures, populations) plug in here and automatically respect pause and speed.
 */
export interface SimulationSystem {
  readonly name: string;
  /**
   * @param realSeconds length of this step in real seconds, for motion people watch directly
   * @param simulatedSeconds how much world time passed, for slow processes
   */
  step(realSeconds: number, simulatedSeconds: number): void;
}

export class SimulationManager {
  private readonly systems: SimulationSystem[] = [];
  private steps = 0;

  constructor(readonly clock: SimulationClock) {}

  /** Number of updates actually performed. Stays still while paused. */
  get stepCount(): number {
    return this.steps;
  }

  addSystem(system: SimulationSystem): void {
    if (this.systems.some((existing) => existing.name === system.name)) {
      throw new Error(`A simulation system named "${system.name}" already exists`);
    }
    this.systems.push(system);
  }

  /** Runs one fixed step. Nothing at all is updated while paused. */
  step(realSeconds: number): void {
    if (this.clock.paused) return;
    const simulatedSeconds = this.clock.advance(realSeconds);
    for (const system of this.systems) system.step(realSeconds, simulatedSeconds);
    this.steps += 1;
  }
}
