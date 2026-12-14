/**
 * A small typed message system. Systems announce things ("the settings changed")
 * without needing to know who is listening, which keeps them independent.
 */
export type EventListener<Payload> = (payload: Payload) => void;

export class EventBus<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<EventListener<never>>>();

  /** Subscribes to an event. Call the returned function to unsubscribe. */
  on<Name extends keyof Events>(name: Name, listener: EventListener<Events[Name]>): () => void {
    let group = this.listeners.get(name);
    if (!group) {
      group = new Set();
      this.listeners.set(name, group);
    }
    group.add(listener as EventListener<never>);
    return () => {
      group.delete(listener as EventListener<never>);
    };
  }

  emit<Name extends keyof Events>(name: Name, payload: Events[Name]): void {
    const group = this.listeners.get(name);
    if (!group) return;
    for (const listener of [...group]) {
      (listener as EventListener<Events[Name]>)(payload);
    }
  }
}
