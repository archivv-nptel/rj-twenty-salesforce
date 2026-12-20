import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F24_EVENT_TYPE,
  type CreatePdfReportExportInput,
  type F24BrandingInput,
  type F24ReportSectionInput,
  type UpdatePdfReportExportInput,
} from 'src/engine/core-modules/r26-prod/batch5/f24-pdf-report-export/f24-pdf-report-export.schema';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F24' as const;
const PDF_A_CONFORMANCE = 'PDF/A-2b' as const;
const PDF_COLOR_PROFILE = 'sRGB' as const;
const DEFAULT_SLA_BUDGET_MS = 900;

export type PdfAEmbeddedFont = {
  family: string;
  weights: number[];
  subset: boolean;
  encoding: 'Identity-H';
};

export type PdfADescriptor = {
  conformance: typeof PDF_A_CONFORMANCE;
  colorProfile: typeof PDF_COLOR_PROFILE;
  pdfVersion: '1.7';
  taggedPdf: true;
  embeddedFonts: PdfAEmbeddedFont[];
  pageSize: 'A4' | 'LETTER';
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  estimatedPages: number;
  maxPages: number;
  htmlByteLength: number;
};

export type CompiledBrandedReportDocument = {
  ast: Record<string, unknown>;
  html: string;
  astDigestSha256: string;
  pdfManifestSha256: string;
  pdfADescriptor: PdfADescriptor;
  estimatedPages: number;
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeLogoUrl(rawUrl?: string): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return escapeHtml(trimmed);
  }
  return null;
}

function sanitizeFontFamily(rawFont: string): string {
  const cleaned = rawFont.replace(/[^a-zA-Z0-9\s-]/g, '').trim();
  return cleaned || 'Inter';
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const sortedEntries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, canonicalizeValue(v)] as const);
    return Object.fromEntries(sortedEntries);
  }
  return value;
}

