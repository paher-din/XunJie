// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComponentPreparationDiagnosticsSummary } from '@xunjie/contracts/teacher-component-library'
import type { SessionSubject } from '../product/agent-sessions'
import { ComponentPreparationDiagnostics } from './ComponentPreparationDiagnostics'
import { TeacherComponentLibraryClient } from './teacher-component-library'

const subject: SessionSubject = {
  identity: {
    environmentId: '00000000-0000-4000-8000-000000000001',
    spaceId: '00000000-0000-4000-8000-000000000002',
    principalId: '00000000-0000-4000-8000-000000000003',
    kind: 'school',
    name: '测试教师',
  },
  spaceKey: 'school:demo',
  namespace: 'test-ns',
}

const componentId = '11111111-1111-4111-8111-111111111111'

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0))
}

function makeSummary(overrides: Partial<ComponentPreparationDiagnosticsSummary> = {}): ComponentPreparationDiagnosticsSummary {
  return {
    componentId,
    version: 2,
    definitionDigest: 'a'.repeat(64),
    capabilityLevel: 'C4',
    executionKind: 'native-session',
    totalReports: 3,
    classroomReports: 2,
    previewReports: 1,
    statusCounts: {
      unprepared: 0,
      preparing: 0,
      'permission-required': 0,
      repairable: 0,
      'unsupported-device': 1,
      'self-test-failed': 0,
      ready: 1,
    },
    byPlatform: [
      {
        platform: 'macos-arm64',
        browser: 'safari',
        total: 1,
        ready: 0,
        nonReady: 1,
        medianDurationMs: 42,
        cacheHitRate: 0,
      },
      {
        platform: 'windows-x64',
        browser: 'chrome',
        total: 1,
        ready: 1,
        nonReady: 0,
        medianDurationMs: 115,
        cacheHitRate: 1,
      },
    ],
    failureHotspots: [
      {
        stage: 'detect',
        reason: 'device-feature-missing',
        count: 1,
        platforms: ['macos-arm64/safari'],
        sampleNote: '缺少本地沙箱执行特性',
      },
    ],
    recentReports: [
      {
        platform: 'linux-x64',
        browser: 'chrome',
        browserVersion: '132',
        hostVersion: '1.0.0',
        status: 'ready',
        reason: 'none',
        stage: 'activate',
        durationMs: 90,
        cacheHit: false,
        preview: true,
      },
    ],
    deploymentTargets: [
      {
        courseId: '22222222-2222-4222-8222-222222222222',
        taskId: '33333333-3333-4333-8333-333333333333',
        releaseId: '44444444-4444-4444-8444-444444444444',
        planDigest: 'b'.repeat(64),
        preparedAt: '2026-12-08T00:00:00.000Z',
        state: 'blocked',
        targets: [
          {
            componentKey: 'acc',
            operationId: 'step',
            target: 'student-runtime',
            state: 'ready',
            detail: '学生本机运行时就绪',
          },
          {
            componentKey: 'acc',
            operationId: 'step',
            target: 'school-runtime',
            state: 'unavailable',
            detail: '学校执行节点尚未配置隔离沙箱',
          },
        ],
      },
    ],
    targetSummary: [
      { target: 'student-runtime', ready: 1, unavailable: 0 },
      { target: 'school-runtime', ready: 0, unavailable: 1 },
    ],
    advisoryNote: '跨机诊断仅汇总历史设备观察与课程部署检查，不构成任何新设备的就绪凭据，也不授予安装、执行或课堂准入资格。',
    ...overrides,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it('shows publish guidance when component has no published version', async () => {
  const client = new TeacherComponentLibraryClient(subject)
  const requestSpy = vi.spyOn(client, 'request').mockResolvedValue({})

  await act(async () => {
    root.render(<ComponentPreparationDiagnostics client={client} componentId={componentId} version={null} />)
    await settle()
  })

  expect(container.textContent).toContain('发布至少一个组件版本后')
  expect(requestSpy).not.toHaveBeenCalled()
})

it('loads and renders separated classroom/preview counts, platform breakdown, hotspots, C4 targets, and advisory disclaimer when opened', async () => {
  const client = new TeacherComponentLibraryClient(subject)
  const requestSpy = vi.spyOn(client, 'request').mockResolvedValue(makeSummary())

  await act(async () => {
    root.render(<ComponentPreparationDiagnostics client={client} componentId={componentId} version={2} />)
    await settle()
  })

  expect(requestSpy).not.toHaveBeenCalled()
  const details = container.querySelector('details')!
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
    await settle()
  })

  expect(requestSpy).toHaveBeenCalledTimes(1)
  expect(requestSpy).toHaveBeenCalledWith({
    action: 'readPreparationDiagnostics',
    componentId,
    version: 2,
  })
  const text = container.textContent ?? ''
  expect(text).toContain('课堂实测 2')
  expect(text).toContain('预览探测 1')
  expect(text).toContain('macos-arm64 · safari')
  expect(text).toContain('detect · device-feature-missing')
  expect(text).toContain('缺少本地沙箱执行特性')
  expect(text).toContain('学生本机运行时：就绪 1 / 不可用 0')
  expect(text).toContain('学校受控运行时：就绪 0 / 不可用 1')
  expect(text).toContain('不构成任何新设备的就绪凭据')

  const refreshBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('刷新跨机诊断'))!
  await act(async () => {
    refreshBtn.click()
    await settle()
  })
  expect(requestSpy).toHaveBeenCalledTimes(2)
})
