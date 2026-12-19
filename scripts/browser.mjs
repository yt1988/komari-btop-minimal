import { chromium, webkit } from 'playwright';
import { readFile } from 'node:fs/promises';

import assert from 'node:assert/strict';

const engine = process.argv.includes('webkit') ? webkit : chromium;

const scenario = process.argv.includes('detail') ? 'detail' : 'home';
const stress = process.argv.includes('stress');
const hours = Number(process.env.SOAK_HOURS || (stress ? 24 : 0.1));
const dir = '../dist/';
const now = Date.UTC(2026, 11, 8, 1);
const mount = process.env.TEST_MOUNT ?? '';
const pageUrl = 'http://theme.test'+mount;
const browser = await engine.launch();

try {
  const page = await browser.newPage({viewport:{width:1470,height:850},locale:'zh-CN'});
  const errors = [];
  page.on('pageerror', error=>errors.push(error.message));
  // Accelerated stress uses a deterministic in-page timer queue. Run the
  // shorter Playwright clock suite separately for input, paint and reconnects.
  if (stress) {
    await page.addInitScript(start=>{
      let t=start, seq=0;
      const timers=new Map();
      const schedule=(cb,delay,interval)=>{timers.set(++seq,{cb,at:t+delay,interval});return seq};
      Date.now=()=>t;
      window.setInterval=(cb,delay)=>schedule(cb,delay,delay);
      window.setTimeout=(cb,delay=0)=>schedule(cb,delay,0);
      window.clearInterval=window.clearTimeout=id=>timers.delete(id);
      window.advance=async delta=>{
        const end=t+delta;
        for (;;) {
          const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
          if(!next||next[1].at>end)break;
          const [id,task]=next;
          t=task.at;
          if(task.interval) task.at+=task.interval;
          else timers.delete(id);
          task.cb();
          for(let i=0;i<30;i++)await Promise.resolve();
        }
        t=end;
      };
    },now);
  } else {
    await page.clock.install({time:new Date(now)});
    await page.clock.pauseAt(new Date(now+1));
  }
  await page.addInitScript(({count,stress,mount}) => {
    window.metrics={loads:0,frames:0,opens:0,closes:0,metadata:0,history:0,clockFormats:0,intlFormats:0,chartBuilds:0};
    const clock = Date.prototype.toLocaleTimeString;
    Date.prototype.toLocaleTimeString = function (...args) {metrics.clockFormats++; return clock.apply(this,args);};
    Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
      construct(original,args) {metrics.intlFormats++; return Reflect.construct(original,args);}
    });
    const create = document.createElementNS;
    document.createElementNS=function(ns,tag,...args) {
      if (tag==='svg') metrics.chartBuilds++;
      return create.call(this,ns,tag,...args);
    };
    const nodes=Array.from({length:count},(_,index)=>({uuid:'node-'+index,name:'Node '+index,region:'JP',group:index%2?'odd':'even',weight:index,traffic_limit:2*1024**4,traffic_limit_type:'max'}));
    window.WebSocket=class extends EventTarget {
      static OPEN=1;
      readyState=0;
      constructor(endpoint) {
        if (new URL(endpoint).pathname !== mount+'/api/clients') throw new Error('Incorrect socket URL');
        super();
        queueMicrotask(()=>{
          if (this.readyState===3)return;
          this.readyState=1;
          metrics.opens++;
          this.dispatchEvent(new Event('open'));
        });
      }
      send(message) {
        if (window.interrupted) return;
        const i=++metrics.frames, uuid=message.split(' ')[1], selected=nodes.filter(n=>!uuid||n.uuid===uuid);
        const data=Object.fromEntries(selected.map((n,index)=>[n.uuid,{
          cpu:{usage:(i+index)%100},ram:{used:470*1024**2+(i%12)*1024**2,total:1024**3},disk:{used:125*1024**3,total:256*1024**3},
          network:{down:1000+i%100*100,up:6000+i%200*50,totalUp:5*1024**3+i*6500,totalDown:15*1024**3+i*8000},updated_at:window.freeze && index===1 ? 1700000000000 : Date.now(),
        }]));
        queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({status:'success',data:{online:selected.map(n=>n.uuid).filter(id=>!window.freeze || id!=='node-2'), data}})})));
      }
      close() {
        this.readyState=3;
        metrics.closes++;
        queueMicrotask(()=>this.dispatchEvent(new Event('close')));
      }
    };
    const fetchOriginal=window.fetch;
    window.fetch=async (input,init) => {
      const reply = data => stress ? {ok:true,json:async()=>data} : Response.json(data);
      const standard = data => reply({status:'success',data});
      const url = new URL(input,location.href);
      if (!url.pathname.startsWith(mount+'/api/')) throw new Error('Incorrect API URL');
      url.pathname=url.pathname.slice(mount.length);
      if(url.pathname==='/api/nodes'){metrics.metadata++;return standard(nodes);}
      if(url.pathname==='/api/public')return standard({sitename:'Soak'});
      if(url.pathname==='/api/task/ping')return standard(Array.from({length:4},(_,i)=>({id:i+1,name:'Target '+(i+1),interval:60,clients:nodes.map(n=>n.uuid)})));
      if(url.pathname==='/api/records/load') {
        if (url.searchParams.get('load_type') !== 'cpu') throw new Error('Expected CPU projection');
        metrics.loads++;
        const minutes=url.searchParams.get('hours')==='24'?5:1;
        return standard({records:Array.from({length:288},(_,i)=>({time:Date.now()-i*minutes*60_000}))});
      }
      if(url.pathname==='/api/rpc2') {
        metrics.history++;
        const {params}=JSON.parse(init.body);
        const end=Math.floor(Date.now()/60_000)*60_000;
        const start=end-params.hours*3_600_000;
        const points=480, interval_seconds=params.hours * 3600 / points;
        const series=(params.metric_keys ?? [params.metric_key]).flatMap(metric_key =>
          Array.from({length:metric_key.startsWith('ping.') ? 4 : 1},(_,i)=>({
          metric_key,
          tags:{task_id:i+1},
          interval_seconds,
          points:Array.from({length:points},(_,j)=>({
            time:start+j*interval_seconds*1000,
            count:3,
            value:metric_key==='ping.loss'?0:params.aggregation==='stddev'?3:
              metric_key.startsWith('net.') ? (metric_key==='net.in.rate'?2:1)*1024**2*(1+Math.sin(j/17)*0.28+(j%37===0?0.5:0)):
              45+i*20+((Math.floor(end/60_000)+j)%23),
          })),
        })));
        return reply({result:{start,end,interval_seconds,series}});
      }
      return fetchOriginal(input,init);
    };
  }, {count:Number(process.env.NODES || 16),stress,mount});
  let flagRequests = 0;
  await page.route(pageUrl+'/**', async route => {
    const path=new URL(route.request().url()).pathname.slice(mount.length);
    if (path==='/api/public') return route.fulfill({json:{status:'success',data:{sitename:'Soak'}}});
    if (path.startsWith('/flags/')) flagRequests++;
    const file=path==='/'||path.startsWith('/nodes/') ? 'index.html' : path.slice(1);
    const type={html:'text/html',js:'application/javascript',css:'text/css',png:'image/png',svg:'image/svg+xml'}[file.split('.').pop()];
    if (!type) return route.fulfill({status:404});
    return route.fulfill({headers:{'cache-control':'no-store'},body:await readFile(new URL(dir+file,import.meta.url)),contentType:type});
  });
  page.setDefaultTimeout(4000);
  await page.goto(pageUrl+(scenario==='detail'?'/nodes/node-0':'/'));
  await page.locator(scenario==='detail'?'.graph':'.resource-cpu .percent').first().waitFor();
  await page.evaluate(()=>{
    const timestamp=document.querySelector('[data-role="last-update"]');
    window.metrics.timestampReplacements=0;
    new MutationObserver(records=>window.metrics.timestampReplacements+=records.length)
      .observe(timestamp,{childList:true});
  });
  const inspect = () => page.evaluate(() => ({
    ...metrics, dom: document.querySelectorAll('*').length,
    stale: document.querySelector('.header-right').classList.contains('is-stale'),
  }));
  const initial = await inspect();
  const cdp = engine === chromium ? await page.context().newCDPSession(page) : null;
  const memory = async () => {
    if (!cdp) return;
    await cdp.send('HeapProfiler.collectGarbage');
    const {usedSize} = await cdp.send('Runtime.getHeapUsage');
    console.log({usedSize, ...await cdp.send('Memory.getDOMCounters')});
  };
  await memory();
  if (stress) {
    for (let hour=1;hour<=hours;hour++) {
      await page.evaluate(()=>window.advance(3600000));
      const shot=await inspect();
      console.log(hour,shot);
      assert.equal(shot.dom,initial.dom);
      assert.equal(shot.opens,1);
      assert.equal(shot.frames,1200*hour+1);
      assert.equal(shot.chartBuilds,initial.chartBuilds);
      assert.equal(shot.stale,false);
    }
    await memory();
  } else {
    if (scenario === 'detail') {
      await page.evaluate(() => {
        window.graph = document.querySelector('.graph');
        window.probe = document.querySelector('.probe');
        probe.focus();
      });
      await page.mouse.move(520,400);
      await page.clock.runFor(100);
      assert(await page.locator('.graph').getAttribute('data-inspected-timestamp'));
    }
    await page.clock.runFor(hours*3600_000);
    const after = await inspect();
    await memory();
    console.log(engine.name(), scenario, hours, after);
    assert.equal(after.opens,1);
    assert.equal(after.closes,0);
    assert(!after.stale);
    assert.equal(after.dom,initial.dom);
    assert.equal(after.chartBuilds,initial.chartBuilds);
    assert.equal(after.timestampReplacements,0);
    if (scenario === 'detail') {
      assert(await page.evaluate(()=>graph.isConnected && probe===document.activeElement && !!graph.dataset.inspectedTimestamp));
      assert(after.history <= 2 * (1 + Math.floor(hours*30)));
      await page.mouse.click(520,400);
      const stamp = await page.locator('.graph').getAttribute('data-inspected-timestamp');
      assert(stamp);
      await page.clock.runFor(121000);
      assert.equal(await page.locator('.graph').getAttribute('data-inspected-timestamp'),stamp);
      await page.keyboard.press('3');
      assert(await page.evaluate(()=>!document.querySelector('.history-metric').matches(':focus')));
      await page.locator('.byte-graph').waitFor();
      assert.equal(await page.locator('.graph').getAttribute('data-inspected-timestamp'),stamp);
      assert.match(await page.locator('.probe-set').textContent(),/MAX/);
      await page.keyboard.press('j');
      await page.locator('.byte-graph').waitFor();
      assert(page.url().includes('node-1?metric=network'));
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.graph').getAttribute('data-locked'),null);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.locator('.range.active').textContent(),'6h');
      for (const width of [320,390,680,1100,1440]) {
        await page.setViewportSize({width,height:700});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if (process.env.SHOTS) await page.screenshot({path: process.env.SHOTS+'-'+width+'.png', fullPage:true});
      }
      for(let i=0;i<Number(process.env.SWITCHES||0);i++){
        await page.keyboard.press(i%2?'j':'k');
        await page.locator('.graph').waitFor();
      }
    } else {
      const hint = page.getByRole('button',{name:'Keyboard shortcuts'});
      assert(await hint.isVisible());
      assert.equal(await hint.textContent(), '[?]');
      await hint.focus();
      await page.keyboard.press('Enter');
      assert(await page.locator('dialog').isVisible());
      await page.keyboard.press('Escape');
      await hint.evaluate(button=>button.click());
      assert(await page.locator('dialog').isVisible());
      await page.keyboard.press('Escape');
      await page.keyboard.press('?');
      assert(await page.locator('dialog').isVisible());
      await page.keyboard.press('Escape');
      await page.evaluate(()=>window.freeze=true);
      await page.clock.runFor(36000);
      assert.equal(await page.locator('.node-status.stale').count(),1);
      assert.equal(await page.locator('.node-status.offline').count(),1);
      assert.match(await page.title(),/^\(2\)/);
      await page.evaluate(()=>document.querySelector('[data-issue="offline"]').click());
      assert.equal(await page.locator('.row').count(),1);
      await page.evaluate(()=>document.querySelector('[data-issue="offline"]').click());
      await page.evaluate(()=>window.freeze=false);
      await page.clock.runFor(3000);
      assert.equal(await page.locator('.alerts button').count(),0);
      const loaded = () => page.evaluate(()=>Promise.all(Array.from(document.images, image=>image.decode())));
      await loaded();
      const before = flagRequests;
      for (let cycle=0;cycle<3;cycle++) {
        await page.locator('.node-name').first().evaluate(button=>button.click());
        assert(await hint.isVisible());
        assert.equal(await hint.textContent(), '[?]');
        await loaded();
        for (const [key, name] of [['1','CPU'],['2','MEM'],['3','NETWORK'],['4','LATENCY']]) {
          await page.keyboard.press(key);
          const trigger = page.locator('.history-metric');
          assert((await trigger.textContent()).startsWith(name));
          assert(await trigger.evaluate(el=>!el.matches(':focus') && getComputedStyle(el).textDecorationLine==='none'));
        }
        await page.locator('.detail-status:enabled').waitFor();
        await page.keyboard.press('j');
        // The simulated records contain an outage. Wait until both windows
        // have arrived before navigating away, or the request is cancelled.
        await page.locator('.detail-status:enabled').waitFor();
        await loaded();
        await page.keyboard.press('Escape');
        await loaded();
      }
      assert.equal(await page.evaluate(()=>metrics.loads),4,'two record windows per distinct node');
      assert.equal(flagRequests,before,'list/detail routes should reuse loaded flags');
      const search = page.locator('.node-search');
      const clear = page.locator('.search-clear');
      const press = key => page.keyboard.press(key);
      const click = async selector => {
        const box = await page.locator(selector).first().boundingBox();
        await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
      };
      for (const value of ['', '   ']) {
        await press('/');
        await page.keyboard.type(value);
        await press('Enter');
        assert(await search.isHidden());
        assert.equal(new URL(page.url()).pathname,mount+'/');
      }
      await press('/');
      await click('.search-toggle');
      assert(await search.isHidden());
      await press('/');
      await click('[data-group="even"]');
      assert(await search.isHidden());
      await press('/');
      await page.keyboard.type('Node 5');
      await press('Enter');
      assert(await search.isVisible());
      assert.equal(await page.locator('.row').count(),0);
      await click('[data-group="all"]');
      assert.equal(await page.locator('.row').count(),1);
      assert(await clear.isVisible());
      await press('/');
      assert.equal(await search.evaluate(el=>el.selectionEnd-el.selectionStart),6);
      await press('Enter');
      await page.locator('.graph').waitFor();
      assert(await clear.isHidden());
      await press('Escape');
      assert.equal(await search.inputValue(),'Node 5');
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Node 5');
      await click('.search-clear');
      assert(await search.isHidden());
      assert.equal(await search.inputValue(),'');
      await press('/');
      await page.keyboard.type('X');
      await press('Backspace');
      assert(await search.isVisible());
      assert(await clear.isHidden());
      await click('.node-name');
      await page.locator('.graph').waitFor();
      await press('Escape');
      assert(await search.isHidden());
    }
    await page.evaluate(()=>window.interrupted=true);
    await page.clock.runFor(14000);
    assert((await inspect()).stale);
    await page.evaluate(()=>window.interrupted=false);
    await page.clock.runFor(18000);
    const recovered = await inspect();
    assert(!recovered.stale);
    assert.equal(recovered.opens - recovered.closes,1);
  }
  assert(new URL(page.url()).pathname.startsWith(mount+'/'));
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
