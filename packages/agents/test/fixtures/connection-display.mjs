// A two-column exhibit exercise. The plugin package contains no ready-made wiring scene.
export function exhibitDesign() {
  const port = (id, label, direction, signal, lane) => ({ id, label, direction, signal, lane });
  const solution = [{ from:'photo', to:'archive' }, { from:'map', to:'route' }, { from:'caption', to:'text' }];
  return { title:'为展柜接入资料', goal:'通过正确的资料来源完成展项。', instruction:'将照片、地图和说明接入展柜，检查后可以改接。',
    columns:[
      { label:'资料来源', nodes:[
        { id:'photo_file', label:'档案照片', ports:[port('photo','照片','out','image',1)] },
        { id:'map_file', label:'路线图', ports:[port('map','地图','out','image',2)] },
        { id:'caption_file', label:'说明文字', ports:[port('caption','说明','out','text',3)] },
      ] },
      { label:'展柜', nodes:[{ id:'exhibit', label:'展陈面板', ports:[
        port('archive','照片位','in','image',1), port('route','地图位','in','image',2), port('text','说明位','in','text',3),
      ] }] },
    ], solution, checks:[{ links:[], expect:'incomplete' }, { links:solution, expect:'correct' },
      { links:[{ from:'map', to:'archive' }, { from:'photo', to:'route' }, solution[2]], expect:'incorrect' }] };
}
