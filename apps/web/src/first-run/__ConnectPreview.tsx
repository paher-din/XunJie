/* 临时预览入口：仅用于核对设置态首运行登录页的视觉，验证后删除。 */
import { createRoot } from 'react-dom/client'
import '../styles/app.css'
import { FirstRunFlow } from './FirstRunFlow'

createRoot(document.getElementById('root')!).render(
  <FirstRunFlow stage="connect" connectMode="settings" role="student" mode="school"
    onConnectSchool={() => undefined} onSkipSchool={() => undefined} />,
)
