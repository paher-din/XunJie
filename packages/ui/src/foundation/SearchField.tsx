import { useRef } from 'react'
import { Icon } from '../icons'
import './search-field.css'

export interface SearchFieldProps {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  placeholder: string
  className?: string
}

/** 列表工具栏搜索框：放大镜、单行输入与有内容时的清除按钮，尺寸与教师端资料库一致。 */
export function SearchField({ value, onChange, ariaLabel, placeholder, className = '' }: SearchFieldProps) {
  const input = useRef<HTMLInputElement>(null)
  return <label className={`ui-search${className ? ` ${className}` : ''}`}>
    <Icon name="minimalistic-magnifier" size={15} />
    <input ref={input} aria-label={ariaLabel} placeholder={placeholder} value={value}
      onChange={event => onChange(event.target.value)} />
    {value !== '' && <button type="button" aria-label={`清空${ariaLabel}`}
      onClick={() => { onChange(''); input.current?.focus() }}><Icon name="close" size={13} /></button>}
  </label>
}
