// The host can read the owner's projects. Dashboard preferences belong to the browser.
{
  const preview = document.getElementById('local-home-preview')
  const grid = preview?.querySelector('.dash-grid')
  if (grid) {
    try {
      const [namespace] = JSON.parse(decodeURIComponent(preview.dataset.subject))
      const layout = JSON.parse(localStorage.getItem(namespace + ':home-dashboard'))
      if (Array.isArray(layout?.board) && Array.isArray(layout?.tray)) {
        const widgets = new Map()
        for (const item of grid.children) {
          const card = item instanceof HTMLTemplateElement ? item.content.firstElementChild : item
          if (card?.dataset.homeWidget) widgets.set(card.dataset.homeWidget, card)
        }
        const ids = [...layout.board, ...layout.tray]
        if (ids.length === widgets.size && new Set(ids).size === ids.length && ids.every(id => widgets.has(id))) {
          grid.replaceChildren(...layout.board.map(id => widgets.get(id)))
        }
      }
    } catch { /* The live dashboard also falls back to its default layout. */ }
  }
}
