import { useEffect, useRef, useState } from 'react'
import { Button } from '../foundation/Button'
import { ProgressBar } from '../foundation/ProgressBar'
import { Icon } from '../icons'
import { Section } from './controls'
import { SettingsStatus } from './SettingsStatus'
import { ModelFolderPicker, type BrowseModelFolder } from './ModelFolderPicker'
import './on-device-model-settings.css'

export type OnDeviceModelSettingsState =
  | { status: 'closed' | 'loading' | 'error' }
  | { status: 'unsupported'; message?: string }
  | { status: 'detected'; device: { cpu: string; graphics: readonly string[]; memory: string; freeMemory: string; freeDisk: string; checkedAt?: string };
      activeModel?: { name: string; backend: string; ready: boolean; contextWindow: number; maxOutputTokens: number; selected?: boolean };
      location?: string;
      recommendation: { model: string; backend: string; reason?: string; download: string; space: string; shortfall?: string; locationUnavailable?: boolean } | null }

export type OnDeviceModelInstallState =
  | { status: 'idle' }
  | { status: 'downloading'; percent: number; downloaded: string; total: string; stage?: string }
  | { status: 'paused'; percent: number; downloaded: string; total: string }
  | { status: 'verifying'; stage?: string }
  | { status: 'installed'; detail?: string }
  | { status: 'removing'; message?: string | undefined }
  | { status: 'retained' }
  | { status: 'error'; message: string }

