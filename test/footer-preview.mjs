// Local visual QA: use DSH's own sidebar, mock its other slots and the activity
// response. No DSH cookies, account credentials or real mailbox data are used.
// Set MOCHI_UI_DEPS as in mascot.mjs, then node test/footer-preview.mjs --serve.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

function demo() {
  const React=require('react'),h=React.createElement;
  const slots={},locale={};
  const ctx={effect:fn=>fn(),get:()=>({}),slots:{
    inject:(_s,fn)=>fn(),register:(spec,component)=>{slots[spec.name]=component;return ()=>{};},
    entriesOfSlot:()=>[],subscribe:()=>()=>{},
  },locale:{
    register:(ns,lang,labels)=>{if(lang==='en'||lang.en)locale[ns]=labels||lang.en;return ()=>{};},
    bind:ns=>key=>locale[ns][key]||key,subscribe:()=>()=>{},
  }};
  const glyph=({size})=>h('svg',{width:size,height:size,viewBox:'0 0 20 20'},
    h('rect',{x:2,y:3,width:16,height:14,rx:3,fill:'none',stroke:'currentColor',strokeWidth:1.5}),
    h('path',{d:'M8 3V17',stroke:'currentColor',strokeWidth:1.5}));
  libs['@deepseek-ai/dsh-client-ui-primitives']={Tooltip:({children})=>children,FishLogo:glyph,IconPanelLeftOutline16:glyph,IconNewChatOutline16:glyph};
  libs['@deepseek-ai/dsh-client-ui-slots']={resolveSlotLabel:x=>x};
  libs['@deepseek-ai/dsh-client-store']={createSnapshotStore:s=>({getSnapshot:()=>s})};
  window.__ModuleLoader__={load:def=>def.factory(require).apply(ctx)};
  let activity={active:0,queued:0};
  window.fetch=async (url,opts)=>{
    if(url!=='/api/mochi-mail'||JSON.parse(opts.body).action!=='activity')throw Error('Unexpected request');
    return {json:async()=>({ok:true,value:activity})};
  };
  window.runPreview=()=>{
    function Frame(){
      const [collapsed,collapse]=React.useState(false),[account,show]=React.useState(true);
      const [page,go]=React.useState('New Session'),[clicks,increment]=React.useState(0);
      const ui=(label,action,props={})=>h('button',{type:'button',onClick:action,...props},label);
      const state=(active,queued=0)=>{activity={active,queued};document.dispatchEvent(new Event('visibilitychange'));};
      const renderSlot=(name,{wide},opts)=>{
        let children=opts?.fallback;
        if(name==='sidebar.brand.name') children='DeepSeek Harness';
        if(name==='sidebar.workspaces') children=wide?ui('Project chat',()=>go('Project chat')):null;
        if(name==='sidebar.footer.action')children=h(React.Fragment,null,
          ui(wide?'Plugins':'P',()=>go('Plugins'),{className:'mock-control'}),h(slots[name],{wide}));
        if(name==='sidebar.settings')children=h(React.Fragment,null,
          account && wide && ui(h('span',null,'Signed in to DeepSeek'),()=>increment(n=>n+1),{className:'mock-control account'}),
          ui(wide?'Settings':'S',()=>go('Settings'),{className:'mock-control'}));
        return h('div',{'data-slot':name,style:{display:'contents'}},children);
      };
      return h(React.Fragment,null,
        h('aside',{style:{width:collapsed?56:265}},h(slots.sidebar,{width:265,collapsed,
          t:ctx.locale.bind('sidebar'),startSession:()=>go('New Session'),selectPanel:go,toggleSidebar:()=>collapse(!collapsed),
          usePanels:()=>[],usePanelInfo:()=>({}),renderSlot})),
        h('main',null,h('h3',null,page),h('div',null,'Account clicks: '+clicks),
          ui('Idle',()=>state(0)),ui('Working',()=>state(1)),ui('Queue',()=>state(0,2)),
          ui('Multiple',()=>state(3,1)),ui('Toggle account',()=>show(x=>!x)),ui('Dark mode',()=>document.body.classList.toggle('dark'))));
    }
    require('react-dom/client').createRoot(document.getElementById('demo')).render(h(Frame));
  };
}

if(process.argv.includes('--serve')){
  const deps=join(process.env.MOCHI_UI_DEPS,'node_modules');
  const pkg=join(homedir(),'.dsh/profiles/node_modules/@deepseek-ai/dsh-client-ui-sidebar/lib/client.js');
  const modules=['react','react/jsx-runtime','scheduler','react-dom','react-dom/client'].map(name=>{
    const file=join(deps,name.split('/')[0],'cjs',name.replace('/','-')+'.production.js');
    return '(function(exports,require){'+readFileSync(file,'utf8')+'\n})(libs['+JSON.stringify(name)+']={},require);';
  });
  const script=['const libs={},require=id=>libs[id];',...modules,'('+demo.toString()+')();',
    readFileSync(pkg,'utf8'),readFileSync(new URL('../client.js',import.meta.url),'utf8'),'runPreview();'].join('\n');
  const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mochi sidebar test</title>'+
    '<style>body{margin:0;font:14px system-ui;--dsw-specific-sidebar-fill:#f7f8fa;--dsw-alias-label-primary:#24252b;--dsw-alias-label-secondary:#666d7b;--dsw-alias-brand-primary:#3767df;color:var(--dsw-alias-label-primary)}'+
    '.dark{background:#15171c;--dsw-specific-sidebar-fill:#24272c;--dsw-alias-label-primary:#fff;--dsw-alias-brand-primary:#85a6ff;--dsw-alias-label-secondary:#aaa}#demo{display:flex;height:min(660px,100dvh)}aside{flex:none}main{min-width:0;padding:8px;overflow-wrap:anywhere}button{font:inherit;cursor:pointer}aside button{background:none;border:none;color:inherit}main button{max-width:100%;margin:6px 0;display:block}'+
    '.mock-control{width:100%;display:flex;align-items:center;height:42px;padding:0 8px;border-radius:10px;gap:6px}.mock-control:hover{background:#8882}.account{font-size:13px;background:#8881}aside[style*="56px"] .mock-control{justify-content:center;width:36px}</style>'+
    '<div id="demo"></div><script src="/fixture.js"></script>';
  const server=createServer((req,res)=>{
    if(!['/','/fixture.js'].includes(req.url)){res.writeHead(204);res.end();return;}
    res.setHeader('content-type',req.url==='/'?'text/html;charset=utf-8':'application/javascript;charset=utf-8');
    res.setHeader('cache-control','no-store');
    res.end(req.url==='/'?html:script);
  });
  server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
  process.stdin.once('data',()=>server.close());
  setTimeout(()=>process.exit(0),600000).unref();
}