function sha256Hex(serialized: string): string {
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

function getUsablePageHeightPx(
  pageSize: 'A4' | 'LETTER',
  orientation: 'PORTRAIT' | 'LANDSCAPE',
): number {
  const baseWidth = pageSize === 'A4' ? 794 : 816;
  const baseHeight = pageSize === 'A4' ? 1123 : 1056;
  const rawHeight = orientation === 'PORTRAIT' ? baseHeight : baseWidth;
  return rawHeight - 160;
}

function estimateSectionHeightPx(section: F24ReportSectionInput): number {
  if (typeof section.estimatedHeightPx === 'number') {
    return section.estimatedHeightPx;
  }
  const headingPx = 48;
  const lines = Math.max(1, Math.ceil(section.body.length / 90));
  const bodyPx = lines * 22;
  const rowCount = section.tableRows?.length ?? 0;
  const tablePx = rowCount > 0 ? 40 + rowCount * 30 : 0;
  return headingPx + bodyPx + tablePx + 24;
}

function renderSectionHtml(section: F24ReportSectionInput): string {
  const heading = escapeHtml(section.heading);
  const body = escapeHtml(section.body);
  const idAttr = escapeHtml(section.id);

  let tableHtml = '';
  if (section.tableRows && section.tableRows.length > 0) {
    const columns = Array.from(
      new Set(section.tableRows.flatMap((row) => Object.keys(row))),
    ).sort((a, b) => a.localeCompare(b));

    const headerCells = columns
      .map((col) => `<th>${escapeHtml(col)}</th>`)
      .join('');
    const bodyRows = section.tableRows
      .map((row) => {
        const cells = columns
          .map((col) => {
            const cellValue = row[col];
            const rendered =
              cellValue === null || cellValue === undefined
                ? ''
                : String(cellValue);
            return `<td>${escapeHtml(rendered)}</td>`;
          })
          .join('');
        return `<tr>${cells}</tr>`;
      })
      .join('');
    tableHtml = `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  }

  return `<section data-section-id="${idAttr}"><h2>${heading}</h2><p>${body}</p>${tableHtml}</section>`;
}

export function compileBrandedReportDocument(
  input: CreatePdfReportExportInput,
): CompiledBrandedReportDocument {
  const usablePageHeight = getUsablePageHeightPx(
    input.pageSize,
    input.orientation,
  );
  const totalHeightPx =
    120 +
    input.sections.reduce(
      (sum, section) => sum + estimateSectionHeightPx(section),
      0,
    );
  const estimatedPages = Math.max(
    1,
    Math.ceil(totalHeightPx / usablePageHeight),
  );

  if (estimatedPages > input.maxPages) {
    throw new BadRequestException({
      code: 'PAGE_BUDGET_EXCEEDED',
      message: `Estimated report length (${estimatedPages} pages) exceeds maxPages budget (${input.maxPages})`,
      estimatedPages,
      maxPages: input.maxPages,
    });
  }

  const fontFamily = sanitizeFontFamily(input.branding.fontFamily);
  const safeLogoUrl = sanitizeLogoUrl(input.branding.logoUrl);

  const canonicalAst = canonicalizeValue({
    templateId: input.templateId,
    reportTitle: input.reportTitle,
    locale: input.locale,
    pageSize: input.pageSize,
    orientation: input.orientation,
    maxPages: input.maxPages,
    branding: {
      organizationName: input.branding.organizationName,
      theme: input.branding.theme,
      primaryColorHex: input.branding.primaryColorHex,
      accentColorHex: input.branding.accentColorHex,
      logoUrl: input.branding.logoUrl ?? null,
      footerText: input.branding.footerText ?? null,
      fontFamily,
    },
    sections: input.sections,
    metadata: input.metadata ?? {},
  }) as Record<string, unknown>;

  const astDigestSha256 = sha256Hex(JSON.stringify(canonicalAst));

  const titleEscaped = escapeHtml(input.reportTitle);
  const orgEscaped = escapeHtml(input.branding.organizationName);
  const footerEscaped = input.branding.footerText
    ? escapeHtml(input.branding.footerText)
    : '';
  const logoHtml = safeLogoUrl
    ? `<img src="${safeLogoUrl}" alt="${orgEscaped}" class="brand-logo" />`
    : '';
  const sectionsHtml = input.sections
    .map((section) => renderSectionHtml(section))
    .join('');

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(input.locale)}">`,
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${titleEscaped}</title>`,
    `<meta name="pdf-conformance" content="${PDF_A_CONFORMANCE}" />`,
    `<meta name="color-profile" content="${PDF_COLOR_PROFILE}" />`,
    `<meta name="ast-digest" content="${astDigestSha256}" />`,
    `<style>:root{--primary:${input.branding.primaryColorHex};--accent:${input.branding.accentColorHex};}body{font-family:'${fontFamily}',sans-serif;margin:0;padding:24px;}header{border-bottom:2px solid var(--primary);padding-bottom:12px;margin-bottom:20px;}h1{color:var(--primary);margin:0;}h2{color:var(--accent);}table{width:100%;border-collapse:collapse;margin-top:12px;}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;}footer{margin-top:24px;font-size:12px;color:#475569;}</style>`,
    '</head>',
    '<body>',
    `<header>${logoHtml}<div class="org">${orgEscaped}</div><h1>${titleEscaped}</h1></header>`,
    `<main>${sectionsHtml}</main>`,
    `<footer>${footerEscaped}</footer>`,
    '</body>',
    '</html>',
  ].join('');

  const embeddedFonts: PdfAEmbeddedFont[] = [
    {
      family: fontFamily,
      weights: [400, 600, 700],
      subset: true,
      encoding: 'Identity-H',
    },
  ];

  const pdfADescriptor: PdfADescriptor = {
    conformance: PDF_A_CONFORMANCE,
    colorProfile: PDF_COLOR_PROFILE,
    pdfVersion: '1.7',
    taggedPdf: true,
    embeddedFonts,
    pageSize: input.pageSize,
    orientation: input.orientation,
    estimatedPages,
    maxPages: input.maxPages,
    htmlByteLength: Buffer.byteLength(html, 'utf8'),
  };

  const pdfManifestSha256 = sha256Hex(
    JSON.stringify(
      canonicalizeValue({
        astDigestSha256,
        pdfADescriptor,
      }),
    ),
  );

  return {
    ast: canonicalAst,
    html,
    astDigestSha256,
    pdfManifestSha256,
    pdfADescriptor,
    estimatedPages,
  };
}

@Injectable()
export class R26F24PdfReportExportService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch5StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  private getSigningSecret(): string {
    try {
      return this.envService.getValidatedConfig().signingSecret;
    } catch {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNCONFIGURED',
        message:
          'Validated signing secret is required for R26-F24 report manifest signing',
      });
    }
  }

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createReportExport(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePdfReportExportInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    const compiled = compileBrandedReportDocument(input);
    const signingSecret = this.getSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const manifestSignatureHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.templateId}:${compiled.pdfManifestSha256}`,
    );

    const renderLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaBudgetMs = input.slaBudgetMs ?? DEFAULT_SLA_BUDGET_MS;
    const slaMet = renderLatencyMs <= slaBudgetMs;

    const payloadJson: Record<string, unknown> = {
      reportTitle: input.reportTitle,
      templateId: input.templateId,
      locale: input.locale,
      pageSize: input.pageSize,
      orientation: input.orientation,
      maxPages: input.maxPages,
      branding: input.branding,
      sections: input.sections,
      metadata: input.metadata ?? {},
      exportStage: 'COMPILED',
      astDigestSha256: compiled.astDigestSha256,
      pdfManifestSha256: compiled.pdfManifestSha256,
      manifestSignatureHmac,
      pdfADescriptor: compiled.pdfADescriptor,
      renderedHtml: compiled.html,
      estimatedPages: compiled.estimatedPages,
      renderLatencyMs,
      slaBudgetMs,
      slaMet,
      degradedFallbackUsed: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_REPORT_COMPILED' : 'REPORT_COMPILED',
        unitsConsumed: Math.max(1, compiled.estimatedPages),
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F24_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f24`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        templateId: input.templateId,
        conformance: PDF_A_CONFORMANCE,
        astDigestSha256: compiled.astDigestSha256,
        pdfManifestSha256: compiled.pdfManifestSha256,
        estimatedPages: compiled.estimatedPages,
        slaMet,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      astDigestSha256: compiled.astDigestSha256,
      pdfManifestSha256: compiled.pdfManifestSha256,
      pdfADescriptor: compiled.pdfADescriptor,
      renderedHtml: compiled.html,
      renderLatencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'Report compiled via deterministic local PDF/A-2b serializer fallback',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listReportExports(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getReportExportById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateReportExport(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePdfReportExportInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} report export ${id} not found for tenant`,
      });
    }

    const basePayload = existing.payloadJson ?? {};
    const signingSecret = this.getSigningSecret();

    const mergedBranding = {
      ...(basePayload.branding as F24BrandingInput),
      ...input.branding,
    };
    const mergedSections =
      input.sections ?? (basePayload.sections as F24ReportSectionInput[]);
    const mergedTitle =
      input.reportTitle ?? String(basePayload.reportTitle ?? 'Untitled Report');
    const mergedMaxPages =
      input.maxPages ??
      (typeof basePayload.maxPages === 'number' ? basePayload.maxPages : 20);
    const mergedTemplateId = String(
      basePayload.templateId ?? 'executive-summary-v1',
    );
    const mergedLocale = String(basePayload.locale ?? 'en-US');
    const mergedPageSize = (basePayload.pageSize as 'A4' | 'LETTER') ?? 'A4';
    const mergedOrientation =
      (basePayload.orientation as 'PORTRAIT' | 'LANDSCAPE') ?? 'PORTRAIT';
    const mergedSlaBudgetMs =
      typeof basePayload.slaBudgetMs === 'number'
        ? basePayload.slaBudgetMs
        : DEFAULT_SLA_BUDGET_MS;

    const compiled = compileBrandedReportDocument({
      reportTitle: mergedTitle,
      templateId: mergedTemplateId,
      locale: mergedLocale,
      pageSize: mergedPageSize,
      orientation: mergedOrientation,
      maxPages: mergedMaxPages,
      branding: mergedBranding,
      sections: mergedSections,
      metadata: (basePayload.metadata as Record<string, unknown>) ?? {},
      slaBudgetMs: mergedSlaBudgetMs,
    });

    const renderLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const nextStage =
      input.exportStage ?? String(basePayload.exportStage ?? 'COMPILED');
    const nextPayload: Record<string, unknown> = {
      ...basePayload,
      reportTitle: mergedTitle,
      maxPages: mergedMaxPages,
      branding: mergedBranding,
      sections: mergedSections,
      exportStage: nextStage,
      astDigestSha256: compiled.astDigestSha256,
      pdfManifestSha256: compiled.pdfManifestSha256,
      manifestSignatureHmac: computeHmacSha256(
        signingSecret,
        `${tenantId}:${mergedTemplateId}:${compiled.pdfManifestSha256}`,
      ),
      pdfADescriptor: compiled.pdfADescriptor,
      renderedHtml: compiled.html,
      estimatedPages: compiled.estimatedPages,
      renderLatencyMs,
      slaMet: renderLatencyMs <= mergedSlaBudgetMs,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: nextPayload,
      stage: nextStage === 'PUBLISHED' ? 'REPORT_PUBLISHED' : 'REPORT_UPDATED',
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      astDigestSha256: compiled.astDigestSha256,
      pdfManifestSha256: compiled.pdfManifestSha256,
      pdfADescriptor: compiled.pdfADescriptor,
    };
  }

  public async deleteReportExport(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      return null;
    }
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        event: 'checkpoint',
        id: String(cp.sequenceNo),
        data: {
          feature: FEATURE_CODE,
          resourceId: id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
