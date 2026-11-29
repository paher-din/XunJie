import { Icon } from '../icons'
import './provider-mark.css'

/** Locally bundled provider marks; only preset providers have one. */
const providerMarks: Record<string, string> = {
  deepseek: new URL('../assets/providers/deepseek-color.svg', import.meta.url).href,
  kimi: new URL('../assets/providers/kimi-color.svg', import.meta.url).href,
  'opencode-go': new URL('../assets/providers/opencode.svg', import.meta.url).href,
  'command-code': new URL('../assets/providers/commandcode.svg', import.meta.url).href,
  zhipu: new URL('../assets/providers/zhipu-color.svg', import.meta.url).href,
}

/** A preset provider's own mark; a custom connection keeps the product's dedicated icon. */
export function ProviderMark({ providerId }: { providerId: string }) {
  const src = providerMarks[providerId]
  return src ? <img alt="" src={src} className={['opencode-go', 'command-code', 'kimi'].includes(providerId) ? 'st-provider-icon-mono' : undefined} />
    : <Icon name={providerId === 'mimo' ? 'brand-mimo' : 'provider-custom'} size={20} />
}
