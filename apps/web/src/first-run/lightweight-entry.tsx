/**
 * 首启轻量入口：安装版第一次打开时先从 ASAR 里加载这一页，
 * 复用正式首运行连接表单，让学校地址在本机服务启动期间就能填写。
 * 提交按钮保持不可用，真正的提交发生在运行时就绪后的正式入口。
 */
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import '../styles/app.css'
import { FirstRunFlow } from './FirstRunFlow'

type Bridge = {
  setFirstRunDraft?: (value: string) => void
  onFirstRunReady?: (listener: () => void) => (() => void) | void
}

const bridge = (globalThis as { xunjieDesktop?: Bridge }).xunjieDesktop

function LightweightFirstRun() {
  const [endpoint, setEndpoint] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => bridge?.onFirstRunReady?.(() => setReady(true)), [])
  return <FirstRunFlow
    stage="connect" role="student" mode="school" connectMode="first-run"
    preparing={!ready} startupStage="lightweight"
    initialSchoolEndpoint={endpoint}
    onSchoolEndpointChange={value => { setEndpoint(value); bridge?.setFirstRunDraft?.(value) }}
    onConnectSchool={() => undefined}
    onSkipSchool={() => undefined}
  />
}

createRoot(document.getElementById('root')!).render(<LightweightFirstRun />)