/** The caller supplies the device snapshot and owns the detection and install lifecycles. */
export function OnDeviceModelSettings({
  state,
  install,
  onConfigure,
  onInstall,
  onPauseInstall,
  onResumeInstall,
  onCancelInstall,
  onRetryRemoval,
  onRemoveRetainedFiles,
  onSelect,
  onBrowseFolder,
  onChooseFolder,
  showHeading = true,
}: {
  state: OnDeviceModelSettingsState
  install?: OnDeviceModelInstallState
  onConfigure(): void
  onClose?(): void
  onInstall?(): void
  onPauseInstall?(): void
  onResumeInstall?(): void
  onCancelInstall?(): void
  onRetryRemoval?(): void
  onRemoveRetainedFiles?(): void
  onSelect?(): void
  onBrowseFolder?: BrowseModelFolder
  onChooseFolder?(path: string): Promise<boolean>
  showHeading?: boolean
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const redetectRef = useRef<HTMLButtonElement>(null)
  const locationButton = useRef<HTMLButtonElement>(null)
  const [editingLocation, setEditingLocation] = useState(false)
  const refocusAfterCheck = useRef(false)
  const currentInstall: OnDeviceModelInstallState = install ?? { status: 'idle' }
  const installBusy = currentInstall.status === 'downloading' || currentInstall.status === 'verifying' || currentInstall.status === 'removing' && !currentInstall.message

  useEffect(() => {
    if (!refocusAfterCheck.current) return
    if (state.status === 'detected' || state.status === 'error') {
      refocusAfterCheck.current = false
      redetectRef.current?.focus()
    } else if (state.status === 'unsupported') {
      refocusAfterCheck.current = false
      cardRef.current?.focus()
    }
  }, [state.status])

  function configure() {
    refocusAfterCheck.current = true
    cardRef.current?.focus()
    onConfigure()
  }

  function recheck() {
    refocusAfterCheck.current = true
    cardRef.current?.focus()
    onConfigure()
  }

  const card = (
    <div ref={cardRef} tabIndex={-1} className="st-on-device" data-status={state.status}>
      <div className="st-on-device-body">
        <div className="st-on-device-head">
          <span className={state.status === 'error' ? 'st-on-device-icon is-error' : state.status === 'unsupported' ? 'st-on-device-icon is-unsupported' : 'st-on-device-icon'}>
            <Icon name={state.status === 'error' ? 'danger-triangle' : state.status === 'unsupported' ? 'info-circle' : 'laptop'} size={20} tone="neutral" />
          </span>

          <div
            className="st-on-device-copy"
            role={state.status === 'error' ? 'alert' : state.status === 'loading' || state.status === 'unsupported' ? 'status' : undefined}
            aria-live={state.status === 'loading' ? 'polite' : undefined}
            aria-busy={state.status === 'loading' || undefined}
          >
            {state.status === 'closed' && (
              <>
                <h3>在这台电脑上运行模型</h3>
                <p>检测这台电脑，查看实测推荐和安装所需空间。</p>
              </>
            )}
            {state.status === 'loading' && (
              <>
                <h3 className="st-on-device-loading-title">正在检测这台电脑</h3>
                <p>读取处理器、内存、显卡和安装盘空间。</p>
              </>
            )}
            {state.status === 'error' && (
              <>
                <h3>暂时无法读取设备信息</h3>
                <p>请重新检测，确认这台电脑适合运行哪个模型。</p>
              </>
            )}
            {state.status === 'unsupported' && (
              <>
                <h3>暂不支持本地模型</h3>
                <p>{state.message ?? '当前设备暂不支持配置本地模型，目前仅支持 Windows x64 电脑。请切换至「云端模型」管理云端连接。'}</p>
              </>
            )}
            {state.status === 'detected' && (state.activeModel ? (
              <div className="st-on-device-model-name">
                <h3>{state.activeModel.name}</h3>
                <span className="st-on-device-badge is-installed">{state.activeModel.ready ? '正在运行' : '正在加载'}</span>
                {state.activeModel.selected && <span className="st-on-device-badge">个人空间已选用</span>}
              </div>
            ) : state.recommendation ? (
              <div className="st-on-device-model-name">
                <h3>{state.recommendation.model}</h3>
                <span className="st-on-device-badge">适配此设备</span>
                {currentInstall.status === 'installed' && (
                  <span className="st-on-device-badge is-installed">已安装</span>
                )}
              </div>
            ) : (
              <>
                <h3>暂无适配的模型包</h3>
                <p>可展开设备详情，核对本机配置与安装包的支持范围。</p>
              </>
            ))}
          </div>

          <div className="st-on-device-actions">
            {state.status === 'detected' && state.activeModel?.ready && onSelect && (
              <Button type="button" variant="primary" onClick={onSelect}>使用此模型</Button>
            )}
            {state.status === 'closed' && (
              <Button
                type="button"
                variant="primary"
                className="st-on-device-primary"
                aria-expanded={false}
                onClick={configure}
              >
                配置本地模型
              </Button>
            )}
            {(state.status === 'error' || state.status === 'detected') && (
              <Button
                ref={redetectRef}
                type="button"
                variant="outline"
                className="st-on-device-redetect"
                disabled={installBusy || editingLocation}
                onClick={recheck}
              >
                <Icon name="refresh" size={14} />重新检测
              </Button>
            )}
            {state.status === 'detected' && state.recommendation && onInstall && currentInstall.status === 'idle' && (
              state.recommendation.shortfall ? (
                <Button type="button" variant="primary" className="st-on-device-install-btn" disabled>
                  还差 {state.recommendation.shortfall}
                </Button>
              ) : (
                <Button type="button" variant="primary" className="st-on-device-install-btn" onClick={onInstall}
                  disabled={editingLocation || state.recommendation.locationUnavailable}>
                  <Icon name="download-minimalistic" size={14} />下载并配置
                </Button>
              )
            )}
          </div>
        </div>

        {state.status === 'detected' && (
          <>
            {currentInstall.status === 'retained' && <SettingsStatus title="仍有已下载的模型文件"
              description="此模型的连接配置已删除。可以清理剩余文件，释放磁盘空间。"
              action={onRemoveRetainedFiles && <Button type="button" variant="outline" onClick={onRemoveRetainedFiles}>删除模型文件</Button>} />}
            {currentInstall.status === 'removing' && <SettingsStatus tone={currentInstall.message ? 'error' : 'loading'}
              title={currentInstall.message ? '模型文件删除未完成' : '正在删除模型文件'} description={currentInstall.message}
              action={currentInstall.message && onRetryRemoval && <Button type="button" variant="outline" onClick={onRetryRemoval}>重试删除</Button>} />}
            {state.location && (state.activeModel || state.recommendation) && <div className="st-model-location">
              <div className="st-model-location-row">
                <div><span>下载位置</span><p>{state.location}</p></div>
                {currentInstall.status === 'idle' && !state.activeModel && onBrowseFolder && onChooseFolder && (
                  <Button type="button" ref={locationButton} variant="outline" aria-expanded={editingLocation}
                    onClick={() => setEditingLocation(!editingLocation)}>更改位置</Button>
                )}
              </div>
              {editingLocation && currentInstall.status === 'idle' && onBrowseFolder && onChooseFolder && (
                <ModelFolderPicker initialPath={state.location} browse={onBrowseFolder} choose={onChooseFolder}
                  close={() => { setEditingLocation(false); locationButton.current?.focus() }} />
              )}
            </div>}
            {state.activeModel && (
              <dl className="st-on-device-metrics">
                <div><dt>运行方式</dt><dd>{state.activeModel.backend}</dd></div>
                <div><dt>上下文窗口</dt><dd>{state.activeModel.contextWindow.toLocaleString('zh-CN')} token</dd></div>
                <div><dt>单次输出上限</dt><dd>{state.activeModel.maxOutputTokens.toLocaleString('zh-CN')} token</dd></div>
              </dl>
            )}
            {state.recommendation && (
              <>
                <dl className="st-on-device-metrics">
                  <div>
                    <dt>运行方式</dt>
                    <dd>{state.recommendation.backend}</dd>
                  </div>
                  <div>
                    <dt>首次下载</dt>
                    <dd>{state.recommendation.download}</dd>
                  </div>
                  <div>
                    <dt>安装预留</dt>
                    <dd>{state.recommendation.space}</dd>
                    <dd className={state.recommendation.shortfall ? 'st-on-device-space-meta is-short' : 'st-on-device-space-meta'}>
                      {state.recommendation.locationUnavailable ? '位置暂不可用' : state.recommendation.shortfall
                        ? `可用 ${state.device.freeDisk} · 还差 ${state.recommendation.shortfall}`
                        : <><span className="st-on-device-dot" aria-hidden="true" />可用 {state.device.freeDisk} · 充足</>}
                    </dd>
                  </div>
                </dl>

                {state.recommendation.shortfall && (
                  <SettingsStatus
                    tone="error"
                    title={`安装盘还差 ${state.recommendation.shortfall}`}
                    description={`${state.location ? '所选磁盘可用' : '默认安装盘可用'} ${state.device.freeDisk}，首次安装至少需预留 ${state.recommendation.space}。`}
                  />
                )}

                {(currentInstall.status === 'downloading' || currentInstall.status === 'paused' || currentInstall.status === 'verifying') && (
                  <div className="st-on-device-install">
                    <div className="st-on-device-install-head">
                      <span className="st-on-device-install-stage">
                        {currentInstall.status === 'downloading'
                          ? (currentInstall.stage ?? '正在下载模型与运行包')
                          : currentInstall.status === 'paused'
                            ? '已暂停下载'
                            : (currentInstall.stage ?? '正在校验文件并配置运行环境')}
                      </span>
                      {(currentInstall.status === 'downloading' || currentInstall.status === 'paused') && (
                        <span className="st-on-device-install-meta">
                          {currentInstall.downloaded} / {currentInstall.total} · {Math.round(currentInstall.percent)}%
                        </span>
                      )}
                    </div>
                    <div
                      role="progressbar"
                      aria-label="本地模型下载进度"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={currentInstall.status === 'verifying' ? undefined : Math.round(currentInstall.percent)}
                    >
                      <ProgressBar percent={currentInstall.status === 'verifying' ? 100 : currentInstall.percent} />
                    </div>
                    {(currentInstall.status === 'downloading' || currentInstall.status === 'paused') && (
                      <div className="st-on-device-install-actions">
                        {currentInstall.status === 'downloading' && onPauseInstall && (
                          <Button type="button" variant="outline" className="st-on-device-install-action" onClick={onPauseInstall}>
                            暂停
                          </Button>
                        )}
                        {currentInstall.status === 'paused' && onResumeInstall && (
                          <Button type="button" variant="primary" className="st-on-device-install-action" onClick={onResumeInstall}>
                            继续下载
                          </Button>
                        )}
                        {onCancelInstall && (
                          <button type="button" className="st-on-device-install-cancel" onClick={onCancelInstall}>
                            取消
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {currentInstall.status === 'installed' && (
                  <div className="st-on-device-installed" role="status">
                    <Icon name="check-circle" size={15} tone="neutral" />
                    <span>已安装到本地{currentInstall.detail ? ` · ${currentInstall.detail}` : ''}</span>
                  </div>
                )}

                {currentInstall.status === 'error' && (
                  <SettingsStatus
                    tone="error"
                    title="配置未完成"
                    description={currentInstall.message}
                    action={onInstall && (
                      <Button type="button" variant="outline" className="st-on-device-redetect" onClick={onInstall}>
                        <Icon name="refresh" size={14} />重试下载
                      </Button>
                    )}
                  />
                )}
              </>
            )}

            <details className="st-on-device-details">
              <summary className="st-on-device-details-summary">
                <span className="st-on-device-details-label">
                  <Icon name="alt-arrow-right" size={14} />
                  <span>设备详情</span>
                </span>
                <span className="st-on-device-details-meta">
                  <span>可用内存 {state.device.freeMemory}</span>
                  {state.device.checkedAt && (
                    <>
                      <span className="st-on-device-sep" aria-hidden="true">·</span>
                      <span>检测于 {state.device.checkedAt}</span>
                    </>
                  )}
                </span>
              </summary>
              <dl className="st-on-device-facts">
                <div><dt>处理器</dt><dd>{state.device.cpu}</dd></div>
                <div><dt>可用内存 / 总内存</dt><dd>{state.device.freeMemory} / {state.device.memory}</dd></div>
                <div><dt>{state.location ? '所选磁盘可用' : '默认安装盘可用'}</dt><dd>{state.device.freeDisk}</dd></div>
                <div className="st-on-device-graphics">
                  <dt>显示适配器</dt>
                  <dd>
                    {state.device.graphics.length
                      ? <ul>{state.device.graphics.map(name => <li key={name}>{name}</li>)}</ul>
                      : <span className="st-on-device-empty-fact">未检测到显示适配器</span>}
                  </dd>
                </div>
              </dl>
            </details>
          </>
        )}
      </div>
    </div>
  )

  return showHeading ? <Section title="本地模型">{card}</Section> : <div className="st-section">{card}</div>
}
