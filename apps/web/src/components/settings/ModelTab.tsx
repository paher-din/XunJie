import { useState } from 'react'
import { isOnDeviceModelBaseUrl, type ModelAttempt, type ModelConnection, type ModelProvider, type ModelCheckPolicy } from '@xunjie/contracts/model-connections'
import { ModelProviderCard, ModelProviderModelRow, ModelProviderLogo, SettingsEmptyState, SettingsStatus, Toggle, reasoningEffortLabels, ModelTestButton } from '@xunjie/ui/settings'
import { Icon } from '@xunjie/ui/icons'
import { useToastFeedback } from '@xunjie/ui/feedback'
import type { ModelTestRun } from './useModelConfigurationTests'
import { captureModelSettingsOrder, inIdOrder, type ModelSettingsOrder } from './modelOrdering'
import { useSupplierChecks, type TestSupplierConnection } from './useSupplierChecks'
import { SettingsSkeleton } from './SettingsSkeleton'
import { DelayedSkeleton } from '../SkeletonGate'

type SchoolModel = { kind: 'school'; connection: ModelConnection; policy: ModelCheckPolicy }
type ModelTestState = { disabled: boolean; reason: string }

export function isLocalProvider(provider: ModelProvider) {
  return provider.installedOnDevice === true || isOnDeviceModelBaseUrl(provider.baseUrl)
}

/** Formal model settings presentation. No legacy Session, settings store or model transport. */
export function ModelTab({ providers: allProviders, group = 'all', order, schoolModels: assignedModels = [], onSchoolCheck, attempts, loading, error, recoveryError, onRetry, readOnly = false,
  toggleState, onToggle, onNew, onEdit, onAddModel, onCheck, tests = {}, onStopTest, onConnectionTest, onRemove, active = true }: {
  providers: ModelProvider[]; attempts: ModelAttempt[]; loading: boolean; error: string
  group?: 'all' | 'cloud' | 'local'
  order?: ModelSettingsOrder
  recoveryError?: string
  onRetry?(): void | Promise<void>
  readOnly?: boolean
  schoolModels?: SchoolModel[]; onSchoolCheck?(choice: SchoolModel): void
  toggleState: Record<string, 'saving' | 'unknown'>; onToggle(provider: ModelProvider, connectionId?: string): void
  onNew(): void; onEdit(provider: ModelProvider): void; onAddModel(provider: ModelProvider): void; onCheck(connection: ModelConnection): void
  tests?: Record<string, ModelTestRun>; onStopTest?(connectionId: string): void
  onConnectionTest?: TestSupplierConnection
  onRemove?(provider: ModelProvider, trigger: HTMLButtonElement): void
  active?: boolean
}) {
  useToastFeedback(error)
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({})
  const [retrying, setRetrying] = useState(false)
  const local = group === 'local'
  const providers = group === 'all' ? allProviders : allProviders.filter(provider => isLocalProvider(provider) === local)
  const schoolModels = local ? [] : assignedModels
  const positions = order ?? captureModelSettingsOrder(providers)
  const hasConfiguration = providers.length > 0 || schoolModels.length > 0
  const retry = async () => {
    if (!onRetry || retrying) return
    setRetrying(true)
    try { await onRetry() } finally { setRetrying(false) }
  }
  const testState = (connection: ModelConnection, { allowed = true, credentialVisible = true } = {}): ModelTestState => {
    if (readOnly || loading) return { disabled: true, reason: '' }
    if (!allowed) return { disabled: true, reason: '学校未开放这个模型的测试。' }
    if (!connection.enabled) return { disabled: true, reason: '' }
    if (!connection.hasCredential) return { disabled: true, reason: credentialVisible ? '尚未保存 API Key；保存后才能测试。' : '' }
    if (connection.adapterState !== 'ready') return { disabled: true, reason: '' }
    if (attempts.some(attempt => attempt.connection.connectionId === connection.connectionId
      && (attempt.state === 'accepted' || !attempt.physicalRequestEnded)))
      return { disabled: true, reason: '' }
    return { disabled: false, reason: '' }
  }
  if (local && !hasConfiguration && !loading && !recoveryError) return null
  return <>
    <div className="st-section" aria-busy={loading || retrying || undefined}>
      <div className="product-model-settings-stack">
      {readOnly && <SettingsStatus tone="neutral" title="当前学习空间为只读" />}
      {loading && !hasConfiguration && <DelayedSkeleton label="正在读取模型配置"><SettingsSkeleton variant="models" label="正在读取模型配置" /></DelayedSkeleton>}
      {recoveryError && <SettingsStatus tone="error"
        title={hasConfiguration ? '模型配置可能不是最新' : '模型配置暂时无法读取'}
        description={recoveryError}
        action={onRetry && <button type="button" className="outline" disabled={loading || retrying}
          aria-busy={loading || retrying || undefined} onClick={() => void retry()}>
          {loading || retrying ? '正在重新读取…' : '重新读取配置'}
        </button>} />}
      {!loading && !recoveryError && !hasConfiguration ? <SettingsEmptyState icon={<Icon name="model" size={24} />}
        title={group === 'cloud' ? '还没有云端模型' : '还没有可用模型'}>
        <button type="button" className="primary product-provider-add-empty" disabled={readOnly} onClick={onNew}>添加供应商</button>
      </SettingsEmptyState> : hasConfiguration ? <>
        {!local && <button type="button" className="product-provider-add" disabled={readOnly || loading} onClick={onNew}>
          <span className="product-provider-add-icon"><Icon name="add" size={22} /></span>
          <span>添加供应商</span>
        </button>}
      {schoolModels.length > 0 && <ModelProviderCard name="学校" compact headingLevel={2} actions={null}>
        <div className="st-configured-models" aria-label="学校的模型">
          {schoolModels.map(choice => {
            const state = testState(choice.connection, { allowed: Boolean(onSchoolCheck) && choice.policy.checksAllowed })
            const run = tests[choice.connection.connectionId]
            return <ModelProviderModelRow key={choice.connection.connectionId} modelId={choice.connection.modelId}
              effort={choice.connection.reasoningEffort && choice.connection.reasoningEffort !== 'auto' ? reasoningEffortLabels[choice.connection.reasoningEffort] : undefined}
              actions={<ModelTestButton kind="model" iconOnly running={run?.status === 'running'} restart={run?.status === 'cancelled'}
                disabled={state.disabled} onTest={() => onSchoolCheck?.(choice)}
                onStop={onStopTest ? () => onStopTest(choice.connection.connectionId) : undefined} />}>
              {state.reason && <p className="detail st-model-test-reason">{state.reason}</p>}
              {choice.connection.adapterState !== 'ready' && <p className="detail">{connectionRouteProblem(choice.connection)}</p>}
            </ModelProviderModelRow>
          })}
        </div>
      </ModelProviderCard>}
      {inIdOrder(providers, positions.providers.map(provider => provider.id), provider => provider.providerId).map(provider => <ProviderCard key={provider.providerId} provider={provider}
        order={positions.models[provider.providerId] ?? []} expanded={Boolean(expandedProviders[provider.providerId])}
        onExpand={expanded => setExpandedProviders(previous => ({ ...previous, [provider.providerId]: expanded }))}
        readOnly={readOnly} loading={loading} toggleState={toggleState} onToggle={onToggle} onEdit={onEdit} onAddModel={onAddModel} onRemove={onRemove}
        active={active} onConnectionTest={onConnectionTest} tests={tests} onCheck={onCheck} onStopTest={onStopTest} testState={testState} />)}
      </> : null}
      </div>
    </div>
  </>
}

