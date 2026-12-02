import { useRef, useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { SelectField, type SelectChoice, type SelectFieldProps } from '../foundation/SelectField'
import { Icon } from '../icons'
import './settings-select.css'

/** Settings keeps the established name; the mark itself is shared with the composer's model picker. */
export { ProviderMark as ModelProviderLogo } from './ProviderMark'

export type SettingsChoice = SelectChoice

/** Form selector using the established input box and a keyboard-accessible popup. */
export function SettingsSelect(props: SelectFieldProps) { return <SelectField {...props} /> }

/** An editable model id: suggestions never prevent use of a custom model. */
export function ModelIdInput({ label, value, options, onChange, onOpen, loading = false }: {
  label: string; value: string; options: readonly SettingsChoice[]; onChange(value: string): void
  onOpen?(): void; loading?: boolean
}) {
  const [open, setOpen] = useState(false), anchor = useRef<HTMLDivElement>(null)
  const selected = options.find(option => option.value === value) ?? null
  return <Combobox.Root items={options} value={selected} inputValue={value}
    itemToStringLabel={item => item.value} itemToStringValue={item => item.value}
    isItemEqualToValue={(a, b) => a.value === b.value}
    filter={(item, query) => `${item.value} ${item.label}`.toLowerCase().includes(query.toLowerCase())}
    onInputValueChange={(next, event) => {
      if (event.reason === 'input-change' || event.reason === 'clear-press') onChange(next)
      // Free-form ids are configuration values, not disposable search queries.
      else if (event.reason !== 'item-press') event.cancel()
    }}
    onValueChange={item => { if (item) onChange(item.value) }} open={open}
    onOpenChange={next => { setOpen(next); if (next) onOpen?.() }}>
    <Combobox.InputGroup ref={anchor} className="st-model-combobox">
      <Combobox.Input aria-label={label} className="st-input st-mono-input" placeholder="搜索或输入模型 ID"
        autoComplete="off" spellCheck={false} />
      <Combobox.Trigger className="st-model-combobox-trigger" aria-label={`展开${label}列表`}><Icon name="alt-arrow-down" size={16} /></Combobox.Trigger>
    </Combobox.InputGroup>
    <Combobox.Portal container={anchor.current?.closest<HTMLElement>('[data-ui-popup-scope], [role="dialog"]') ?? undefined}>
      <Combobox.Positioner className="ui-select-positioner" sideOffset={6}>
        <Combobox.Popup className="ui-select-popup">
          <Combobox.Empty className="ui-select-empty" data-motion={loading && options.length === 0 ? 'essential' : undefined} data-loading={loading && options.length === 0 || undefined}>{loading && options.length === 0 ? '正在更新模型列表…'
            : value.trim() ? '列表中没有此型号，可直接使用填写的模型 ID。' : '暂无模型列表，可直接输入模型 ID。'}</Combobox.Empty>
          <Combobox.List className="ui-select-list">{(item: SettingsChoice) => <Combobox.Item key={item.value} value={item} className="ui-select-item">
            <span className="ui-select-copy"><span>{item.label}</span>{item.label !== item.value && <small className="st-choice-model-id">{item.value}</small>}</span>
            <Combobox.ItemIndicator className="ui-select-check"><Icon name="check" size={16} /></Combobox.ItemIndicator>
          </Combobox.Item>}</Combobox.List>
          {loading && options.length > 0 && <div className="ui-select-foot" data-motion="essential" data-loading role="status" aria-live="polite"
            aria-label="正在更新模型列表">正在更新模型列表…</div>}
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  </Combobox.Root>
}
