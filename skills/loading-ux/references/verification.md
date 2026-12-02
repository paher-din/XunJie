# 浏览器验收

工程测试证明逻辑，浏览器证明“用户真的看不到那行字、也没有闪”。两边都做，分开报告。

## 1. 工程检查

```bash
npm run typecheck
npm test -w @xunjie/web                     # 或至少跑对应组件的测试文件
```

只改 UI 结构、没有新逻辑时，不额外造测试；首帧骨架和二次打开这类回归值得各留一条用例（见实现蓝图第 7 节）。

## 2. 打开真实页面

```bash
npm run dev:product
```

端口从开发输出或当前标签页 URL 取，不要猜。教师端入口形如：

```
http://127.0.0.1:<port>/?teacher=workbench&course=<courseId>
```

确认页面已进入目标课程，再把下面的探针装进去。

## 3. 装探针，量化“没有文案 / 骨架出现过 / 多久出内容”

在 `browser_use`（`plane="bu"`）里跑：

```python
import aha_browser_use as bu

probe = r'''
(() => {
  const now = () => performance.now();
  window.__probe = { start: now(), firstSkeleton: null, skeletonHiddenAt: null,
    loadingTextSeen: false, listAt: null, detailSkeletonAt: null, detailAt: null };
  let skeletonUp = false;
  const tick = () => {
    const t = now() - window.__probe.start;
    const text = document.body.textContent || '';
    const phrases = ['正在读取', '正在打开', '正在加载'];
    if (!window.__probe.loadingTextSeen && phrases.some(p => text.indexOf(p) >= 0)) {
      window.__probe.loadingTextSeen = true;
    }
    const up = !!document.querySelector('.t-project-row--skeleton');
    if (up && !skeletonUp && window.__probe.firstSkeleton === null) window.__probe.firstSkeleton = t;
    if (!up && skeletonUp && window.__probe.firstSkeleton !== null &&
        window.__probe.skeletonHiddenAt === null) window.__probe.skeletonHiddenAt = t;
    skeletonUp = up;
    if (!window.__probe.listAt &&
        document.querySelector('.t-project-row:not(.t-project-row--skeleton)')) window.__probe.listAt = t;
    if (window.__probe.detailSkeletonAt === null &&
        document.querySelector('.t-designer--skeleton')) window.__probe.detailSkeletonAt = t;
    if (!window.__probe.detailAt &&
        document.querySelector('.t-designer:not(.t-designer--skeleton)')) window.__probe.detailAt = t;
  };
  new MutationObserver(tick).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true });
  tick();
  return true;
})()
'''
print(bu.js(probe))
print(bu.js("JSON.stringify(window.__probe)"))
```

选择器按本次改动的骨架类替换：教师端是 `.t-project-row--skeleton` / `.t-designer--skeleton`，设置页换成对应骨架类。不要照抄类名。

操作顺序：

1. 点击目标页签（`bu.find('任务设计', search_type='interaction').first` 再 `bu.click`），读一次探针。
2. 点击列表第一张卡，读一次；再点「任务列表」返回，读一次。
3. 断言：
   - `loadingTextSeen === false`（整段操作期间 DOM 里从未出现可见加载文案）
   - 首开若命中预热，`firstSkeleton === null` 且 `listAt` 很小；未命中时 `firstSkeleton` 有值但页面不空白
   - 详情冷读时 `detailSkeletonAt` 有值、`detailAt` 紧随其后；有缓存时 `detailSkeletonAt === null`
   - 回列表 `listAt` 接近 0
   - 骨架若出现：`firstSkeleton >= 300`（快请求不该闪），且 `skeletonHiddenAt - firstSkeleton >= 500`
   - 首开在 300ms 内出内容时，`firstSkeleton === null`
4. `bu.screenshot()` 留一张骨架帧、一张内容帧，确认没有文字、没有错位。

注意：

- `bu.js()` 只能同步返回；探针靠 MutationObserver 累积状态，分次读取。
- `bu.snapshot(within=...)` 只接受 ref 或 `bu.css(...)`，不能直接传 `'#id'` 字符串。
- 骨架帧只有几十到几百毫秒，普通点击很难截到；需要稳定复现时用下一节的慢网。

