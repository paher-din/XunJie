import { gradeCourseConnections } from '@xunjie/contracts/course-connections';
import { connectCourseHost, courseDocument, scriptValue } from './document.mjs';
import { connectionStyles } from './connection-styles.mjs';

function mountConnections(design, grade, connectHost) {
  const main = document.querySelector('main');
  main.className = 'patch-lab';
  function add(parent, tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  }
  const header = add(main, 'header');
  add(header, 'h1', '', design.title);
  add(header, 'p', '', design.instruction);
  const viewport = add(main, 'div', 'patch-viewport');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', '接线画布');
  const board = add(viewport, 'div', 'patch-board');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('cables');
  svg.setAttribute('aria-hidden', 'true');
  board.append(svg);
  const ports = new Map();
  const lanes = [...new Set(design.columns.flatMap(column => column.nodes.flatMap(node => node.ports.map(port => port.lane))))].sort((a,b) => a-b);
  board.style.setProperty('--columns', String(design.columns.length));
  board.style.setProperty('--lanes', String(lanes.length));
  for (const [index, column] of design.columns.entries()) {
    const col = String(index + 1), heading = add(board, 'h2', 'station', column.label);
    heading.style.gridColumn = col;
    heading.style.gridRow = '1';
    for (const node of column.nodes) {
      const first = lanes.indexOf(Math.min(...node.ports.map(p => p.lane)));
      const last = lanes.indexOf(Math.max(...node.ports.map(p => p.lane)));
      const box = add(board, 'section', 'patch-node');
      box.dataset.node = node.id;
      box.style.gridColumn = col;
      box.style.gridRow = (2 + first * 2) + ' / ' + (4 + last * 2);
      const title = add(box, 'h3', '', node.label);
      title.id = 'node-' + node.id;
      box.setAttribute('aria-labelledby', title.id);
      for (const port of node.ports) {
        const button = add(box, 'button', 'patch-port');
        button.type = 'button';
        button.dataset.port = port.id; button.dataset.direction = port.direction;
        button.style.gridRow = String(2 + (lanes.indexOf(port.lane) - first) * 2);
        button.style.gridColumn = node.ports.some(p => p.lane === port.lane && p.id !== port.id)
          ? (port.direction === 'in' ? '1' : '2') : '1 / -1';
        const name = node.label + ' · ' + port.label;
        button.setAttribute('aria-label', name + (port.direction === 'out' ? '，输出端口' : '，输入端口'));
        if (port.direction === 'out') button.setAttribute('aria-pressed', 'false');
        add(button, 'span', 'port-label', port.label);
        const jack = add(button, 'span', 'jack');
        jack.setAttribute('aria-hidden', 'true');
        ports.set(port.id, { ...port, name, button, jack });
      }
    }
  }
  const toolbar = add(main, 'div', 'patch-actions');
  const count = add(toolbar, 'span', 'patch-count');
  const actions = add(toolbar, 'div', 'patch-buttons');
  const undo = add(actions, 'button', 'patch-undo', '撤销');
  const check = add(actions, 'button', 'patch-check', '检查接线');
  const help = add(main, 'p', 'patch-help', '从输出端口拖到输入端口，也可依次点选。点已连线的输入端口可以拆线。');
  help.id = 'patch-help'; viewport.setAttribute('aria-describedby', help.id);
  const status = add(main, 'div', 'patch-status');
  status.setAttribute('role', 'status');
  const incoming = new Map(), history = [];
  let armed = null, drag = null, report = null, readOnly = false, suppressPointerClick = false, animation = 0;

  function local(x, y) {
    return new DOMPoint(x,y).matrixTransform(svg.getScreenCTM().inverse());
  }
  function center(port) {
    const box = port.jack.getBoundingClientRect();
    return local(box.left + box.width/2, box.top + box.height/2);
  }
  function cable(from, end, to) {
    const start = center(ports.get(from));
    const bend = Math.max(20, Math.abs(end.x - start.x) * .48);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M ' + start.x + ' ' + start.y + ' C ' + (start.x+bend) + ' ' + start.y + ' ' + (end.x-bend) + ' ' + end.y + ' ' + end.x + ' ' + end.y);
    if (to) {
      path.dataset.from = from; path.dataset.to = to;
      if (report?.incorrect.includes(to)) path.classList.add('miswired');
    } else path.classList.add('draft-wire');
    svg.append(path);
  }
  function draw() {
    svg.replaceChildren();
    if (!svg.getScreenCTM()) return;
    for (const [to, from] of incoming) cable(from, center(ports.get(to)), to);
    if (drag?.moved) cable(drag.from, drag.target ? center(drag.target) : local(drag.x, drag.y));
  }
  function display() {
    count.textContent = '已连接 ' + incoming.size + ' / ' + design.solution.length;
    undo.disabled = readOnly || !history.length; check.disabled = readOnly;
    const sources = new Set(incoming.values());
    for (const port of ports.values()) {
      const { button, id } = port;
      button.disabled = readOnly;
      button.dataset.connected = String(port.direction === 'in' ? incoming.has(id) : sources.has(id));
      button.dataset.problem = String(!!report && (report.incorrect.includes(id) || report.missing.includes(id)));
      if (port.direction === 'out') button.setAttribute('aria-pressed', String(armed === id));
      const source = incoming.get(id);
      button.title = source ? '已接 ' + ports.get(source).name + '。点此拆线。' : port.name;
      button.setAttribute('aria-description', source ? button.title : (port.direction === 'in' ? '等待接线' : '拖动或按回车选择'));
    }
    draw();
  }
  function message(text, state = '') {
    status.dataset.state = state;
    status.textContent = text;
  }
  function put(to, from) {
    const previous = incoming.get(to) ?? null;
    armed = null;
    if (previous === from) { message('这两个端口已经连接。'); display(); return; }
    history.push({ to, previous });
    if (from) incoming.set(to, from); else incoming.delete(to);
    report = null;
    message(from ? '已连接 ' + ports.get(from).name + ' → ' + ports.get(to).name : '已拆除 ' + ports.get(to).name + ' 的连线。');
    display();
  }
  function connect(from, to) {
    const source = ports.get(from), sink = ports.get(to);
    if (sink.direction !== 'in' || source.signal !== sink.signal) {
      armed = null; message('请连接信号类型相同的输出端口和输入端口。'); display(); return;
    }
    put(to, from);
  }
  for (const port of ports.values()) {
    port.button.onclick = event => {
      if (readOnly || (event.detail && suppressPointerClick)) return;
      if (port.direction === 'out') {
        armed = armed === port.id ? null : port.id;
        message(armed ? '已选 ' + port.name + '，请选择输入端口。' : '已取消选择。'); display();
      } else if (armed) connect(armed, port.id);
      else if (incoming.has(port.id)) put(port.id, null);
      else message('先选择一个输出端口。');
    };
  }
  undo.onclick = () => {
    if (readOnly || !history.length) return;
    const { to, previous } = history.pop();
    if (previous) incoming.set(to, previous); else incoming.delete(to);
    armed = null; report = null; message('已撤销上一次接线操作。'); display();
  };
  check.onclick = () => {
    if (readOnly) return;
    armed = null;
    report = grade(design.solution, Array.from(incoming, ([to,from]) => ({ from,to })));
    if (report.status === 'correct') message('接线正确。所有通路均已接通。', 'correct');
    else {
      const details = [...report.incorrect.map(id => ports.get(id).name + ' 接到了 ' + ports.get(incoming.get(id)).name + '，请检查来源。'),
        ...report.missing.map(id => ports.get(id).name + ' 还没有接线。')];
      message(details.join('　'), report.status);
    }
    display();
  };
  function targetAt(x, y) {
    const element = document.elementFromPoint(x,y)?.closest('button[data-port]');
    if (element && board.contains(element)) return ports.get(element.dataset.port);
    return undefined;
  }
  function locate() {
    const over = targetAt(drag.x, drag.y);
    drag.target = over?.direction === 'in' && over.signal === ports.get(drag.from).signal ? over : null;
    for (const port of ports.values()) port.button.toggleAttribute('data-drop', port === drag.target);
  }
  function scrollWhileDragging() {
    animation = 0;
    if (!drag?.moved) return;
    const bounds = viewport.getBoundingClientRect(), x = drag.x;
    const step = x < bounds.left + 24 ? -9 : x > bounds.right - 24 ? 9 : 0;
    if (step && drag.y >= bounds.top && drag.y <= bounds.bottom) {
      const old = viewport.scrollLeft; viewport.scrollLeft += step;
      if (old !== viewport.scrollLeft) { locate(); draw(); animation = requestAnimationFrame(scrollWhileDragging); }
    }
  }
  function release() {
    if (!drag) return;
    const { pointerId, from } = drag;
    drag = null; cancelAnimationFrame(animation); animation = 0;
    board.removeAttribute('data-dragging');
    for (const port of ports.values()) port.button.removeAttribute('data-drop');
    const button = ports.get(from).button;
    if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
    draw();
  }
  board.onpointerdown = event => {
    const button = event.target.closest('button[data-direction="out"]');
    if (!button || readOnly || drag || !event.isPrimary || event.button !== 0) return;
    drag = { pointerId:event.pointerId, from:button.dataset.port, startX:event.clientX, startY:event.clientY, moved:false };
    button.setPointerCapture(event.pointerId);
  };
  board.onpointermove = event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 4) return;
    drag.moved = true; armed = drag.from; board.dataset.dragging = '';
    locate(); draw();
    if (!animation) animation = requestAnimationFrame(scrollWhileDragging);
  };
  board.onpointerup = event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { from, moved } = drag;
    const target = targetAt(event.clientX, event.clientY);
    release();
    if (!moved) return;
    suppressPointerClick = true; setTimeout(() => { suppressPointerClick = false; }, 0);
    armed = null;
    if (target) connect(from, target.id);
    else { message('未接入端口，连线已取消。'); display(); }
  };
  function cancel(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    armed = null; release(); display();
  }
  board.onpointercancel = cancel;
  board.onlostpointercapture = cancel;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (armed || drag)) { armed = null; release(); message('已取消接线。'); display(); }
  });
  const resize = new ResizeObserver(draw);
  resize.observe(board);
  for (const port of ports.values()) resize.observe(port.button);
  document.fonts.ready.then(draw);
  display();
  connectHost(value => { readOnly = value; if (value) { armed = null; release(); } display(); });
}

export function renderConnectionComponent(design) {
  const { title, instruction, columns, solution } = design;
  const script = '(' + mountConnections.toString() + ')(' + [scriptValue({ title, instruction, columns, solution }),
    gradeCourseConnections.toString(), connectCourseHost.toString()].join(',') + ');';
  return courseDocument(title, script, connectionStyles);
}
