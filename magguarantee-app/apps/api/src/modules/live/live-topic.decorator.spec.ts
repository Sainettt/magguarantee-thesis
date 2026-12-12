// `@LiveTopic` / `@NoLiveTopic` share one metadata key; a handler-level
// declaration overrides the class-level one (resolved like `@Audit`), and two
// declarations on the same level are a decoration-time error (docs/35 decision 8).

import { Controller, Get, Post } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { LIVE_TOPICS_METADATA_KEY } from './live.constants';
import { LiveTopic, NoLiveTopic, resolveLiveTopics } from './live-topic.decorator';

const reflector = new Reflector();

function topicsOf(controller: abstract new (...args: never[]) => object, method: string): unknown {
  const handler = (controller.prototype as Record<string, unknown>)[method] as () => unknown;
  return resolveLiveTopics(reflector, [handler, controller]);
}

describe('@LiveTopic / @NoLiveTopic', () => {
  @Controller('fixture')
  @LiveTopic('vehicle', 'carrier')
  class ClassLevel {
    @Post('inherits')
    inherits(): void {}

    @Post('own')
    @LiveTopic('vehicle_km')
    own(): void {}

    @Post('exempt')
    @NoLiveTopic('read-only preview')
    exempt(): void {}

    @Get('read')
    read(): void {}
  }

  @Controller('plain')
  class Plain {
    @Post('nothing')
    nothing(): void {}

    @Post('none')
    @NoLiveTopic()
    none(): void {}
  }

  it('a handler without its own declaration inherits the class topics', () => {
    expect(topicsOf(ClassLevel, 'inherits')).toEqual(['vehicle', 'carrier']);
  });

  it('a handler-level @LiveTopic overrides the class', () => {
    expect(topicsOf(ClassLevel, 'own')).toEqual(['vehicle_km']);
  });

  it('a handler-level @NoLiveTopic overrides the class with the empty sentinel', () => {
    expect(topicsOf(ClassLevel, 'exempt')).toEqual([]);
  });

  it('undecorated → undefined; @NoLiveTopic without a reason → []', () => {
    expect(topicsOf(Plain, 'nothing')).toBeUndefined();
    expect(topicsOf(Plain, 'none')).toEqual([]);
  });

  it('stores a frozen copy — the declaration cannot be mutated at runtime', () => {
    const stored = Reflect.getMetadata(LIVE_TOPICS_METADATA_KEY, ClassLevel) as string[];
    expect(Object.isFrozen(stored)).toBe(true);
  });

  it('keeps Nest routing metadata intact (verb decorators still work)', () => {
    const handler = (ClassLevel.prototype as unknown as Record<string, () => void>).own;
    expect(Reflect.getMetadata('path', handler as object)).toBe('own');
  });

  it('two declarations on the same handler throw at decoration time', () => {
    expect(() => {
      class Twice {
        @LiveTopic('claim')
        @NoLiveTopic('changed my mind')
        handler(): void {}
      }
      return Twice;
    }).toThrow(/declared twice on the same level/);
  });

  it('two declarations on the same class throw at decoration time', () => {
    expect(() => {
      @LiveTopic('user')
      @LiveTopic('settings')
      class Twice {}
      return Twice;
    }).toThrow(/Twice: @LiveTopic \/ @NoLiveTopic declared twice/);
  });
});