## 4. 慢网复现骨架

用 CDP 在文档创建前包一层 `fetch`，只延迟目标接口，不动其它请求。

匹配要用**请求 URL**。课程/任务这类接口的名字在路径里（`/api/learning/teacher-task-design`），`init.body` 只有 `{ courseId, command }`，按 body 匹配会静默失效，看起来“延迟没生效”。

```python
bu.cdp('Page.enable')
source = r'''
(() => {
  const real = window.fetch;
  window.fetch = function (input, init) {
    const args = arguments;
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('learning/teacher-task-design') >= 0) {
      return new Promise(r => setTimeout(r, 4000)).then(() => real.apply(window, args));
    }
    return real.apply(window, args);
  };
})();
'''
added = bu.cdp('Page.addScriptToEvaluateOnNewDocument', source=source)
bu.navigate('reload')
bu.wait_for_load(timeout=10)
bu.wait_for_element('#t-tab-design', visible=True, timeout=8)
# ……装探针、点页签、截图、读状态……
bu.cdp('Page.removeScriptToEvaluateOnNewDocument', identifier=added['identifier'])
bu.navigate('reload')
```

检查项：

- 延迟期间只有骨架，DOM 中检索不到加载文案。
- 骨架的 `getComputedStyle(el).backgroundImage` 是静态渐变，没有 `animation`。
- 内容替换前后卡片/表单的宽高一致，不出现整页跳动。
- 结束后必须移除注入脚本并重载，再确认 `window.fetch.toString()` 含 `[native code]`。

## 5. 阈值、动效与无障碍

### 用真实慢网，而不是只延迟一个接口

CDP 限速更接近用户环境（页面脚本、样式、接口一起慢）：

```python
bu.cdp('Network.enable')
bu.cdp('Network.emulateNetworkConditions', offline=False, latency=400,
       downloadThroughput=400 * 1024 // 8, uploadThroughput=400 * 1024 // 8)
bu.navigate('reload')
# …装探针、操作、读状态…
bu.cdp('Network.emulateNetworkConditions', offline=False, latency=0,
       downloadThroughput=-1, uploadThroughput=-1)
```

接口级延迟（第 4 节）适合稳定复现骨架帧；两种都跑一遍：限速验真实体感，接口延迟验骨架形态。

### 减少动效

```python
bu.cdp('Emulation.setEmulatedMedia', features=[{'name': 'prefers-reduced-motion', 'value': 'reduce'}])
bu.navigate('reload')
```

检查骨架/光带的 `getComputedStyle(el).animationName === 'none'`，状态与文案仍然完整。

### 布局不跳

- 内容到达前后量同一个容器和首行的 `getBoundingClientRect()`，宽高与 `top` 不变。
- 或读 `PerformanceObserver` 的 `layout-shift`，内容替换帧不应有非零 `value`。

### 无障碍

- 加载区域有 `aria-busy="true"`，结束后移除。
- 视觉骨架 `aria-hidden="true"`，读屏靠独立 `role="status"` 的 `aria-label`。
- 完成/失败进入 polite live region；操作前后 `document.activeElement` 不丢。
- 用一个只读 DOM 的检查即可，不要为此引入 axe 依赖。

### 乐观更新（本次涉及才验）

断网后触发可回退动作：界面先变、随后回滚到原状，原位出现原因与「重试」，网络恢复后重试成功。支付、永久删除、群发不适用。

## 6. 报告方式

交付说明里分开写：

- 工程测试：命令 + 通过数量；跑失败或没跑的都如实写。
- 浏览器验收：设备/浏览器、覆盖的入口（首开 / 再次进入 / 慢网）、实测数字（出内容耗时、骨架是否出现）、控制台是否干净。
- 未执行项单独列出（例如没跑 Playwright e2e），不要用“应该没问题”代替。

收尾清理：移除 CDP 注入、恢复页面、停掉自己启动的 dev 进程；截图放系统临时目录，不要进仓库。
