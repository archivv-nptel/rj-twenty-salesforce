import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F21PerfBenchmarkRunStateEntity,
  R26F22CollabCrdtSnapshotStateEntity,
  R26F23ReportScheduleStateEntity,
  R26F24DocumentExportJobStateEntity,
  R26F25ExperimentAssignmentStateEntity,
  R26Batch5CheckpointEntity,
  R26Batch5UsageLedgerEntity,
  type R26Batch5FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';

@Injectable()
export class TypeOrmR26Batch5StateRepository extends R26StateRepository<
  R26Batch5FeatureCode,
  R26Batch5CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F21': R26F21PerfBenchmarkRunStateEntity,
        'R26-F22': R26F22CollabCrdtSnapshotStateEntity,
        'R26-F23': R26F23ReportScheduleStateEntity,
        'R26-F24': R26F24DocumentExportJobStateEntity,
        'R26-F25': R26F25ExperimentAssignmentStateEntity,
      },
      ledger: R26Batch5UsageLedgerEntity,
      checkpoints: R26Batch5CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
