// Test double of the `LiveEventBus` for publisher specs (crons, hooks): records
// every `publish` call. Not a spec file and imports nothing from Jest.

import { EMPTY, type Observable } from 'rxjs';

import type { LiveEvent, LiveEventBus, LivePublishInput } from '../live-event-bus';

export interface RecordingLiveBus extends LiveEventBus {
  /** Every `publish` argument, in call order. */
  readonly published: LivePublishInput[];
  /** The topic lists alone — what most assertions need. */
  topics(): Array<readonly string[]>;
}

export function recordingLiveBus(): RecordingLiveBus {
  const published: LivePublishInput[] = [];
  return {
    published,
    publish(event: LivePublishInput): void {
      published.push(event);
    },
    stream(): Observable<LiveEvent> {
      return EMPTY;
    },
    topics(): Array<readonly string[]> {
      return published.map((e) => e.topics);
    },
  };
}
