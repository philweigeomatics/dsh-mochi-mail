// Optional React integration fixture. Run with "node --test test/mascot.mjs"
// and MOCHI_UI_DEPS pointing to a disposable npm prefix with react, react-dom and jsdom.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';

const load = process.env.MOCHI_UI_DEPS
  ? createRequire(join(process.env.MOCHI_UI_DEPS,'package.json')) : createRequire(import.meta.url);
const code = readFileSync(new URL('../client.js',import.meta.url),'utf8');
const icon = readFileSync(new URL('../icon.svg',import.meta.url),'utf8');
const clean = str => str.replace(/\s+/g,' ').replace(/> </g,'><').trim();

for (const language of ['en','zh']) test('Mochi global footer, account docking, settings and polling: '+language,
  {skip:!process.env.MOCHI_UI_DEPS && 'Set MOCHI_UI_DEPS to a React and jsdom test prefix.'},async t=>{
  const React = load('react'), {act,createElement:h} = React;
  const {JSDOM} = load('jsdom');
  const dom=new JSDOM('<main></main>',{url:'http://localhost/',pretendToBeVisual:true});
  const {window}=dom, {document}=window;
  globalThis.window=window; globalThis.document=document; globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const {createRoot}=load('react-dom/client');
  const root=createRoot(document.querySelector('main'));
  t.after(async()=>{await act(async()=>root.unmount()); dom.window.close();});
  const calls=[], dictionaries={}, slots={}, timers=new Map(), config={autoWorkspace:true,projectWorkspaceIds:'',mailboxAddress:'test@example.org'};
  let state={active:0,queued:0}, offline=false, saved;
  const mockFetch=async(url,options)=>{
    assert.equal(url,'/api/mochi-mail');
    assert.equal(options.headers['x-mochi-mail'],'1');
    const {action,settings}=JSON.parse(options.body);
    calls.push(action);
    if(offline)throw new Error('disconnected');
    if(action==='save_settings'){saved=settings;Object.assign(config,settings);}
    const replies={
      activity:state,
      status:{config,mailbox:config.mailboxAddress,mailboxState:{signedIn:true,account:config.mailboxAddress},mailboxMatches:true,
        availableModes:['mochi'],tasks:[{id:'task-1',title:'Collect receipts',workspaceTitle:'2026 taxes',workspace:'demo',status:'completed',reusedWorkspace:true}]},
      models:{providers:[{id:'example',name:'Offline',models:[{id:'local',name:'Local'}]}]},
      projects:[{id:'w1',title:'Project Cedar',path:'demo-folder'}],save_settings:{ok:true}
    };
    assert.ok(Object.hasOwn(replies,action));
    return {json:async()=>({ok:true,value:replies[action]})};
  };
  const ctx={effect:fn=>fn(), slots:{
    inject:(slot,fn)=>fn(),register:(spec,component)=>{slots[spec.name]=component;return ()=>{};}
  },locale:{
    register:(ns,lang,dict)=>{dictionaries[lang]=dict;return ()=>{};},
    bind:()=>key=>dictionaries[language][key] || dictionaries.en[key] || key
  }};
  window.__ModuleLoader__={load:module=>module.factory(load).apply(ctx)};
  vm.runInNewContext(code,{window,document,fetch:mockFetch,AbortController,setTimeout,clearTimeout,
    setInterval:(fn,ms)=>{timers.set(ms,fn);return ms;},clearInterval:ms=>timers.delete(ms)});
  assert.equal(slots['conversation.session.header.utilities'],undefined);
  const Footer=slots['sidebar.footer.action'],Settings=slots['settings.section'];
  let wide=true,account=false,page='New Session',width=252,clicks=0;
  window.HTMLElement.prototype.getBoundingClientRect=function(){
    return {width:this.classList.contains('account')?width:128,height:41};
  };
  const render=()=>act(async()=>{
    root.render(h(React.Fragment,null,
      h('aside',null,h('footer',null,
        h('div',null,h('div',{'data-slot':'sidebar.footer.action',style:{display:'contents'}},
          h('button',null,'Plugins'),h(Footer,{wide}))),
        h('div',null,h('div',{'data-slot':'sidebar.settings'},
          account && h('button',{className:'account',style:{display:'flex'},onClick:()=>clicks++},
            h('span',null,language==='en'?'Signed in to DeepSeek':'已登录 DeepSeek')),
          h('button',null,'Settings'))))),
      h('section',null,page,h('span',null,'Signed in to DeepSeek')),
      page==='settings' ? h(Settings) : null));
    await tick();
  });
  const badge=()=>document.querySelector('[data-mochi]');
  const refresh=()=>act(async()=>{timers.get(4500)();await tick();});
  await render();
  assert.equal(badge().dataset.mochi,'idle');assert.deepEqual(calls,['activity']);
  assert.equal(badge().dataset.placement,'row');
  assert.equal(document.querySelector('section [data-mochi]'),null);
  account=true;await render();
  assert.ok(document.querySelector('.account [data-placement="account"]'));
  assert.equal(document.querySelectorAll('[data-mochi]').length,1);
  assert.equal(window.getComputedStyle(badge()).pointerEvents,'none');
  await act(async()=>document.querySelector('.account').click());
  assert.equal(clicks,1);
  const initial=badge();
  for (page of ['Chat','Project view','New Session']) {await render();assert.equal(badge(),initial);}
  assert.deepEqual(calls,['activity']);
  wide=false;await render();
  assert.equal(badge().dataset.placement,'rail');
  assert.equal(document.querySelector('.account [data-mochi]'),null);
  wide=true;width=150;await render();
  assert.equal(badge().dataset.placement,'row');
  account=false;await render();
  account=true;width=252;await render();
  assert.equal(badge().dataset.placement,'account');
  assert.equal(badge().querySelector('.mm-busy'),null);
  const source=code.match(/const mascotArt = \`([\s\S]*?)\`;/)[1];
  assert.ok(clean(icon).includes(clean(source)));
  state={active:0,queued:2}; await refresh();
  assert.equal(badge().dataset.mochi,'queued'); assert.equal(badge().querySelector('.mm-busy'),null);
  state={active:3,queued:1};await refresh();
  assert.equal(badge().dataset.mochi,'busy');
  assert.ok(badge().querySelector('svg.mm-busy .mm-star')); assert.ok(badge().querySelector('svg .mm-left'));
  assert.match(badge().title,language==='en'?/3 working · 1 queued/:/正在处理 3 项 · 1 项排队中/);
  assert.match(document.querySelector('.mm-footer-host style').textContent,/prefers-reduced-motion:reduce/);
  assert.equal(badge().querySelector('.mm-count').textContent,'3');
  assert.ok(document.querySelector('.mm-footer-host style').textContent.includes('mm-working-ring'));
  account=false;await render();
  assert.equal(badge().dataset.placement,'row');assert.equal(badge().dataset.mochi,'busy');
  const count=calls.length;
  Object.defineProperty(document,'hidden',{value:true,configurable:true});
  await refresh(); assert.equal(calls.length,count);
  Object.defineProperty(document,'hidden',{value:false,configurable:true});
  offline=true;
  await act(async()=>document.dispatchEvent(new window.Event('visibilitychange')));
  assert.equal(badge().dataset.mochi,'unknown');assert.equal(badge().querySelector('.mm-busy'),null);
  offline=false;await refresh();
  page='settings';await render();
  assert.equal(document.querySelectorAll('[data-mochi="busy"]').length,2);
  assert.ok(document.querySelector('svg[width="76"]'));
  assert.match(document.body.textContent,language==='en'?/New session · 2026 taxes/:/新会话 · 2026 taxes/);
  assert.match(document.body.textContent,/test@example.org/);
  assert.match(document.body.textContent,/Local/);
  assert.ok(!calls.includes('handoff')&&!calls.includes('projects'));
  const details=document.querySelector('details');
  await act(async()=>{details.open=true;details.dispatchEvent(new window.Event('toggle'));await tick();});
  assert.match(details.textContent,/Project Cedar/);
  await act(async()=>details.querySelector('input').click());
  const save=[...document.querySelectorAll('button')].find(el=>el.textContent===dictionaries[language].save);
  await act(async()=>{save.click();await tick();});
  assert.equal(saved.projectWorkspaceIds,'w1');
  const before=calls.filter(x=>x==='activity').length;
  state={active:0,queued:0};await refresh();
  assert.equal(calls.filter(x=>x==='activity').length,before+1);
  assert.equal(document.querySelectorAll('[data-mochi="idle"]').length,2);
  await act(async()=>root.render(null));
  assert.equal(timers.size,0);
});
