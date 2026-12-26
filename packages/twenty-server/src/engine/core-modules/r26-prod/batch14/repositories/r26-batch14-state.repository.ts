import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F66PartnerPrmDealRegStateEntity,
  R26F67CsRenewalPlaybooksStateEntity,
  R26F68FuzzyDedupeMergeStateEntity,
  R26F69WarehouseReverseEtlStateEntity,
  R26F70AccountEnrichmentWorkerStateEntity,
  R26Batch14CheckpointEntity,
  R26Batch14UsageLedgerEntity,
  type R26Batch14FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';

// Limit the set of tenant states before expanding the bounded candidate arrays.
export const CANDIDATE_LOOKUP_SQL = `SELECT state.id AS "stateId", candidate->>'recordId' AS "recordId",
                candidate->>'name' AS name, word_similarity(lower($2), lower(candidate->>'name')) AS similarity
         FROM (
           SELECT id,payload_json
           FROM core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68
           WHERE tenant_id=$1
           ORDER BY core.r26_candidate_names(payload_json) <->> lower($2) LIMIT 100
         ) AS state
         CROSS JOIN LATERAL jsonb_array_elements(state.payload_json->'candidates') candidate
         WHERE lower($2) <% lower(candidate->>'name')
         ORDER BY similarity DESC, state.id, candidate->>'recordId'
         LIMIT 25`;

@Injectable()
export class TypeOrmR26Batch14StateRepository extends R26StateRepository<
  R26Batch14FeatureCode,
  R26Batch14CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly lookupSessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(lookupSessions, events, {
      states: {
        'R26-F66': R26F66PartnerPrmDealRegStateEntity,
        'R26-F67': R26F67CsRenewalPlaybooksStateEntity,
        'R26-F68': R26F68FuzzyDedupeMergeStateEntity,
        'R26-F69': R26F69WarehouseReverseEtlStateEntity,
        'R26-F70': R26F70AccountEnrichmentWorkerStateEntity,
      },
      ledger: R26Batch14UsageLedgerEntity,
      checkpoints: R26Batch14CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }

  public async searchCandidates(tenantId: string, name: string) {
    return this.lookupSessions.runInTenantContext(tenantId, async (manager) => {
      await manager.query('SET LOCAL pg_trgm.word_similarity_threshold = 0.45');
      return manager.query<
        {
          stateId: string;
          recordId: string;
          name: string;
          similarity: number;
        }[]
      >(CANDIDATE_LOOKUP_SQL, [tenantId, name]);
    });
  }
}
