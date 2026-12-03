import { forwardRef, isValidElement, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'

export interface ButtonProps extends ComponentPropsWithoutRef<'button'> {
  variant?: 'primary' | 'outline'
  /** 忙碌时保持按下前的宽度，只显示居中的加载环。 */
  busy?: boolean
}

/** 从按钮内容提取可访问名称，忙碌时用原标签而不是 spinner。 */
function labelText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(labelText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return labelText(node.props.children)
  return ''
}

/** 旧版主按钮和次按钮；未指定 type 时沿用原生 button 行为。 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', className, busy = false, children, style, ...props }, ref,
) {
  const heldChildren = useRef<ReactNode>(children)

  // 忙碌时保留按下前的子节点作为不可见占位：宽度和高度由它决定，
  // spinner 叠在同一个网格单元里，因此不需要在提交后再回测按钮宽度。
  useLayoutEffect(() => {
    if (!busy) heldChildren.current = children
  }, [busy, children])

  const accessibleLabel = busy ? labelText(heldChildren.current).trim() : ''

  return <button {...props} ref={ref} data-xunjie-button="" data-busy={busy || undefined}
    aria-busy={busy ? true : props['aria-busy']}
    aria-label={props['aria-label'] ?? (accessibleLabel || undefined)}
    style={style}
    className={[variant, className].filter(Boolean).join(' ')}>
    {busy ? <span className="ui-button-busy">
      <span className="ui-button-busy-label" aria-hidden="true">{heldChildren.current}</span>
      <span className="ui-button-spinner" data-motion="essential" aria-hidden="true" />
    </span> : children}
  </button>
})
