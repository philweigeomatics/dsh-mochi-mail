import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryIntent, deliveryPlan, turnEvidence, usableAddress } from '../lib/delivery.js';

const live='https://play.fictional-studio.dev/orbit';
const prompt={id:'p',role:'user',source:{kind:'user'}};
const fetchPair=(code=200, name='web_fetch', isError=false)=>[
  {role:'assistant',content:[{type:'tool-call',id:'f',name}]},
  {role:'user',source:{kind:'tool',callId:'f'},content:[{type:'tool-result',toolCallId:'f',isError,
    content:[{type:'text',text:'Fetched '+live+' (HTTP '+code+')\n\nOther: https://bad.fictional-studio.dev'}]}]},
];

test('classify the signed ask, not the transport subject, a project name or incidental mentions',()=>{
  for(const [instructions,expected] of [
    ['Build me a native LinkedIn connector. Report the setup steps.','technical'],
    ['Please customise the Harness software.','technical'],
    ['Workspace: Software\nWrite an Excel model for a gaming company.','documents'],
    ['Prepare a consulting report on the software industry.','documents'],
    ['Could you create a slide deck about app trends?','documents'],
    ['Create a PDF viewer app.','app'],
    ['Use DeepSeek Harness to build me a web application.','app'],
    ['Build a game for my phone. Link only.','game'],
    ['Build me a game, no attachments.','game'],
    ['Create a Word document about a game.','documents'],
    ['Review this PDF and tell me about the strategy.','summary'],
    ['Gather 2026 tax records from email attachments and receipts, then create an Excel index locally.','summary'],
    ['帮我开发一个手机游戏','game'],
    ['请制作报告，研究软件行业。','documents'],
  ]) assert.equal(deliveryIntent({title:'Build a game',instructions}),expected,instructions);
  assert.equal(deliveryPlan({title:'Send a PDF',instructions:'What is on my calendar?'},'Two meetings.',true).allowFiles,false);
});

test('agent judgment works on an open-ended request but cannot override a no-file or tax instruction',()=>{
  const output='The valuation is ready.\nMochi-Delivery: documents';
  assert.equal(deliveryPlan({instructions:'Finish my client package.'},output,true).allowFiles,true);
  for (const instructions of ['Finish the report. Summary only.', 'No attachments. Make a report.',
    'Organize 2026 tax invoices and prepare a report locally.','Customize my Harness.', 'Build a game from the PDF.',
    'Build me a web app that can export a PDF.']) {
    assert.equal(deliveryPlan({instructions},output,true).allowFiles,false,instructions);
  }
  const task={instructions:'Build a game and send me a separate PDF guide.'};
  assert.equal(deliveryPlan(task,output,true).allowFiles,true);
  assert.equal(deliveryPlan(task,output,false).allowFiles,false);
  assert.equal(deliveryPlan(task,'Done.\nMochi-Delivery: summary',true).allowFiles,false);
  assert.equal(deliveryPlan({...task,instructions:'Build the connector. Also prepare an Excel workbook.'},output,true).allowFiles,true);
});

test('only a successful paired web_fetch in the current task counts, not a quoted, stale or echoed URL',()=>{
  const success=fetchPair();
  assert.deepEqual([...turnEvidence([prompt,...success],'p')],[live]);
  for(const messages of [
    [...success,prompt],[prompt,success[1]],[prompt,...fetchPair(404)],[prompt,...fetchPair(200,'pwsh')],
    [prompt,...fetchPair(200,'web_fetch',true)],[prompt,{...prompt,id:'manual'},...success],
    [prompt,...success,...fetchPair(503)],
  ]) assert.equal(turnEvidence(messages,'p').size,0);
  assert.equal(turnEvidence([prompt,...success],'not-found').size,0);
});

test('software opens at a checked address, with no source fences, local path, delivery controls or duplicate link',()=>{
  const task={instructions:'Build an interactive dashboard.'};
  const plan=deliveryPlan(task,'[Open the dashboard]('+live+')\nCharts added.\n~~~js\nconst app = 1;\n~~~\nC:\\dev\\app\nMochi-Delivery: app',true,new Set([live]));
  assert.equal(plan.text,'Open: '+live+'\n\nCharts added.');
  assert.equal(plan.allowFiles,false);
  const play=deliveryPlan({instructions:'Build me a game, link only.'},'Done.\nMochi-Link: '+live,true,new Set([live]));
  assert.equal(play.text,'Play: '+live);
  const missing=deliveryPlan(task,'Open: '+live+'\nMochi-Delivery: app',true);
  assert.equal(missing.linkPending,true);
  assert.doesNotMatch(missing.text,/https?:/);
  assert.equal(deliveryPlan(task,'Open: '+live,false,new Set([live])).link,'');
});

test('unsafe links stay out, even if present in tool results or the final prose',()=>{
  for(const raw of [
    'file:///C:/game/index.html','http://play.fictional-studio.dev/','https://localhost:4123',
    'https://192.168.0.2:3456','https://[::1]/','https://127.0.0.1.nip.io','https://intranet.local/',
    'https://user:pass@play.fictional-studio.dev/','https://github.com/dev/repo','https://raw.githubusercontent.com/x',
    live+'?token=private',live+'#access_token=private',live+'?%73ig=private',live+'?X-Amz-Signature=private',
    live+'.zip',live+'.js',live+'.exe',live+'/login',live+'/%64ownload',
  ]) {
    assert.equal(usableAddress(raw),'',raw);
    const plan=deliveryPlan({instructions:'Build a game.'},'Open: '+raw+'\nMochi-Link: '+raw,true,new Set([raw]));
    assert.equal(plan.linkPending,true);
    assert.doesNotMatch(plan.text,/https?:|private|file:\/\/|127\.0\.0\.1/);
  }
});
