import { MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { R26FoundationModule } from 'src/engine/core-modules/r26-prod/r26-foundation.module';

describe('R26 route registration', () => {
  it('rejects anonymous reads at the runtime endpoint and every registered feature path before database access', async () => {
    jest.useRealTimers();
    // Deliberately disconnected. The guard must reject these requests without using a connection.
    const database = new DataSource({ type: 'postgres' });
    const module = await Test.createTestingModule({
      imports: [
        R26FoundationModule.register({
          providers: [
            { provide: DataSource, useValue: database },
            { provide: EventEmitter2, useValue: new EventEmitter2() },
          ],
        }),
      ],
    }).compile();
    const app = module.createNestApplication();
    try {
      await app.listen(0, '127.0.0.1');
      const root = await app.getUrl();
      const paths = new Set<string>();
      const controllers: Function[] = Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        R26FoundationModule,
      );
      for (const controller of controllers) {
        const declared: string | string[] = Reflect.getMetadata(
          PATH_METADATA,
          controller,
        );
        if (typeof declared !== 'string') {
          expect(declared).toHaveLength(2);
        }
        for (const route of [declared].flat()) {
          const path = '/' + route.replace(/^\//, '');
          expect(paths.has(path)).toBe(false);
          paths.add(path);
        }
      }
      expect(paths.has('/api/v2/r26/runtime')).toBe(true);
      expect(paths.size).toBe(1 + 2 * (controllers.length - 1));
      const routes = [...paths];
      for (let i = 0; i < routes.length; i += 8) {
        await Promise.all(
          routes.slice(i, i + 8).map(async (path) => {
            const response = await fetch(root + path);
            await response.arrayBuffer();
            expect({ path, status: response.status }).toEqual({
              path,
              status: 401,
            });
          }),
        );
      }
    } finally {
      await app.close();
    }
  }, 30000);
});
