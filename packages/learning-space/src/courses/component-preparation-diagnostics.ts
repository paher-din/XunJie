import {
  manifestAlgorithm,
  manifestSession,
  preparationStatuses,
  runtimeAdapter,
  type ComponentAnyManifest,
  type ComponentPreparationReport,
  type PreparationReasonCode,
  type PreparationStage,
} from '@xunjie/contracts/components';
import type { CourseDeployment } from '@xunjie/contracts/courses';
import type { ExecutionTarget } from '@xunjie/contracts/execution';
import {
  componentPreparationDiagnosticsSummarySchema,
  type ComponentPreparationDiagnosticsSummary,
  type TeacherComponentCapabilityLevel,
} from '@xunjie/contracts/teacher-component-library';

export const PREPARATION_DIAGNOSTICS_ADVISORY_NOTE =
  '跨机诊断仅汇总历史设备观察与课程部署检查，不构成任何新设备的就绪凭据，也不授予安装、执行或课堂准入资格。';

export type ComponentExecutionKind = 'none' | 'wasm-algorithm' | 'browser-runtime' | 'native-session';

/** Derive high-level execution kind consistently across formatVersion 1–4 manifests. */
export function manifestExecutionKind(manifest: ComponentAnyManifest): ComponentExecutionKind {
  if (manifest.formatVersion === 4) {
    return manifest.execution?.kind ?? 'none';
  }
  if (manifestSession(manifest)) return 'native-session';
  if (runtimeAdapter(manifest)) return 'browser-runtime';
  if (manifestAlgorithm(manifest)) return 'wasm-algorithm';
  return 'none';
}

function emptyStatusCounts(): ComponentPreparationDiagnosticsSummary['statusCounts'] {
  const counts = Object.fromEntries(preparationStatuses.map(status => [status, 0]));
  return counts as ComponentPreparationDiagnosticsSummary['statusCounts'];
}