function ProviderCard({ provider, order, expanded, onExpand, readOnly, loading, toggleState, onToggle, onEdit, onAddModel, onRemove, active,
  onConnectionTest, tests, onCheck, onStopTest, testState }: {
  provider: ModelProvider; order: ModelSettingsOrder['models'][string]; expanded: boolean; onExpand(expanded: boolean): void
  readOnly: boolean
  loading: boolean; toggleState: Record<string, 'saving' | 'unknown'>; onToggle(provider: ModelProvider, connectionId?: string): void
  onEdit(provider: ModelProvider): void; onAddModel(provider: ModelProvider): void
  onRemove?: ((provider: ModelProvider, trigger: HTMLButtonElement) => void) | undefined
  active: boolean; onConnectionTest?: TestSupplierConnection
  tests: Record<string, ModelTestRun>; onCheck(connection: ModelConnection): void
  onStopTest?(connectionId: string): void
  testState(connection: ModelConnection, options?: { allowed?: boolean; credentialVisible?: boolean }): ModelTestState
}) {
  const onDevice = isLocalProvider(provider)
  const inactive = !provider.enabled
  const saving = toggleState[provider.providerId] === 'saving'
  const toggleUnknown = toggleState[provider.providerId] === 'unknown'
  const busy = readOnly || loading || toggleUnknown
  const models = inIdOrder(provider.models, order.map(model => model.id), model => model.connectionId)
  const visible = expanded ? models : models.slice(0, 4)
  return <ModelProviderCard name={provider.name} compact headingLevel={2} inactive={inactive} busy={busy || saving}
        logo={provider.presetId ? <ModelProviderLogo providerId={provider.presetId} /> : undefined}
        actions={<SavedProviderActions provider={provider} onDevice={onDevice} disabled={busy} onEdit={() => onEdit(provider)}
          onRemove={onRemove} onToggle={() => onToggle(provider)} onConnectionTest={onConnectionTest} active={active} />}
        footer={(!onDevice || models.length > 4 || toggleUnknown) && <>
          {toggleUnknown && <span className="st-provider-save-state" role="alert">开关结果未确认</span>}
          {!onDevice && <button type="button" className="st-provider-text-action" disabled={busy} onClick={() => onAddModel(provider)}><Icon name="add" size={14} />添加模型</button>}
          {models.length > 4 && <button type="button" className="st-provider-text-action" aria-expanded={expanded} onClick={() => onExpand(!expanded)}>{expanded ? '收起' : `全部（${models.length}）`}</button>}
          {toggleUnknown && <button type="button" className="st-provider-text-action" onClick={() => onToggle(provider)}>核对开关提交</button>}
        </>}>
        {!inactive && !provider.hasCredential && <p className="detail st-provider-note" role="status">
          {onDevice ? '本地模型缺少连接凭据，暂时无法测试模型。' : '尚未保存 API Key；连接测试和模型测试暂不可用。'}
        </p>}
        {visible.length > 0 && <div className="st-configured-models" aria-label={`${provider.name}的模型`}>
        {visible.map(connection => {
          const state = inactive ? { disabled: true, reason: '' } : testState(connection, { credentialVisible: provider.hasCredential })
          const run = tests[connection.connectionId]
          return <ModelProviderModelRow key={connection.connectionId} modelId={connection.modelId}
            effort={connection.reasoningEffort && connection.reasoningEffort !== 'auto' ? reasoningEffortLabels[connection.reasoningEffort] : undefined}
            actions={<><ModelTestButton kind="model" iconOnly running={run?.status === 'running'} restart={run?.status === 'cancelled'}
            disabled={state.disabled} onTest={() => onCheck(connection)}
            onStop={onStopTest ? () => onStopTest(connection.connectionId) : undefined} />
            <Toggle checked={connection.modelEnabled ?? connection.enabled} label={`启用模型 ${connection.modelId}`} disabled={inactive || busy}
              onChange={() => onToggle(provider, connection.connectionId)} /></>}>
            {state.reason && <p className="detail st-model-test-reason">{state.reason}</p>}
            {connection.adapterState !== 'ready' && <p className="detail">{connectionRouteProblem(connection)}</p>}
          </ModelProviderModelRow>
        })}</div>}
      </ModelProviderCard>
}

