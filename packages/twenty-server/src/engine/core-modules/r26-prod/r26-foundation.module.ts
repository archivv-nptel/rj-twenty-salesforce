import { TerritoryRecordListener } from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/territory-record.listener';
import { R26F01TerritoryRebacController } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.controller';
import { R26F68FuzzyDedupeMergeController } from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.controller';
import { R26F01TerritoryRebacService } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.service';
import { R26F68FuzzyDedupeMergeService } from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.service';
import { R26F66PartnerPrmDealRegController } from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.controller';
import { R26F66PartnerPrmDealRegService } from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.service';
import { R26F09RebacIsolationController } from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.controller';
import { R26F64AccountHierarchyWhitespaceController } from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.controller';
import { R26F09RebacIsolationService } from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.service';
import { R26F64AccountHierarchyWhitespaceService } from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.service';
import { R26F63OutboundAbTestingController } from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.controller';
import { R26F63OutboundAbTestingService } from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.service';
import { R26F72R22RebacRowFieldSecurityController } from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.controller';
import { R26F62BuyingIntentFeedController } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.controller';
import { R26F72R22RebacRowFieldSecurityService } from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.service';
import { R26F62BuyingIntentFeedService } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.service';
import { R26F61MultiTouchAttributionController } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.controller';
import { R26F61MultiTouchAttributionService } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.service';
import { R26F55CpqQuotePricerController } from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.controller';
import { R26F55CpqQuotePricerService } from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.service';
import { R26F02DealToCashController } from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.controller';
import { R26F47FxSplitCreditController } from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.controller';
import { R26F02DealToCashService } from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.service';
import { R26F47FxSplitCreditService } from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.service';
import { R26F46TerritoryQuotaLedgerController } from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.controller';
import { R26F46TerritoryQuotaLedgerService } from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.service';
import {
  R26WorkspacePermissionGuard,
  type R26Request,
  R26_PRINCIPAL,
} from './security/r26-workspace-permission.guard';
import { R26F42VisualFormulaDagController } from 'src/engine/core-modules/r26-prod/batch9/f42-visual-formula-dag/f42-visual-formula-dag.controller';
import { R26F42VisualFormulaDagService } from 'src/engine/core-modules/r26-prod/batch9/f42-visual-formula-dag/f42-visual-formula-dag.service';
import { R26ReplayInterceptor } from 'src/engine/core-modules/r26-prod/storage/r26-replay.interceptor';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  Controller,
  Get,
  Header,
  Inject,
  Module,
  Req,
  UseGuards,
  UseInterceptors,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import {
  R26ProdAuthGuard,
  R26_API_KEY_LOOKUP_TOKEN,
  R26_MEMBERSHIP_LOOKUP_TOKEN,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import {
  TypeOrmR26ApiKeyLookupAdapter,
  TypeOrmR26MembershipLookupAdapter,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth-typeorm.adapters';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/security/r26-resilience.service';

const PROVIDERS = [
  TerritoryRecordListener,
  R26F01TerritoryRebacService,
  R26F68FuzzyDedupeMergeService,
  R26F66PartnerPrmDealRegService,
  R26F09RebacIsolationService,
  R26F64AccountHierarchyWhitespaceService,
  R26F63OutboundAbTestingService,
  R26F72R22RebacRowFieldSecurityService,
  R26F62BuyingIntentFeedService,
  R26F61MultiTouchAttributionService,
  R26F55CpqQuotePricerService,
  R26F02DealToCashService,
  R26F47FxSplitCreditService,
  R26F46TerritoryQuotaLedgerService,
  R26F42VisualFormulaDagService,
  R26ProdAuthGuard,
  R26ProdEnvService,
  R26TenantRlsSessionService,
  R26CloudEventBusService,
  R26TenantResilienceGuard,
  TypeOrmR26Batch1StateRepository,
  TypeOrmR26Batch2StateRepository,
  TypeOrmR26Batch3StateRepository,
  TypeOrmR26Batch4StateRepository,
  TypeOrmR26Batch5StateRepository,
  TypeOrmR26Batch6StateRepository,
  TypeOrmR26Batch7StateRepository,
  TypeOrmR26Batch8StateRepository,
  TypeOrmR26Batch9StateRepository,
  TypeOrmR26Batch10StateRepository,
  TypeOrmR26Batch11StateRepository,
  TypeOrmR26Batch12StateRepository,
  TypeOrmR26Batch13StateRepository,
  TypeOrmR26Batch14StateRepository,
  TypeOrmR26Batch15StateRepository,
  TypeOrmR26Batch16StateRepository,
];

@Controller('api/v2/r26/runtime')
@UseGuards(R26WorkspacePermissionGuard)
class R26RuntimeController {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async getRuntime(@Req() request: R26Request) {
    const principal = request[R26_PRINCIPAL];
    const degraded = await this.resilience.assertRateLimit(principal.tenantId);
    return {
      roles: principal.roles,
      degraded,
    };
  }
}

const R26_CONTROLLERS = [
  R26F01TerritoryRebacController,
  R26F68FuzzyDedupeMergeController,
  R26F66PartnerPrmDealRegController,
  R26F09RebacIsolationController,
  R26F64AccountHierarchyWhitespaceController,
  R26F63OutboundAbTestingController,
  R26F72R22RebacRowFieldSecurityController,
  R26F62BuyingIntentFeedController,
  R26F61MultiTouchAttributionController,
  R26F55CpqQuotePricerController,
  R26F02DealToCashController,
  R26F47FxSplitCreditController,
  R26F46TerritoryQuotaLedgerController,
  R26F42VisualFormulaDagController,
  R26RuntimeController,
];

// Scope response handling to this module. Other Twenty controllers retain their own contracts.
for (const controller of R26_CONTROLLERS) {
  UseInterceptors(R26ReplayInterceptor)(controller);
}

@Module({
  controllers: R26_CONTROLLERS,
  providers: [
    {
      provide: R26_API_KEY_LOOKUP_TOKEN,
      useClass: TypeOrmR26ApiKeyLookupAdapter,
    },
    {
      provide: R26_MEMBERSHIP_LOOKUP_TOKEN,
      useClass: TypeOrmR26MembershipLookupAdapter,
    },
    ...PROVIDERS,
  ],
  exports: PROVIDERS,
})
export class R26FoundationModule {
  static register({
    imports,
    providers,
  }: Pick<ModuleMetadata, 'imports' | 'providers'>): DynamicModule {
    return { module: R26FoundationModule, imports, providers };
  }
}
