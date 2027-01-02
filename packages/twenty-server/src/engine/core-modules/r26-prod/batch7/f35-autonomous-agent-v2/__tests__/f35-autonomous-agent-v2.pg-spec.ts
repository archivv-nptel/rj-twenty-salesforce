import {
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
registerFeatureFixture();

import { R26F35AutonomousAgentV2Controller } from 'src/engine/core-modules/r26-prod/batch7/f35-autonomous-agent-v2/f35-autonomous-agent-v2.controller';
import {
  R26F35AutonomousAgentV2Service,
  validateAndCompileAgentPlan,
} from 'src/engine/core-modules/r26-prod/batch7/f35-autonomous-agent-v2/f35-autonomous-agent-v2.service';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const SIGNING_SECRET = 'r26-f35-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f35-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch7StateRepository(...featureStoreArgs());

  const authGuard = new R26ProdAuthGuard(
    envService,
    { findActiveByHash: async () => null },
    {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: (userId === 'viewer-1'
          ? ['viewer']
          : userId === 'operator-1'
            ? ['operator']
            : ['member']) as R26Role[],
        active: true,
      }),
    },
  );

  const service = new R26F35AutonomousAgentV2Service(
    featureGuard(),
    stateRepo,
    envService,
  );
  const controller = new R26F35AutonomousAgentV2Controller(authGuard, service);

  const issueBearer = (tenantId: string, actorId: string, roles: R26Role[]) =>
    signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles,
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      SIGNING_SECRET,
    );

  const cleanup = () => {
    process.env.R26_SIGNING_SECRET = prevSecret;
    process.env.R26_ENCRYPTION_KEY = prevEnc;
  };

  return { controller, issueBearer, cleanup };
}

describe('R26-F35 Self-Optimizing Autonomous Domain Agent v2', () => {
  it('compiles acyclic ReAct plan graphs and rejects cycles and token budget overflows', () => {
    const compiled = validateAndCompileAgentPlan({
      maxSteps: 10,
      maxTokenBudget: 10_000,
      steps: [
        { id: 's1', action: 'plan', dependsOn: [], estimatedTokens: 500 },
        {
          id: 's2',
          action: 'tool_call',
          toolName: 'crm_search',
          dependsOn: ['s1'],
          estimatedTokens: 1200,
        },
        {
          id: 's3',
          action: 'finalize',
          dependsOn: ['s2'],
          estimatedTokens: 400,
        },
      ],
    });
    expect(compiled.executionOrder).toEqual(['s1', 's2', 's3']);
    expect(compiled.spinupSlaMet).toBe(true);

    expect(() =>
      validateAndCompileAgentPlan({
        maxSteps: 10,
        maxTokenBudget: 10_000,
        steps: [
          { id: 'a', action: 'plan', dependsOn: ['b'], estimatedTokens: 100 },
          { id: 'b', action: 'verify', dependsOn: ['a'], estimatedTokens: 100 },
        ],
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateAndCompileAgentPlan({
        maxSteps: 10,
        maxTokenBudget: 500,
        steps: [
          { id: 'a', action: 'plan', dependsOn: [], estimatedTokens: 600 },
        ],
      }),
    ).toThrow(BadRequestException);
  });

  it('supports idempotent agent run CRUD, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        objective: 'Clean stale Q4 pipeline deals and flag renewal risks',
        domainProfile: 'pipeline-hygiene',
        maxSteps: 8,
        maxTokenBudget: 12_000,
        steps: [
          { id: 'step-1', action: 'plan', dependsOn: [], estimatedTokens: 600 },
          {
            id: 'step-2',
            action: 'tool_call',
            toolName: 'query_deals',
            dependsOn: ['step-1'],
            estimatedTokens: 1800,
          },
          {
            id: 'step-3',
            action: 'finalize',
            dependsOn: ['step-2'],
            estimatedTokens: 500,
          },
        ],
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f35-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.compiledPlan.executionOrder).toEqual([
        'step-1',
        'step-2',
        'step-3',
      ]);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f35-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        { expectedVersion: 1, executionState: 'OPTIMIZED', rewardScore: 0.94 },
      );
      expect(updated.record.version).toBe(2);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, executionState: 'HALTED' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.self_optimizing_autonomous_domain_agent_v2.v1',
      );
      expect(sse).toContain('OPTIMIZED');

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          created.record.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const deleted = await controller.remove(
        { headers: { authorization: `Bearer ${opTokenA}` } },
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usage = await controller.usage({
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(usage.totalUnits).toBe(4); // 3 steps on create + 1 on update; delete never refunds
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403 and returns SES-2 degraded fallback in read-only dry-run mode', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const memberToken = issueBearer('tenant-deg', 'member-1', ['member']);
      const viewerToken = issueBearer('tenant-deg', 'viewer-1', ['viewer']);
      const opToken = issueBearer('tenant-deg', 'operator-1', ['operator']);

      await expect(controller.list({ headers: {} })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${viewerToken}` } },
          'idem-f35-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f35-deg',
        {
          objective: 'Dry-run check',
          steps: [
            { id: 's1', action: 'plan', dependsOn: [], estimatedTokens: 200 },
          ],
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});

it('preserves omitted rewards and requires confirmation and tool budget before persisting a workflow',async()=>{
 const {controller,issueBearer,cleanup}=createTestHarness();
 const req={headers:{authorization:'Bearer '+issueBearer('tenant-a','operator-1',['operator'])}};
 const env=process.env;
 process.env={...env,R26_R38_AGENT_URL:'https://grant.example.test',R26_R03_AGENT_URL:'https://workflow.example.test',R26_R38_AGENT_TOKEN:'test',R26_R03_AGENT_TOKEN:'test'};
 let budget=1;
 const transport=jest.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
 const value=JSON.parse(String(init?.body)) as Record<string,unknown>;
 return Response.json(String(url).includes('grant.')?{...value,allowed:true,maxTokens:budget,grantId:'g1'}:{...value,persisted:true,workflowId:'w1'});
 });
 try{
 const run=await controller.create(req,'test-workflow',{objective:'Review pipeline',steps:[{id:'read',action:'tool_call',toolName:'query_deals',estimatedTokens:100}]});
 const id=run.record.id;
 await controller.update(req,id,{expectedVersion:1,rewardScore:0.5});
 const edited=await controller.update(req,id,{expectedVersion:2,rewardScore:null});
 expect(edited.record.payloadJson.rewardScore).toBe(0.5);
 const approval={expectedVersion:3,confirm:true,planDigestSha256:run.compiledPlan.planDigestSha256};
 await expect(controller.approve(req,id,{...approval,confirm:false})).rejects.toThrow(BadRequestException);
 await expect(controller.approve(req,id,approval)).rejects.toThrow(ForbiddenException);
 budget=100;
 const stored=await controller.approve(req,id,approval);
 expect(stored.payloadJson.workflow).toMatchObject({workflowId:'w1'});
 await expect(controller.approve(req,id,approval)).rejects.toThrow(ConflictException);
 }finally{transport.mockRestore();process.env=env;cleanup();}
});
