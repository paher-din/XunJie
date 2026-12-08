/// <reference lib="dom" />
// Evaluated inside the student frame. Only text over determinable solid colours is
// reported. Gradients, images, compositing effects and diagrams need visual inspection.
export function inspectMaterialText(material: Element) {
  const doc = material.ownerDocument, walker = doc.createTreeWalker(material, NodeFilter.SHOW_TEXT);
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', {willReadFrequently:true})!;
  const cache = new Map<string, Uint8ClampedArray>();
  function channels(color: string) {
    let result = cache.get(color);
    if (!result) {
      ctx.clearRect(0,0,1,1); ctx.fillStyle = color; ctx.fillRect(0,0,1,1);
      result = ctx.getImageData(0,0,1,1).data; cache.set(color,result);
    }
    return result;
  }
  function luminance(color: Uint8ClampedArray) {
    const linear = Array.from(color.slice(0,3), v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return .2126 * linear[0]! + .7152 * linear[1]! + .0722 * linear[2]!;
  }
  const measured = new Set<Element>();
  let count = 0, minimum = Infinity;
  const problems: string[] = [];
  while (walker.nextNode() && measured.size < 120) {
    const node = walker.currentNode, el = node.parentElement;
    if (!el || measured.has(el) || !node.textContent?.trim() || !(el instanceof HTMLElement) ||
      el.closest('script,style,[inert],:disabled,[aria-disabled="true"]')) continue;
    measured.add(el);
    if (!el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue;
    const fgStyle = getComputedStyle(el), fg = channels(fgStyle.color);
    if (fg[3] !== 255 || fgStyle.webkitTextFillColor !== fgStyle.color || fgStyle.textShadow !== 'none') continue;
    let bg: Uint8ClampedArray | undefined, known = true;
    for (let parent: Element | null = el; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.opacity !== '1' || style.filter !== 'none' || style.mixBlendMode !== 'normal') { known = false; break; }
      if (bg) continue;
      const color = channels(style.backgroundColor);
      if (style.backgroundImage !== 'none' || (color[3] !== 0 && color[3] !== 255)) { known = false; break; }
      if (color[3] === 255) bg = color;
    }
    if (!known || !bg) continue;
    const a = luminance(fg), b = luminance(bg), ratio = (Math.max(a,b) + .05) / (Math.min(a,b) + .05);
    const size = parseFloat(fgStyle.fontSize), large = size >= 24 || (size >= 18.6667 && Number(fgStyle.fontWeight) >= 700);
    count++; minimum = Math.min(minimum,ratio);
    if (ratio < (large ? 3 : 4.5) && problems.length < 2)
      problems.push('「' + node.textContent.trim().slice(0,24) + '」' + ratio.toFixed(2) + ':1，需 ' + (large ? 3 : 4.5) + ':1');
  }
  return { count, minRatio: count ? Math.floor(minimum * 100) / 100 : null, problems };
}
