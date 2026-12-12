// LiveTopicInterceptor (docs/35 decision 8), over HTTP with a fixture
// controller and the real bus:
//  - publishes the resolved topics of a successful mutating request, once;
//  - nothing on 4xx / 5xx, nothing on GET, nothing for `@NoLiveTopic`;
//  - `origin` = `X-Tab-Id` only when uuid-shaped;
//  - publishes AFTER an outer transaction-style interceptor commits, whatever
//    the registration order (the reason it listens on `finish`, not `tap`).

import 'reflect-metadata';

import {
  CallHandler,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  INestApplication,
  Injectable,
  Logger,
  NestInterceptor,
  Post,
  UnprocessableEntityException,
  type Provider,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { firstValueFrom, from, type Observable } from 'rxjs';
import request from 'supertest';

import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { LIVE_EVENT_BUS } from './live.constants';
import { InMemoryLiveEventBus, type LiveEvent } from './live-event-bus';
import { LiveTopic, NoLiveTopic } from './live-topic.decorator';
import { LiveTopicInterceptor, liveOriginOf } from './live-topic.interceptor';

const TAB = '0f8fad5b-d9cb-469f-a165-70867728950e';

@Controller('things')
@LiveTopic('claim')
class ThingsController {
  @Post()
  @LiveTopic('delegation', 'guarantee')
  create(): { ok: true } {
    return { ok: true };
  }

  @Post('inherits')
  inherits(): { ok: true } {
    return { ok: true };
  }

  @Post('exempt')
  @NoLiveTopic('fixture')
  exempt(): { ok: true } {
    return { ok: true };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @LiveTopic('vehicle')
  remove(): void {}

  @Post('business-rule')
  @LiveTopic('delegation')
  businessRule(): never {
    throw new UnprocessableEntityException('nope');
  }

  @Post('crash')
  @LiveTopic('delegation')
  crash(): never {
    throw new Error('boom');
  }

  @Get()
  list(): { items: [] } {
    return { items: [] };
  }
}

/**
 * Stand-in for AuditInterceptor: runs the handler, then "commits" after a
 * delay. Anything published before `committed` flips would let a client
 * re-read data that is not written yet.
 */
@Injectable()
class FakeTransactionInterceptor implements NestInterceptor {
  static committed = false;

  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(
      (async () => {
        const result = await firstValueFrom(next.handle(), { defaultValue: undefined });
        await new Promise((resolve) => setTimeout(resolve, 20));
        FakeTransactionInterceptor.committed = true;
        return result;
      })(),
    );
  }
}

async function boot(interceptors: Provider[]): Promise<{
  app: INestApplication;
  events: Array<LiveEvent & { committed: boolean }>;
}> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    controllers: [ThingsController],
    providers: [{ provide: LIVE_EVENT_BUS, useClass: InMemoryLiveEventBus }, ...interceptors],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.init();
  const events: Array<LiveEvent & { committed: boolean }> = [];
  app
    .get<InMemoryLiveEventBus>(LIVE_EVENT_BUS)
    .stream()
    .subscribe((e) => events.push({ ...e, committed: FakeTransactionInterceptor.committed }));
  return { app, events };
}

/** `finish` has fired by the time the client has the response; one more tick for safety. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('LiveTopicInterceptor over HTTP', () => {
  let app: INestApplication;
  let events: Array<LiveEvent & { committed: boolean }>;

  beforeAll(async () => {
    ({ app, events } = await boot([{ provide: APP_INTERCEPTOR, useClass: LiveTopicInterceptor }]));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    events.length = 0;
  });

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());

  it('a successful POST publishes its handler topics once, with the tab id as origin', async () => {
    await http().post('/api/v1/things').set('X-Tab-Id', TAB).expect(201);
    await settle();

    expect(events.map(({ topics, origin }) => ({ topics, origin }))).toEqual([
      { topics: ['delegation', 'guarantee'], origin: TAB },
    ]);
  });

  it('a 204 DELETE publishes too', async () => {
    await http().delete('/api/v1/things/1').expect(204);
    await settle();

    expect(events.map((e) => e.topics)).toEqual([['vehicle']]);
  });

  it('a handler without its own declaration publishes the class topics', async () => {
    await http().post('/api/v1/things/inherits').expect(201);
    await settle();

    expect(events.map((e) => e.topics)).toEqual([['claim']]);
  });

  it('a handler-level @NoLiveTopic overrides the class: nothing published', async () => {
    await http().post('/api/v1/things/exempt').expect(201);
    await settle();

    expect(events).toEqual([]);
  });

  it('a 4xx publishes nothing', async () => {
    await http().post('/api/v1/things/business-rule').expect(422);
    await settle();

    expect(events).toEqual([]);
  });

  it('a 5xx publishes nothing', async () => {
    await http().post('/api/v1/things/crash').expect(500);
    await settle();

    expect(events).toEqual([]);
  });

  it('a GET publishes nothing even though the class declares a topic', async () => {
    await http().get('/api/v1/things').expect(200);
    await settle();

    expect(events).toEqual([]);
  });

  it.each([
    ['missing', undefined],
    ['not a uuid', 'tab-1'],
    ['a uuid with extra text', `${TAB} x`],
    ['an injection attempt', '"},"topics":["user"],"x":"'],
  ])('X-Tab-Id %s → origin null', async (_label, header) => {
    const req = http().post('/api/v1/things');
    if (header !== undefined) req.set('X-Tab-Id', header);
    await req.expect(201);
    await settle();

    expect(events.map((e) => e.origin)).toEqual([null]);
  });
});

describe('LiveTopicInterceptor — publishes after the outer transaction commits, whatever the order', () => {
  beforeEach(() => {
    FakeTransactionInterceptor.committed = false;
  });

  it.each<[string, Provider[]]>([
    [
      'live interceptor INSIDE the transaction (registered after it)',
      [
        { provide: APP_INTERCEPTOR, useClass: FakeTransactionInterceptor },
        { provide: APP_INTERCEPTOR, useClass: LiveTopicInterceptor },
      ],
    ],
    [
      'live interceptor OUTSIDE the transaction (registered before it)',
      [
        { provide: APP_INTERCEPTOR, useClass: LiveTopicInterceptor },
        { provide: APP_INTERCEPTOR, useClass: FakeTransactionInterceptor },
      ],
    ],
  ])('%s', async (_label, interceptors) => {
    const { app, events } = await boot(interceptors);
    try {
      await request(app.getHttpServer()).post('/api/v1/things').expect(201);
      await settle();

      expect(events).toHaveLength(1);
      expect(events[0]?.committed).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('liveOriginOf', () => {
  it('accepts a uuid (any case) as is', () => {
    expect(liveOriginOf({ 'x-tab-id': TAB })).toBe(TAB);
    expect(liveOriginOf({ 'x-tab-id': TAB.toUpperCase() })).toBe(TAB.toUpperCase());
  });

  it('rejects everything else', () => {
    for (const value of [undefined, '', 'abc', `${TAB}\n`, [TAB, TAB], `${TAB}, ${TAB}`]) {
      expect(liveOriginOf({ 'x-tab-id': value })).toBeNull();
    }
    expect(liveOriginOf(undefined)).toBeNull();
  });
});
