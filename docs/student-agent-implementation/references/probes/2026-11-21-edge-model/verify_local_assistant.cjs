// Run against a dedicated local CUDA assistant with the frozen semester corpus.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setTimeout: delay } = require('node:timers/promises');

async function verify(base) {
  const url = new URL(base);
  assert.equal(url.hostname, '127.0.0.1');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(65000);
    await page.goto(new URL('/agent', url).href);
    const request = page.request;
    async function get(path) {
      const response = await request.get(new URL(path, url).href);
      assert.equal(response.status(), 200);
      return response.json();
    }
    let cold;
    if (process.argv.includes('--cold')) {
      await page.waitForFunction(async ()=>(await (await fetch('/api/agent/state')).json()).index.count === 2954);
      assert.equal((await get('/api/state')).resident.status, 'loading', 'Start this check while the service is warming');
      await page.evaluate(()=>{
        document.querySelector('#composer').addEventListener('submit',()=>{window.coldSent=performance.now()},
          {capture:true,once:true});
        const observer=new MutationObserver(()=>{
          const first=document.querySelector('.row .card:not(.pending) .answer')?.textContent.trim();
          if(first && window.coldSent) {
            window.coldVisible={first,seconds:(performance.now()-window.coldSent)/1000};
            observer.disconnect();
          }
        });
        observer.observe(document.querySelector('#wrap'),{childList:true,subtree:true,characterData:true});
      });
      await page.locator('#q').fill('Python 列表用作栈，弹出最后一个元素用哪个方法？');
      await page.locator('#send').click();
      await page.waitForFunction(()=>Boolean(window.coldVisible));
      cold=await page.evaluate(()=>window.coldVisible);
      assert.ok(cold.seconds<60 && !cold.first.includes('请求失败'),JSON.stringify(cold));
      await page.waitForFunction(()=>!document.querySelector('#send').disabled);
      assert.match(await page.locator('.row .card .answer').last().textContent(),/pop/i);
      await page.locator('#clear').click();
    }
    await page.waitForFunction(() => document.querySelector('#statusText').textContent.includes('本地运行'), null,
      {timeout:120000});
    const state = await get('/api/state');
    assert.equal(state.agent.count, 2954);
    assert.equal(state.resident.status, 'ready');
    assert.equal(typeof state.resident.warmup_seconds, 'number');

    const ask = page.waitForResponse(r => r.url().endsWith('/api/agent/ask'));
    await page.getByRole('button', {name:/四位 ALU B02/}).click();
    const lookup = (await (await ask).text()).trim().split('\n').map(JSON.parse).at(-1).result;
    assert.equal(lookup.route, 'lookup');
    assert.deepEqual(lookup.evidence.map(i=>i.id), ['R-K43-B02']);
    assert.match(lookup.answer,/F=0000，Cout=1/);
    await page.waitForFunction(() => !document.querySelector('#send').disabled);
    await page.locator('#clear').click();

    const records = [
      'A1 | 学生独立核对了三个地标，发现第一版图层位置偏移。',
      'A2 | 助教给出坐标系检查表后，学生重新投影，三个地标对齐。',
      'A3 | 目前尚未在另一套图层上独立复验。',
      'B1 | 换底图后学生自行发现一处单位错误。',
      'B2 | 在助教提示下学生改正单位，再次对齐两个地标。',
      'B3 | 还有一个地标未复验。',
      'C1 | 学生独立记录了第三版的残差。',
      'C2 | 教师提醒检查坐标轴后，学生修订了表格。',
      'C3 | 第三版仍未收到教师评分。'
    ];
    await page.locator('#profile summary').click();
    await page.locator('#profileRecords').fill(records.join('\n'));
    const accepted = page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/agent/profile'));
    await page.locator('#profileStart').click();
    const job = await (await accepted).json();
    const status = () => get('/api/agent/profile?id='+job.id);
    let current = await status();
    const deadline = Date.now()+120000;
    while (current.first_token_s === null && current.status !== 'failed' && Date.now()<deadline) {
      await delay(50);
      current = await status();
    }
    assert.ok(current.first_token_s !== null && current.first_token_s<120, JSON.stringify(current));
    assert.equal(current.batches_completed, 0);
    await page.evaluate(() => {
      window.renderTimes=[];
      const observer=new MutationObserver(() => {
        const a=document.querySelector('.row .card:not(.pending) .answer');
        if(a?.textContent.trim() && a.textContent !== window.renderTimes.at(-1)?.text) {
          window.renderTimes.push({text:a.textContent,at:performance.now()});
        }
      });
      observer.observe(document.querySelector('#wrap'), {childList:true,subtree:true,characterData:true});
      document.querySelector('#composer').addEventListener('submit',()=>{window.sentAt=performance.now()},{once:true,capture:true});
    });
    const streamed = page.waitForResponse(r=>r.url().endsWith('/api/agent/ask'));
    await page.locator('#q').fill('使用 Python 列表实现后进先出，弹出栈顶时调用哪个列表方法？请用一句话解释。');
    await page.locator('#send').click();
    const stream = await streamed;
    await page.waitForFunction(()=>window.renderTimes.length>0);
    const during = await status();
    const events=(await stream.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)));
    const answer=events.at(-1).result;
    const chunks=events.filter(x=>x.type==='delta');
    assert.ok(chunks.length>1);
    assert.equal(chunks.map(x=>x.text).join('').trim(),answer.answer);
    assert.equal(answer.route,'model');
    assert.match(answer.answer,/pop/i);
    assert.ok(answer.prompt_tokens<=1024);
    assert.equal(during.batches_completed,1,JSON.stringify(during));
    await page.waitForFunction(()=>!document.querySelector('#send').disabled);
    const visible=await page.evaluate(()=>({
      seconds:(window.renderTimes[0].at-window.sentAt)/1000,
      first:window.renderTimes[0].text, visibleUpdates:window.renderTimes.length
    }));
    assert.ok(visible.visibleUpdates>1 && visible.first.length<answer.answer.length && visible.seconds<60);
    await page.waitForFunction(()=>!document.querySelector('#profileStart').disabled, null, {timeout:150000});
    const final=await status();
    assert.equal(final.status,'completed',JSON.stringify(final));
    assert.equal(final.batches_completed,3);
    assert.deepEqual([...new Set(final.observations.map(x=>x.source[0]))].sort(),['A','B','C']);
    assert.match(await page.locator('#profileResult').innerText(),/待复核/);
    console.log(JSON.stringify({ready:state.resident,cold,lookup:lookup.answer,
      chat:{...visible,modelTTFT:answer.model_ttft,total:answer.total_seconds,input:answer.prompt_tokens,
            output:answer.gen_tokens,answer:answer.answer},
      background:{first:final.first_token_s,total:final.elapsed_s,batches:final.batches_completed,
                  completedAtChatFirstText:during.batches_completed,observations:final.observations.length}},null,2));
  } finally { await browser.close(); }
}
verify(process.argv[2] || 'http://127.0.0.1:18769').catch(error=>{console.error(error);process.exitCode=1});
