import { useId, useState, type ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Icon, type IconName } from '../icons'

/** `logo` takes the provider's own mark when the caller knows it; `icon` remains the default for custom connections.
 *  Options sharing `group` render under one small provider heading; options without it keep the original two-line row. */
export interface PromptModelOption { id: string; name: string; note: string; icon: IconName; logo?: ReactNode; group?: string }

interface ModelGroup { key: string; label?: string; options: PromptModelOption[] }
/** Provider order follows the first appearance in the caller's list; models keep their order inside a group. */
function groupModels(models: readonly PromptModelOption[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>()
  for (const option of models) {
    const key = option.group ? `group:${option.group}` : 'ungrouped'
    let group = groups.get(key)
    if (!group) { group = { key, ...(option.group ? { label: option.group } : {}), options: [] }; groups.set(key, group) }
    group.options.push(option)
  }
  return [...groups.values()]
}

/** Shared model picker; the caller supplies available models and persists selection. */
export function PromptModelPicker({ model, models, onChange, disabled = false, open: controlledOpen, onOpenChange, onSettings, align = 'end' }: {
  model: PromptModelOption; models: readonly PromptModelOption[]; onChange(id: string): void
  onSettings?(): void; disabled?: boolean; open?: boolean; onOpenChange?(open: boolean): void; align?: 'start' | 'end'
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const open = !disabled && (controlledOpen ?? localOpen)
  const triggerId = useId()
  const groups = groupModels(models)
  const mark = (option: PromptModelOption, className: string, size: number) => option.logo
    ? <span className="prompt-model-logo">{option.logo}</span> : <Icon className={className} name={option.icon} size={size} />
  return <div className="prompt-model">
    <Menu.Root open={open} triggerId={triggerId} modal={false} disabled={disabled}
      onOpenChange={next => { setLocalOpen(next); onOpenChange?.(next) }}>
      <Menu.Trigger id={triggerId} title={model.name} className={open ? 'prompt-model-btn open' : 'prompt-model-btn'} aria-label="切换模型">
        <span className="prompt-model-swap">{mark(model, 'prompt-model-icon', 14)}
          <span className="prompt-model-label">{model.name}</span></span>
        <Icon name="alt-arrow-down" size={12} className="caret" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="prompt-model-positioner" positionMethod="fixed" side="top" align={align}
          sideOffset={8} collisionPadding={8}>
          <Menu.Popup className="prompt-model-menu" aria-label="模型">
            <Menu.RadioGroup value={model.id}>
              {groups.map(group => <div key={group.key} className="prompt-model-group-block"
                role={group.label ? 'group' : undefined} aria-label={group.label}>
                {group.label && <span className="prompt-model-group" aria-hidden="true">{group.label}</span>}
                {group.options.map(option => <Menu.RadioItem key={option.id} value={option.id} label={option.name}
                  className="prompt-model-item" closeOnClick onClick={() => onChange(option.id)}>
                  {mark(option, 'mi-icon', 20)}
                  <span className="mi-copy"><span className="mi-name">{option.name}</span>
                    {!option.group && <span className="mi-note">{option.note}</span>}</span>
                  <span className="mi-check">{option.id === model.id && <Icon name="check" size={14} />}</span>
                </Menu.RadioItem>)}
              </div>)}
            </Menu.RadioGroup>
            {onSettings && <Menu.Item className="prompt-model-item prompt-model-settings" closeOnClick onClick={onSettings}>
              <Icon className="mi-icon" name="settings" size={20} /><span className="mi-name">模型设置</span>
            </Menu.Item>}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  </div>
}