function connectionRouteProblem(connection: ModelConnection) {
  return connection.capabilities.text === 'unsupported'
    ? '该目标路线不支持所选协议' : '当前协议、地址或型号组合不可用，请核对配置'
}

function SavedProviderActions({ provider, onDevice, disabled, onEdit, onRemove, onToggle, onConnectionTest, active }: {
  provider: ModelProvider; onDevice: boolean; disabled: boolean; onEdit(): void; onToggle(): void
  onRemove?: ((provider: ModelProvider, trigger: HTMLButtonElement) => void) | undefined
  onConnectionTest?: TestSupplierConnection; active: boolean
}) {
  const deleteLabel = provider.installedOnDevice ? '删除本地模型' : onDevice ? '删除模型连接' : '删除供应商'
  return <>
    {(!onDevice || onRemove) && <div className="st-provider-manage-actions">
      {!onDevice && <button type="button" className="st-provider-text-action" disabled={disabled} onClick={onEdit}>编辑</button>}
      {onRemove && <button type="button" className="st-provider-text-action st-provider-delete" disabled={disabled}
        aria-label={`${deleteLabel} ${provider.name}`} title={deleteLabel} onClick={event => onRemove(provider, event.currentTarget)}>
        <Icon name="trash-bin-trash" size={16} tone="neutral" />
      </button>}
    </div>}
    {!onDevice && onConnectionTest && <ProviderConnectionTest provider={provider} test={onConnectionTest} active={active} disabled={disabled || !provider.hasCredential} />}
    <Toggle checked={provider.enabled} label={`启用供应商 ${provider.name}`} disabled={disabled} onChange={onToggle} />
  </>
}

function ProviderConnectionTest({ provider, test, active, disabled }: {
  provider: ModelProvider; test: TestSupplierConnection; active: boolean; disabled: boolean
}) {
  const saved = provider.models.find(model => model.hasCredential) ?? provider.credentialConnection
  const supplier = useSupplierChecks({ presetId: provider.presetId ?? 'custom',
    ...(provider.variantId ? { variantId: provider.variantId } : {}), baseUrl: provider.baseUrl, protocol: provider.protocol,
    credential: { action: 'keep' }, ...(saved ? { savedCredential: { connectionId: saved.connectionId, version: saved.version } } : {}) },
  test, undefined, { notificationLabel: provider.name, active })
  return <ModelTestButton kind="connection" iconOnly running={supplier.connection?.status === 'running'}
    disabled={disabled} onTest={() => void supplier.runConnection()} onStop={supplier.stopConnection} />
}
