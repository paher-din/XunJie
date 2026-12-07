// Host theme roles override these standalone DESIGN.md fallbacks in the exported document.
export const courseTheme = `
:root {
  color-scheme: light dark;
  --canvas: light-dark(#fff,#1f1f1f); --ink: light-dark(#1f2328,#ededed);
  --ink-soft: light-dark(#42474d,#c8c8c8); --muted: light-dark(#656d76,#acacac);
  --line: light-dark(#e8e8e6,#3a3a3a); --line-strong: light-dark(#e0e0de,#4a4a4a);
  --hover: light-dark(#f4f4f2,#2b2b2b); --chip: light-dark(#f1f1ef,#343434);
  --primary: light-dark(#1f2328,#ededed); --on-solid: light-dark(#fff,#1f1f1f);
  --accent-deep: light-dark(#0059d0,#6cb2ff);
  --tint: color-mix(in srgb,var(--accent-deep) 6%,var(--canvas));
  --mono: ui-monospace,Consolas,"SFMono-Regular",monospace;
  font: 15px/1.55 system-ui,"Microsoft YaHei",sans-serif; color:var(--ink); background:var(--canvas);
}
* { box-sizing:border-box }
body { margin:0 }
`;
export const styles = courseTheme + `
main { max-width:60rem; margin:auto; padding:clamp(14px,3.2vw,32px); overflow-wrap:anywhere }
header { padding-bottom:16px; margin-bottom:18px; border-bottom:1px solid var(--line) }
h1, h2, p, blockquote, fieldset { margin:0 }
h1 { font:600 clamp(1.45rem,3.8vw,2rem)/1.3 "LXGW WenKai","STKaiti","KaiTi",Georgia,serif; letter-spacing:.015em }
header p { margin-top:6px; max-width:60ch; color:var(--ink-soft) }
.layout { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(13rem,1fr); gap:clamp(16px,4vw,40px); align-items:start }
.controls,.observation { min-width:0; display:grid; gap:18px }
fieldset { border:0; padding:0; min-width:0 }
legend,.field-label,h2 { display:block; padding:0; font:600 1rem/1.4 system-ui,sans-serif; margin-bottom:8px }
button,select,input { font:inherit; color:var(--ink); background:var(--canvas) }
button,select,input[type=radio],.option { cursor:pointer }
:is(button,select,input,.bus-scroll):focus-visible,.option:has(input:focus-visible) { outline:2px solid var(--accent-deep); outline-offset:2px }
select,input[type=number] { min-height:38px; max-width:100%; padding:5px 10px; border:1px solid var(--muted); border-radius:8px }
.source { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; font-size:.88rem }
.source-label { color:var(--ink-soft); font-weight:600 }
.source small { display:block; flex-basis:100%; color:var(--muted) }
.bus-scroll { max-width:100%; overflow-x:auto; padding:3px 3px 6px }
.bus { display:grid; grid-template-columns:max-content repeat(var(--width),minmax(2.4rem,1fr)); gap:5px; align-items:center; text-align:center }
.axis,.position { font-size:.82rem; color:var(--muted) }
.axis { text-align:start; padding-right:4px }
.position,.weight,.digit,.value,.equation { font-family:var(--mono); font-variant-numeric:tabular-nums }
.digit { display:grid; place-items:center; width:100%; min-height:46px; border-radius:8px;
  border:1px solid var(--line-strong); background:var(--hover); color:var(--ink-soft); font-size:1.6rem; font-weight:600; line-height:1.1 }
button.digit { border-color:var(--muted) }
.digit[data-on=true] { color:var(--on-solid); background:var(--primary); border-color:var(--primary) }
.weight { font-size:.93rem; font-weight:600; color:var(--ink-soft) }
.weight[data-negative=true] { color:var(--accent-deep) }
.choices { display:flex; flex-wrap:wrap; gap:6px }
.option { position:relative; display:flex; align-items:center; gap:9px; min-height:38px; padding:6px 12px; border:1px solid var(--muted); border-radius:8px }
.option:has(:checked) { border-color:var(--accent-deep); background:var(--tint); color:var(--accent-deep); box-shadow:inset 0 0 0 1px var(--accent-deep) }
input[type=radio] { accent-color:var(--accent-deep); width:16px; height:16px; flex:none; margin:0 }
label:has(input:disabled) { cursor:default }
.result { min-width:0; background:var(--tint); border-radius:12px; padding:16px 18px }
.result h2 { color:var(--ink-soft); margin-bottom:8px }
.result ~ .result { background:var(--hover) }
.result ~ .result .value { color:var(--ink); font-size:1.55rem }
.value { display:block; font-size:clamp(2.3rem,6vw,3.5rem); font-weight:550; line-height:1.15; color:var(--accent-deep) }
.unit { font:500 1rem system-ui; margin-inline-start:.35em }
.equation { display:block; border-top:1px solid color-mix(in srgb,var(--accent-deep) 16%,var(--canvas)); margin-top:12px; padding-top:10px; color:var(--ink-soft); font-size:.94rem }
.material { padding:16px 18px; border-inline-start:3px solid var(--line-strong); background:var(--hover); border-radius:0 8px 8px 0 }
blockquote { white-space:pre-line; color:var(--ink); font:1.12rem/1.75 "STKaiti","KaiTi",Georgia,serif }
.attribution { margin-top:12px; color:var(--muted); font-size:.88rem }
.material + .choices { margin-top:12px }
.reading-options { flex-direction:column }
.reading-options .option { padding:9px 12px }
.feedback { display:block; color:var(--ink); line-height:1.65 }
.hint { margin:4px 0 0; color:var(--muted); font-size:.86rem }
[hidden] { display:none !important }
@media(max-width:600px) {
  .layout { grid-template-columns:minmax(0,1fr); gap:14px }
  main { padding:14px } header { padding-bottom:12px; margin-bottom:14px }
  .controls,.observation { gap:14px } .result { padding:12px 15px }
}
@media(forced-colors:active) {
  .digit[data-on=true],.option:has(:checked) { outline:2px solid Highlight; outline-offset:-3px }
}
`;
