// The in-process live-update bus (docs/35 §4.2, decision 7).

import type { LiveEvent } from './live-event-bus';
import { InMemoryLiveEventBus } from './live-event-bus';

function collect(bus: InMemoryLiveEventBus): { events: LiveEvent[]; completed: () => boolean } {
  const events: LiveEvent[] = [];
  let done = false;
  bus.stream().subscribe({
    next: (e) => events.push(e),
    complete: () => {
      done = true;
    },
  });
  return { events, completed: () => done };
}

describe('InMemoryLiveEventBus', () => {
  it('delivers an event to every open stream, origin defaulting to null', () => {
    const bus = new InMemoryLiveEventBus();
    const a = collect(bus);
    const b = collect(bus);

    bus.publish({ topics: ['delegation'] });
    bus.publish({ topics: ['claim', 'vehicle_km'], origin: '5b0f1c1e-6a4b-4c38-9a7e-0f3c2d1b4a59' });

    const expected: LiveEvent[] = [
      { topics: ['delegation'], origin: null },
      { topics: ['claim', 'vehicle_km'], origin: '5b0f1c1e-6a4b-4c38-9a7e-0f3c2d1b4a59' },
    ];
    expect(a.events).toEqual(expected);
    expect(b.events).toEqual(expected);
  });

  it('de-duplicates topics, keeping their first order', () => {
    const bus = new InMemoryLiveEventBus();
    const s = collect(bus);

    bus.publish({ topics: ['vehicle', 'carrier', 'vehicle'] });

    expect(s.events).toEqual([{ topics: ['vehicle', 'carrier'], origin: null }]);
  });

  it('an empty topic list publishes nothing', () => {
    const bus = new InMemoryLiveEventBus();
    const s = collect(bus);

    bus.publish({ topics: [] });

    expect(s.events).toEqual([]);
  });

  it('hot: a stream opened later does not replay earlier events (decision 12 — no replay)', () => {
    const bus = new InMemoryLiveEventBus();
    bus.publish({ topics: ['delegation'] });
    const late = collect(bus);

    bus.publish({ topics: ['claim'] });

    expect(late.events).toEqual([{ topics: ['claim'], origin: null }]);
  });

  it('publishing with nobody listening is a no-op, never throws', () => {
    const bus = new InMemoryLiveEventBus();
    expect(() => bus.publish({ topics: ['user'] })).not.toThrow();
  });

  it('an unsubscribed stream receives nothing more', () => {
    const bus = new InMemoryLiveEventBus();
    const events: LiveEvent[] = [];
    const sub = bus.stream().subscribe((e) => events.push(e));
    bus.publish({ topics: ['user'] });
    sub.unsubscribe();
    bus.publish({ topics: ['user'] });

    expect(events).toHaveLength(1);
  });

  it('onModuleDestroy completes every open stream; later publishes are dropped', () => {
    const bus = new InMemoryLiveEventBus();
    const s = collect(bus);

    bus.onModuleDestroy();
    expect(s.completed()).toBe(true);

    expect(() => bus.publish({ topics: ['delegation'] })).not.toThrow();
    expect(s.events).toEqual([]);
  });

  it('a stream opened after shutdown completes at once', () => {
    const bus = new InMemoryLiveEventBus();
    bus.onModuleDestroy();

    const s = collect(bus);

    expect(s.completed()).toBe(true);
  });

  it('the published event is a fresh object — a publisher mutating its array later changes nothing', () => {
    const bus = new InMemoryLiveEventBus();
    const s = collect(bus);
    const topics: Array<'delegation' | 'claim'> = ['delegation'];

    bus.publish({ topics });
    topics.push('claim');

    expect(s.events).toEqual([{ topics: ['delegation'], origin: null }]);
  });
});
