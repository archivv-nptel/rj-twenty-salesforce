import { Inject, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { type R26CloudEvent } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

export interface R26CloudEventPublishReceipt {
  readonly eventId: string;
  readonly eventType: string;
  readonly channel: string;
  readonly emittedLive: boolean;
  readonly emittedAtIso: string;
}

/**
 * Production CloudEvents 1.0 runtime dispatcher wired to NestJS EventEmitter2.
 * Ensures every R26 feature emits live domain events on the Twenty Server event bus
 * so R03 workflows, webhooks, and telemetry subscribers receive real events.
 */
@Injectable()
export class R26CloudEventBusService {
  constructor(
    @Optional()
    @Inject(EventEmitter2)
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  public publish<TData = Record<string, unknown>>(
    featureCode: string,
    event: R26CloudEvent<TData>,
  ): R26CloudEventPublishReceipt {
    const channel = `r26.cloudevent.${featureCode.toLowerCase()}`;
    let emittedLive = false;

    if (this.eventEmitter && typeof this.eventEmitter.emit === 'function') {
      this.eventEmitter.emit('r26.cloudevent', event);
      this.eventEmitter.emit(channel, event);
      this.eventEmitter.emit(event.type, event);
      emittedLive = true;
    }

    return {
      eventId: event.id,
      eventType: event.type,
      channel,
      emittedLive,
      emittedAtIso: new Date().toISOString(),
    };
  }
}