function medianRounded(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * Aggregate per-device ComponentPreparationReport rows and C3/C4 CourseDeployment targets into
 * a non-credential cross-machine diagnostics summary. Classroom metrics (`statusCounts`,
 * `byPlatform`, `failureHotspots`) isolate `preview === false` observations so teacher preview
 * probes never skew classroom readiness figures, while `recentReports` retains `preview` flags.
 */
export function aggregateComponentPreparationReports(input: {
  componentId: string;
  version: number;
  definitionDigest: string;
  capabilityLevel: TeacherComponentCapabilityLevel;
  executionKind: ComponentExecutionKind;
  reports: readonly ComponentPreparationReport[];
  deployments?: readonly CourseDeployment[];
}): ComponentPreparationDiagnosticsSummary {
  const matching = input.reports.filter(
    report => report.componentId === input.componentId && report.version === input.version,
  );
  const classroom = matching.filter(report => !report.preview);
  const previewCount = matching.length - classroom.length;

  const statusCounts = emptyStatusCounts();
  const platformBuckets = new Map<string, {
    platform: string;
    browser: string;
    total: number;
    ready: number;
    cacheHits: number;
    durations: number[];
  }>();
  const hotspotBuckets = new Map<string, {
    stage: PreparationStage;
    reason: PreparationReasonCode;
    count: number;
    platforms: Set<string>;
    sampleNote?: string;
  }>();

  for (const report of classroom) {
    statusCounts[report.status] += 1;
    const platKey = `${report.device.platform}\u0000${report.device.browser}`;
    let plat = platformBuckets.get(platKey);
    if (!plat) {
      plat = {
        platform: report.device.platform,
        browser: report.device.browser,
        total: 0,
        ready: 0,
        cacheHits: 0,
        durations: [],
      };
      platformBuckets.set(platKey, plat);
    }
    plat.total += 1;
    if (report.status === 'ready') plat.ready += 1;
    if (report.cacheHit) plat.cacheHits += 1;
    plat.durations.push(report.durationMs);

    if (report.status !== 'ready') {
      const hotKey = `${report.stage}\u0000${report.reason}`;
      let hotspot = hotspotBuckets.get(hotKey);
      if (!hotspot) {
        hotspot = {
          stage: report.stage,
          reason: report.reason,
          count: 0,
          platforms: new Set<string>(),
        };
        hotspotBuckets.set(hotKey, hotspot);
      }
      hotspot.count += 1;
      hotspot.platforms.add(`${report.device.platform}/${report.device.browser}`);
      if (!hotspot.sampleNote && report.memoryNote?.trim()) {
        hotspot.sampleNote = report.memoryNote.trim();
      }
    }
  }

  const byPlatform = [...platformBuckets.values()]
    .map(entry => ({
      platform: entry.platform,
      browser: entry.browser,
      total: entry.total,
      ready: entry.ready,
      nonReady: entry.total - entry.ready,
      medianDurationMs: medianRounded(entry.durations),
      cacheHitRate: entry.total > 0 ? Number((entry.cacheHits / entry.total).toFixed(4)) : 0,
    }))
    .sort((a, b) => (b.nonReady - a.nonReady) || (b.total - a.total) || a.platform.localeCompare(b.platform) || a.browser.localeCompare(b.browser))
    .slice(0, 50);

  const failureHotspots = [...hotspotBuckets.values()]
    .map(entry => ({
      stage: entry.stage,
      reason: entry.reason,
      count: entry.count,
      platforms: [...entry.platforms].sort().slice(0, 20),
      ...(entry.sampleNote ? { sampleNote: entry.sampleNote } : {}),
    }))
    .sort((a, b) => (b.count - a.count) || a.stage.localeCompare(b.stage) || a.reason.localeCompare(b.reason))
    .slice(0, 30);

  const recentReports = matching.slice(0, 20).map(report => ({
    platform: report.device.platform,
    browser: report.device.browser,
    browserVersion: report.device.browserVersion,
    hostVersion: report.hostVersion,
    status: report.status,
    reason: report.reason,
    stage: report.stage,
    durationMs: report.durationMs,
    cacheHit: report.cacheHit,
    preview: report.preview,
    ...(report.memoryNote ? { memoryNote: report.memoryNote } : {}),
  }));

  const targetOrder: readonly ExecutionTarget[] = ['student-browser', 'student-runtime', 'school-runtime'];
  const targetTotals = new Map<ExecutionTarget, { ready: number; unavailable: number }>();

  const deploymentTargets = (input.deployments ?? [])
    .filter(dep => dep.plan.components.some(component => component.definitionDigest === input.definitionDigest))
    .slice(0, 20)
    .map(dep => {
      const matchingKeys = new Set(
        dep.plan.components
          .filter(component => component.definitionDigest === input.definitionDigest)
          .map(component => component.key),
      );
      const componentTargets = dep.targets
        .filter(item => matchingKeys.has(item.componentKey))
        .slice(0, 32)
        .map(item => {
          const bucket = targetTotals.get(item.target) ?? { ready: 0, unavailable: 0 };
          if (item.state === 'ready') bucket.ready += 1;
          else bucket.unavailable += 1;
          targetTotals.set(item.target, bucket);
          return {
            componentKey: item.componentKey,
            operationId: item.operationId,
            target: item.target,
            state: item.state,
            detail: item.detail,
          };
        });
      return {
        courseId: dep.courseId,
        taskId: dep.taskId,
        releaseId: dep.releaseId,
        planDigest: dep.planDigest,
        preparedAt: dep.preparedAt,
        state: dep.state,
        targets: componentTargets,
      };
    });

  const targetSummary = targetOrder
    .filter(target => targetTotals.has(target))
    .map(target => ({
      target,
      ready: targetTotals.get(target)!.ready,
      unavailable: targetTotals.get(target)!.unavailable,
    }));

  return componentPreparationDiagnosticsSummarySchema.parse({
    componentId: input.componentId,
    version: input.version,
    definitionDigest: input.definitionDigest,
    capabilityLevel: input.capabilityLevel,
    executionKind: input.executionKind,
    totalReports: matching.length,
    classroomReports: classroom.length,
    previewReports: previewCount,
    statusCounts,
    byPlatform,
    failureHotspots,
    recentReports,
    deploymentTargets,
    targetSummary,
    advisoryNote: PREPARATION_DIAGNOSTICS_ADVISORY_NOTE,
  });
}
