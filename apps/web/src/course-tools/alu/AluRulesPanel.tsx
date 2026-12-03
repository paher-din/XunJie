import { useEffect, useRef } from 'react'
import { Icon } from '@xunjie/ui/icons'
import type { AluBoardMapping } from './mapping'

export function AluRulesPanel({ id, open, mapping, showRuleValues, enabled, onClose }: {
  id: string
  open: boolean
  mapping: AluBoardMapping | null
  showRuleValues: boolean
  enabled: boolean
  onClose(): void
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true })
  }, [open])

  return <aside id={id} className="alu-rules-panel" aria-labelledby={`${id}-title`} hidden={!open}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose() }
    }}>
    <div className="alu-rules-head">
      <h2 id={`${id}-title`}>规则与映射</h2>
      <button ref={closeButton} type="button" className="alu-rules-close" aria-label="收起规则与映射" onClick={onClose}>
        <Icon name="close" size={14} variant="linear" tone="neutral" />
      </button>
    </div>
    <div className="alu-rules-body" role="region" aria-label="实验参考内容" tabIndex={0}>
      <section>
        <h3 id={`${id}-operations`}>{showRuleValues ? '公开功能真值表' : '运算选择'}</h3>
        <p className="alu-hint">M=0 逻辑 / M=1 算术</p>
        <table aria-labelledby={`${id}-operations`}>
          <thead><tr><th scope="col">M</th><th scope="col">S</th><th scope="col">{showRuleValues ? 'F' : '运算'}</th>
            {showRuleValues && <th scope="col">Cout</th>}</tr></thead>
          <tbody>
            {['NOT A', 'A AND B', 'A OR B', 'A XOR B'].map((operation, index) => <tr key={operation}>
              <td>0</td><td className="alu-mono">{index.toString(2).padStart(2, '0')}</td><td>{operation}</td>{showRuleValues && <td>0</td>}
            </tr>)}
            <tr><td>1</td><td className="alu-mono">00</td><td>{showRuleValues ? 'A + B + Cin 的低 4 位' : 'A + B + Cin'}</td>{showRuleValues && <td>完整和第 5 位</td>}</tr>
            <tr><td>1</td><td className="alu-mono">01 / 10 / 11</td><td>{showRuleValues ? '0（保留组合）' : '保留组合'}</td>{showRuleValues && <td>0</td>}</tr>
          </tbody>
        </table>
        <p className="alu-hint">逻辑模式忽略 Cin，NOT 忽略 B。X 为未知态，Z 为高阻态。</p>
      </section>
      <section>
        <h3>板卡引脚映射</h3>
        {mapping ? <>
          <p className="alu-hint">按高位到低位排列</p>
          <PinList pins={mapping.inputs} prefix="SW" />
          <PinList pins={mapping.outputs} prefix="LED" />
        </> : <p className="alu-hint">课程板卡映射不可用。</p>}
      </section>
      {enabled && <p className="alu-hint alu-rules-note">4 位组合逻辑 · 虚拟开关、预测用例与全量检查共享当前启用作品。</p>}
    </div>
  </aside>
}

function PinList({ pins, prefix }: { pins: Record<string, readonly number[]>; prefix: 'SW' | 'LED' }) {
  return <dl className="alu-pin-list">
    {Object.entries(pins).map(([signal, numbers]) => <div key={signal}>
      <dt>{signal}</dt><dd>{numbers.map(pin => `${prefix}${pin}`).join(' / ')}</dd>
    </div>)}
  </dl>
}
