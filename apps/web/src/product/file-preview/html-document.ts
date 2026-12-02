import { defaultTreeAdapter as tree, html, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { RelativePreviewAsset } from './file-kind'

type Element = DefaultTreeAdapterTypes.Element
const root = 'https://preview.invalid/'

function documentUrl(path: string) {
  return new URL(path.split('/').map(encodeURIComponent).join('/'), root)
}

export function previewAssetPath(value: string, from = '') {
  try {
    const resolved = new URL(value, documentUrl(from))
    return resolved.origin === new URL(root).origin ? decodeURIComponent(resolved.pathname.slice(1)) : undefined
  } catch { return undefined }
}

function elements(node: DefaultTreeAdapterTypes.Node): Element[] {
  const children = 'childNodes' in node ? node.childNodes.flatMap(elements) : []
  return tree.isElementNode(node) ? [node, ...children] : children
}

function textElement(tag: 'script' | 'style', text: string) {
  const node = tree.createElement(tag, html.NS.HTML, [])
  const escaped = text.replace(new RegExp('</' + tag, 'gi'), match => '<\\/' + match.slice(2))
  tree.insertText(node, escaped)
  return node
}

export async function buildPreviewHtml(source: string, assets: Map<string, RelativePreviewAsset>, entryPath = '') {
  const document = parse(source)
  const nodes = elements(document)
  const encoded = new Map(await Promise.all([...assets].map(async ([path, asset]) => {
    const bytes = new Uint8Array(await asset.blob.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 8192)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
    return [path, { url: 'data:' + asset.mediaType + ';base64,' + btoa(binary), mediaType: asset.mediaType }] as const
  })))
  const resolve = (value: string, from = entryPath) => previewAssetPath(value, from)
  const rewriteCss = (css: string, from: string) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (original, _quote, path) => {
    const value = encoded.get(resolve(path, from) ?? '')
    return value ? 'url("' + value.url + '")' : original
  })
  for (const element of nodes) {
    const attr = (key: string) => element.attrs.find(item => item.name === key)
    const tag = element.tagName
    if (tag === 'base' || tag === 'meta' && attr('http-equiv') || ['iframe', 'object', 'embed'].includes(tag)) {
      tree.detachNode(element)
      continue
    }
    if (tag === 'a' && attr('href')?.value?.startsWith('#') === false) {
      element.attrs = element.attrs.filter(item => item.name !== 'href')
    }
    if (attr('style')) attr('style')!.value = rewriteCss(attr('style')!.value, entryPath)
    if (tag === 'style') for (const child of element.childNodes) {
      if (tree.isTextNode(child)) child.value = rewriteCss(child.value, entryPath)
    }
    if (tag === 'link') {
      const path = resolve(attr('href')?.value ?? '')
      const asset = path && assets.get(path)
      if (asset && attr('rel')?.value.toLowerCase() === 'stylesheet' && element.parentNode)
        tree.insertBefore(element.parentNode, textElement('style', rewriteCss(await asset.blob.text(), path)), element)
      tree.detachNode(element)
      continue
    }
    if (!['script', 'img', 'source', 'video', 'audio'].includes(tag)) continue
    element.attrs = element.attrs.filter(item => item.name !== 'srcset')
    const src = attr('src')
    if (!src || !src.value || src.value.startsWith('data:')) continue
    const path = resolve(src.value)
    const asset = path && assets.get(path)
    if (!asset) { tree.detachNode(element); continue }
    if (tag === 'script' && element.parentNode) {
      const script = textElement('script', await asset.blob.text())
      script.attrs = element.attrs.filter(item => item.name !== 'src')
      tree.insertBefore(element.parentNode, script, element)
      tree.detachNode(element)
    } else if (path) src.value = encoded.get(path)!.url
  }
  const head = nodes.find(node => node.tagName === 'head')!
  const policy = tree.createElement('meta', html.NS.HTML, [
    { name: 'http-equiv', value: 'Content-Security-Policy' },
    { name: 'content', value: "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'" },
  ])
  const safelyQuoted = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')
  const assetBridge = textElement('script', `(() => {
    const assets = ${safelyQuoted(Object.fromEntries(encoded))};
    const base = ${safelyQuoted(documentUrl(entryPath).href)};
    window.fetch = async input => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, base);
      const key = decodeURIComponent(url.pathname.slice(1));
      if (url.origin !== new URL(base).origin || !Object.hasOwn(assets, key))
        throw new TypeError('Resource unavailable in this preview');
      const asset = assets[key];
      const binary = atob(asset.url.slice(asset.url.indexOf(',') + 1));
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      return new Response(bytes, { headers: { 'content-type': asset.mediaType } });
    };
  })();`)
  const first = head.childNodes[0]
  for (const node of [policy, assetBridge]) {
    if (first) tree.insertBefore(head, node, first)
    else tree.appendChild(head, node)
  }
  return serialize(document)
}
