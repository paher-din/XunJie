export const connectionStyles = `
.patch-lab { max-width:70rem }
.patch-lab header { border:0; padding-bottom:0; margin-bottom:16px }
.patch-viewport {
  overflow-x:auto; border:1px solid var(--line-strong); border-radius:12px;
  background-color:color-mix(in srgb,var(--chip) 34%,var(--canvas));
  background-image:radial-gradient(var(--line-strong) .8px,transparent .8px); background-size:16px 16px;
}
.patch-viewport:focus-visible { outline:2px solid var(--accent-deep); outline-offset:2px }
.patch-board {
  --wire-gap:clamp(2.7rem,6vw,4.8rem); position:relative; isolation:isolate; display:grid;
  grid-template-columns:repeat(var(--columns),minmax(0,1fr)); column-gap:var(--wire-gap);
  grid-template-rows:auto repeat(var(--lanes),auto minmax(2.9rem,auto));
  min-width:calc(var(--columns) * 8.8rem + (var(--columns) - 1) * var(--wire-gap) + 2.6rem);
  padding:14px 1.3rem 22px; align-items:stretch;
}
.station { font:600 .9rem/1.4 system-ui,sans-serif; color:var(--ink-soft);
  padding:0 0 8px; margin:0 0 6px; border-bottom:1px solid var(--line-strong) }
.patch-node {
  position:relative; z-index:1; isolation:isolate; display:grid; grid-template-rows:subgrid;
  grid-template-columns:repeat(2,minmax(0,1fr)); align-items:center; min-width:0;
}
/* Paint the enclosure independently. Margins or borders on a subgrid displace its end tracks
   by half their inset, putting a single-port object off-axis beside a taller one. */
.patch-node::before { content:""; position:absolute; z-index:-1; inset:4px 0; pointer-events:none;
  border:1px solid var(--line-strong); border-radius:10px; background:var(--canvas) }
.patch-node h3 { grid-row:1; grid-column:1 / -1; align-self:start; margin:0;
  padding:14px 12px 3px; font:600 1rem/1.4 system-ui,sans-serif }
.patch-port {
  align-self:center; position:relative; display:flex; align-items:center; min-width:0; min-height:36px;
  padding:3px 14px; margin:0 0 3px; border:none; border-radius:4px; font:400 .9rem/1.4 system-ui,sans-serif;
  color:var(--ink-soft); background:transparent; touch-action:none; user-select:none;
}
.patch-port[data-direction=in] { justify-content:flex-start; text-align:left }
.patch-port[data-direction=out] { justify-content:flex-end; text-align:right; cursor:grab }
.patch-port::before { content:""; position:absolute; top:0; bottom:0; width:32px }
.patch-port[data-direction=in]::before { left:-16px }
.patch-port[data-direction=out]::before { right:-16px }
.port-label { min-width:0; overflow-wrap:anywhere }
.jack { position:absolute; display:grid; place-items:center; width:14px; height:14px; border-radius:50%;
  top:50%; background:var(--canvas); border:2px solid var(--muted); pointer-events:auto }
.patch-port[data-direction=in] .jack { left:0; transform:translate(-50%,-50%) }
.patch-port[data-direction=out] .jack { right:0; transform:translate(50%,-50%); border-color:var(--accent-deep) }
.patch-port[data-direction=out] .jack::after,.patch-port[data-connected=true] .jack::after {
  content:""; width:4px; height:4px; background:var(--accent-deep); border-radius:50%
}
.patch-port[data-connected=true] .jack { border-color:var(--accent-deep) }
.patch-port:enabled:hover,.patch-port:focus-visible,.patch-port[aria-pressed=true],.patch-port[data-drop] { background:var(--tint); color:var(--accent-deep) }
.patch-port[aria-pressed=true] .jack,.patch-port[data-drop] .jack { outline:2px solid var(--accent-deep); outline-offset:3px }
.patch-port[data-problem=true] .jack { outline:2px dashed var(--ink-soft); outline-offset:2px }
.patch-board[data-dragging],.patch-board[data-dragging] .patch-port { cursor:crosshair }
.cables { position:absolute; z-index:0; inset:0; width:100%; height:100%; pointer-events:none; overflow:visible }
.cables path { fill:none; stroke:var(--accent-deep); stroke-width:2.5; stroke-linecap:round }
.cables path.miswired { stroke:var(--ink-soft); stroke-dasharray:5 4 }
.cables path.draft-wire { stroke-dasharray:4 4 }
.patch-actions,.patch-buttons { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.patch-actions { justify-content:space-between; margin-top:14px; gap:8px 16px }
.patch-count { color:var(--ink-soft); font-size:.94rem; font-variant-numeric:tabular-nums }
.patch-buttons button { border:1px solid var(--muted); padding:5px 14px; min-height:36px; border-radius:8px; font-weight:550 }
.patch-buttons .patch-check { background:var(--primary); color:var(--on-solid); border-color:var(--primary) }
.patch-buttons button:disabled,.patch-port:disabled { cursor:default }
.patch-buttons button:disabled { opacity:.55 }
.patch-help,.patch-status { font-size:.9rem; line-height:1.55 }
.patch-help { color:var(--muted); margin-top:8px }
.patch-status:not(:empty) { margin-top:10px; padding:8px 12px; border-inline-start:3px solid var(--line-strong); color:var(--ink-soft) }
.patch-status[data-state=correct] { background:var(--tint); border-color:var(--accent-deep); color:var(--ink) }
.patch-status[data-state=incorrect],.patch-status[data-state=incomplete] { background:var(--hover); border-color:var(--ink-soft) }
@media(max-width:600px) {
  .patch-board { --wire-gap:2.2rem; padding-inline:1.3rem }
  .patch-lab header { margin-bottom:12px }
}
`;
