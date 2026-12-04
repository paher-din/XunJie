import { Button } from '@xunjie/ui/foundation'
import { EmptyArt } from '@xunjie/ui/empty'
import './inbox.css'

/**
 * 学校收件箱在未登录时的门槛页。这不是「没有内容」，而是「这一屏还不属于你」：
 * 图形说明为什么进不去，副文案说明登录之后会收到什么、本机会不会受影响，
 * 主操作直接去登录，而不是把学生丢回首页。
 */
export function InboxGate({ onConnectSchool, onHome }: {
  onConnectSchool: () => void
  onHome: () => void
}) {
  return <div className="content content--inbox-gate">
    <section className="inbox-gate" aria-labelledby="inbox-gate-title">
      <EmptyArt name="locked" width={168} className="inbox-gate-art" />
      <h1 id="inbox-gate-title">收件箱需要学校账号</h1>
      <div className="inbox-gate-copy">
        <p>课程通知、教师反馈和师生消息都会送到这里。</p>
        <p>登录学校后自动同步，本机的学习内容不受影响。</p>
      </div>
      <div className="inbox-gate-actions">
        <Button onClick={onConnectSchool}>登录学校</Button>
        <Button variant="outline" onClick={onHome}>返回首页</Button>
      </div>
    </section>
  </div>
}
