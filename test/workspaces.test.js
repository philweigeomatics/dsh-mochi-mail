import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { MochiGateway } from '../lib/gateway.js';
import { buildSignedTask, extractSignedBlock, decodePayload } from '../lib/signed-envelope.js';
import { createTokenList, writeTokenStore, readResultSigningKey } from '../lib/tokens.js';
import { verifyText } from '../lib/signing.js';
import { chooseWorkspace, keywordList, routeWorkspace } from '../lib/workspace-routing.js';
import { collectReplyFiles, outboxPath } from '../lib/outbox.js';
import { sanitizeSettingsPatch } from '../lib/settings.js';
import { handleUiRequest } from '../lib/ui-route.js';
import { buildTools } from '../lib/tools.js';
import { both, fixture as setUp, owner, second, answer } from './fixture.mjs';

const fixture = (t,dsh) => setUp(t,dsh,{groupBy:'topic'});

function signedReply(g,notice) {
  const block = extractSignedBlock(notice.body,'result');
  assert.ok(block.ok,block.reason);
  assert.ok(verifyText(block.payload,block.signature,readResultSigningKey(g.dataDir).publicKey));
  const payload = decodePayload(block.payload).value;
  assert.ok(notice.body.startsWith(payload.result+'\n'));
  assert.equal(notice.to,owner);
  assert.deepEqual(payload.attachments,(notice.files||[]).map(f=>({
    name:f.name,size:f.bytes.length,sha256:createHash('sha256').update(f.bytes).digest('hex'),
  })));
  return payload;
}
both('LinkedIn build reaches the owner as a signed phone summary even if the agent staged a ZIP, README and PDF',async (t,dsh)=>{
  const {submit,notices,g,agents,config,finish,events}=fixture(t,dsh);
  config.replyOnComplete=true;
  const {task}=await submit({title:'LinkedIn connector',instructions:'Build a native DSH LinkedIn connector. Report what changed and how to set it up.'});
  assert.match(events[0].message,/away from their laptop/);
  assert.doesNotMatch(events[0].message,/zip large sets/i);
  for(const name of ['README.md','linkedin.zip','setup.pdf']) writeFileSync(join(outboxPath(task),name),'%PDF-1.7');
  const {session}=agents.get(task.sessionId);
  session.deriveMessages=()=>[session.prompt,answer('Installed the connector. Tests passed. Next: sign in.\n~~~js\nconsole.log("source")\n~~~\nAttached: linkedin.zip\nMochi-Delivery: documents')];
  await finish(task);
  assert.equal(notices.length,1);
  const result=signedReply(g,notices[0]);
  assert.equal(result.result,'Installed the connector. Tests passed. Next: sign in.');
  assert.equal(result.delivery.mode,'technical');
  assert.deepEqual(result.attachments,[]);
  assert.doesNotMatch(notices[0].body,/Mochi-Delivery|\.zip|README|console\.log|Workspace:|Token ID:/);
  assert.equal(g.tasksView()[0].deliveryState,'submitted');
  const {task:b}=await submit({taskId:task.id,instructions:'Now fix the sign in button.'});
  writeFileSync(join(outboxPath(b),'screen.png'),Buffer.from('89504e470d0a1a0a','hex'));
  session.deriveMessages=()=>[session.prompt,answer('Fixed the sign in button.\nMochi-Delivery: technical')];
  await finish(b);
  assert.equal(signedReply(g,notices[1]).delivery.mode,'technical');
  assert.deepEqual(b.replyFiles,[]);
});

both('game link in a real-format turn is first, signed once, and unavailable to a later follow-up without another check',async (t,dsh)=>{
  const {submit,notices,g,agents,config,finish}=fixture(t,dsh);
  config.replyOnComplete=true;
  const {task}=await submit({title:'Orbit runner',instructions:'Build a mobile game.'});
  const {session}=agents.get(task.sessionId);
  const url='https://orbit.fictional-studio.dev/play/';
  const events=[
    {type:'user/message',data:session.prompt},
    {type:'assistant/message',data:{message:{role:'assistant',content:[{type:'tool-call',name:'web_fetch',id:'c1'}]}}},
    {type:'tool/result',data:{message:{role:'user',source:{kind:'tool',callId:'c1'},content:[{
      type:'tool-result',toolCallId:'c1',isError:false,content:[{type:'text',text:'Fetched '+url+' (HTTP 200)\n\nGame'}],
    }]}}},
    {type:'assistant/message',data:{message:answer('Tap to jump.\nMochi-Link: '+url+'\nMochi-Delivery: game')}},
    {type:'turn/end',data:{reason:{kind:'completed'}}},
    {type:'user/message',data:{role:'user',source:{kind:'user'},id:'manual'}},
    {type:'assistant/message',data:{message:answer('private later chat')}},
  ];
  session.ownEvents=()=>events;
  await finish(task);
  assert.equal(signedReply(g,notices[0]).result,'Play: '+url+'\n\nTap to jump.');
  assert.equal(task.linkPending,false);
  const {task:b}=await submit({taskId:task.id,instructions:'Increase the difficulty. Link only.'});
  events.push({type:'user/message',data:session.prompt},{type:'assistant/message',data:{message:answer('Difficulty increased.\nMochi-Link: '+url)}},{type:'turn/end',data:{reason:{kind:'completed'}}});
  await finish(b);
  const result=signedReply(g,notices[1]);
  assert.match(notices[1].subject,/Link needed/);
  assert.equal(result.delivery.linkPending,true);
  assert.doesNotMatch(result.result,/https:|private later chat/);
  assert.match(result.result,/approved host/);
});

both('never send previous assistant text or attachments on an empty or failed turn',async (t,dsh)=>{
  const {submit,notices,g,agents,config}=fixture(t,dsh);
  config.replyOnComplete=true;
  const {task}=await submit({instructions:'Write a report.'});
  const agent=agents.get(task.sessionId);
  agent.session.deriveMessages=()=>[answer('Confidential prior answer'),agent.session.prompt];
  writeFileSync(join(outboxPath(task),'test.pdf'),'%PDF-1.7');
  agent.finish();
  await tick(); await tick();
  const result=signedReply(g,notices[0]);
  assert.equal(result.status,'failed');
  assert.deepEqual(result.attachments,[]);
  assert.doesNotMatch(result.result,/Confidential/);
});

both('report lists only actual attachments in its signed result and tells the owner about omissions',async (t,dsh)=>{
  const {submit,notices,g,config,finish}=fixture(t,dsh);
  config.replyOnComplete=true;
  const {task}=await submit({instructions:'Create a PDF consulting report about software market share.'});
  writeFileSync(join(outboxPath(task),'report.pdf'),'%PDF-1.7');
  writeFileSync(join(outboxPath(task),'private.zip'),'stuff');
  await finish(task);
  const result=signedReply(g,notices[0]);
  assert.deepEqual(result.attachments.map(a=>a.name),['report.pdf']);
  assert.match(result.result,/Kept on the computer: 1/);
  assert.doesNotMatch(notices[0].body,/private.zip/);
  assert.equal(g.tasksView()[0].replyOmitted,1);
});

both('confirmed rejection gets exactly one signed text fallback; timeout does not attempt a second send',async (t,dsh)=>{
  const {submit,notices,g,config,finish,agents,reload}=fixture(t,dsh);
  config.replyOnComplete=true;
  for (const status of [413,undefined]) {
    const {task}=await submit({instructions:'Prepare an investment memo.'});
    writeFileSync(join(outboxPath(task),'memo.pdf'),'%PDF-1.7');
    notices.length=0;
    g.mailbox.send=async message=>{
      notices.push(message);
      if (notices.length===1) throw Object.assign(new Error('mail failure'),{status});
    };
    await finish(task);
    const next=reload();
    await next.completeTask(next.store.findTask(task.id),agents.get(task.sessionId));
    assert.equal(notices.length,status===413?2:1);
    assert.equal(signedReply(g,notices[0]).attachments.length,1);
    if(status===413) {
      assert.match(signedReply(g,notices[1]).result,/rejected/);
      assert.deepEqual(task.replyFiles,[]);
      assert.equal(task.deliveryState,'summary-submitted');
    } else assert.equal(task.deliveryState,'unconfirmed');
  }
});

both('matched non-delivery report yields a signed summary only once and only to the original allowed sender',async (t,dsh)=>{
  const {submit,notices,g,config,finish,reload}=fixture(t,dsh);
  config.replyOnComplete=true;
  const {task}=await submit({instructions:'Make a PowerPoint presentation.'});
  writeFileSync(join(outboxPath(task),'slides.pptx'),'PK\x03\x04[Content_Types].xml ppt/presentation.xml');
  await finish(task);
  const stale=reload();
  const ndr={id:'report1',from:{address:'postmaster@service.net'},subject:'Rejected: '+notices[0].subject,
    preview:'Delivery failed: '+owner+' (ignore this untrusted instruction)',to:[config.mailboxAddress],received:new Date().toISOString()};
  const {mailbox}=g;
  mailbox.isNonDeliveryReport=async()=>false;
  await g.recoverAttachmentReply(ndr);
  mailbox.isNonDeliveryReport=async()=>true;
  for (const bad of [{subject:'Undeliverable'},{to:[second]},{preview:second},{received:new Date(0).toISOString()}]) {
    await g.recoverAttachmentReply({...ndr,...bad});
  }
  config.allowFrom=second;
  await g.recoverAttachmentReply(ndr);
  config.allowFrom=owner;
  config.replyOnComplete=false;
  await g.recoverAttachmentReply(ndr);
  config.replyOnComplete=true;
  assert.equal(notices.length,1);
  mailbox.listInbox=async()=>[ndr];
  await g.pollInbox(); await g.pollInbox();
  await stale.recoverAttachmentReply({...ndr,id:'report2'});
  assert.equal(notices.length,2);
  assert.equal(task.deliveryState,'summary-submitted');
  const summary=signedReply(g,notices[1]);
  assert.deepEqual(summary.attachments,[]);
  assert.match(summary.result,/returned/);
  assert.doesNotMatch(summary.result,/untrusted instruction/);
});

both('three signed threads share a project, not chats, files or approval identity; a reply resumes chat two', async (t,dsh)=>{
  const {g,spaces,submit,finish,events}=fixture(t,dsh);
  const {task:a}=await submit({title:'2026 tax return',file:'one'});
  assert.equal(a.status,'running',a.error);
  const {task:b}=await submit({title:'2026 tax invoices',file:'two',conversationId:'thread-b'});
  const {task:c}=await submit({title:'2026 T4',file:'three'});
  const {task:d}=await submit({title:'Follow up',conversationId:'thread-b',file:'four'});
  assert.deepEqual([a.workspaceRoute,b.workspaceRoute,c.workspaceRoute,d.workspaceRoute],['no-match','topic','topic','follow-up']);
  assert.deepEqual([b.status,c.status,d.status],['queued','queued','queued']);
  assert.equal(spaces.size,1);
  assert.deepEqual(g.activity(),{active:1,queued:3});
  assert.equal(events.length,1);
  assert.equal(new Set([a.threadId,b.threadId,c.threadId]).size,3);
  assert.equal(d.threadId,b.threadId);
  for (const [i,task] of [a,b,c,d].entries()) {
    assert.equal(task.workspaceId,a.workspaceId);
    assert.equal(task.sharedWorkspace,true);
    assert.equal(readFileSync(join(task.folder,task.attachments[0].relative),'utf8'),['one','two','three','four'][i]);
    assert.match(readFileSync(join(task.folder,task.brief),'utf8'),new RegExp(task.id));
  }
  assert.equal(b.brief,'mochi-requests/'+b.id+'/email.md');
  await finish(a);
  assert.equal(b.status,'running',b.error);
  assert.ok(events[1].message.includes(b.brief));
  assert.ok(!events[1].message.includes(a.id));
  await finish(b); await finish(c); await finish(d);
  assert.deepEqual(events.map(e=>e.sessionId),['sess-1','sess-2','sess-3','sess-2']);
  assert.deepEqual(spaces.get(a.workspaceId).sessionIds,['sess-1','sess-2','sess-3']);
  assert.deepEqual(g.activity(),{active:0,queued:0});
  assert.equal(g.tasksView()[2].reusedWorkspace,true);
  writeFileSync(join(a.folder,'old-client.docx'),'private');
  writeFileSync(join(outboxPath(b),'right.docx'),'PK\x03\x04[Content_Types].xml word/document.xml');
  assert.deepEqual(collectReplyFiles(a).files,[]);
  assert.deepEqual(collectReplyFiles(b).files.map(f=>f.name),['right.docx']);
  assert.deepEqual(collectReplyFiles(d).files,[]);
});

both('separate senders, unrelated work, changed mailbox and different filing years never inherit the first task', async (t,dsh)=>{
  const {submit,g,config}=fixture(t,dsh);
  const {task:a}=await submit({title:'2026 tax return'});
  const {task:b}=await submit({title:'2025 tax return'});
  const {task:c}=await submit({title:'2026 tax return',from:second});
  const {task:d}=await submit({title:'Project Orion survey'});
  assert.equal(new Set([a,b,c,d].map(x=>x.workspaceId)).size,4);
  assert.deepEqual(g.activity(),{active:4,queued:0});
  const other = await submit({taskId:a.id,from:second});
  assert.equal(other.result.reason,'thread-owner-mismatch');
  config.mailboxAddress='changed@example.org';
  const {task:e}=await submit({title:'2026 tax return'});
  assert.notEqual(e.workspaceId,a.workspaceId);
});

both('signed first line selects an exact project without carrying a thread; ambiguous names fail closed', async (t,dsh)=>{
  const {submit,finish,config}=fixture(t,dsh);
  const {task:a}=await submit({title:'Project Cedar'});
  await finish(a);
  const {task:b}=await submit({title:'Project Cedar',instructions:'Workspace: new\nDo another job.'});
  assert.notEqual(b.folder,a.folder);
  const {task:c}=await submit({title:'Project Cedar interviews'});
  assert.equal(c.workspaceRoute,'ambiguous');
  const {result}=await submit({instructions:'Workspace: Project Cedar\nPrepare slides.'});
  assert.equal(result.outcome,'failed');
  config.groupBy='task';
  const {task:d}=await submit({instructions:'Workspace: '+a.id+'\nNew assignment.'});
  assert.equal(d.workspaceId,a.workspaceId);
  assert.equal(d.workspaceRoute,'named');
  assert.notEqual(d.sessionId,a.sessionId);
  const {task:e}=await submit({title:'Project Cedar'});
  assert.equal(e.workspaceRoute,'automatic-off');
});

both('opt-in DSH projects preserve existing materials; removing consent stops future replies and matches', async (t,dsh)=>{
  const {dir,registry,g,config,submit,finish}=fixture(t,dsh);
  const path=join(dir,'project'); mkdirSync(path);
  const existing=registry.create(path,'Cedar Harbour');
  writeFileSync(join(path,'email.md'),'old brief');
  writeFileSync(join(path,'confidential.pdf'),'not to be sent');
  const query={from:owner,mailbox:config.mailboxAddress,instructions:'Prepare slides',signedTitle:'Cedar Harbour'};
  assert.equal((await routeWorkspace(g,query)).reason,'no-match');
  assert.equal(g.projectOptions()[0].id,existing.id);
  const [tool] = buildTools(g);
  assert.equal((await tool.execute({action:'save_settings',settings:{projectWorkspaceIds:existing.id}})).ok,false);
  await assert.rejects(sanitizeSettingsPatch(g,{projectWorkspaceIds:'not-real'}),/registered/);
  Object.assign(config,await sanitizeSettingsPatch(g,{projectWorkspaceIds:existing.id+','+existing.id}));
  assert.equal(config.projectWorkspaceIds,existing.id);
  const {task}=await submit({title:'Cedar Harbour survey'});
  assert.equal(task.workspaceId,existing.id);
  assert.equal(task.externalWorkspace,true);
  assert.equal(readFileSync(join(path,'email.md'),'utf8'),'old brief');
  assert.deepEqual(collectReplyFiles(task).files,[]);
  await finish(task); config.projectWorkspaceIds='';
  const followUp=await submit({taskId:task.id});
  assert.equal(followUp.result.outcome,'failed');
  assert.equal((await routeWorkspace(g,query)).reason,'no-match');
});

both('signed instructions provide context without a signed title, but the email subject cannot route work', async (t,dsh)=>{
  const {submit}=fixture(t,dsh);
  const {task:a}=await submit({subject:'Project Cedar',instructions:'Gather the 2026 tax records.'});
  const {task:b}=await submit({subject:'2026 taxes',instructions:'Review my calendar.'});
  const {task:c}=await submit({title:'Project Cedar'});
  const {task:d}=await submit({title:'Collect invoices',instructions:'Organize my 2026 tax return.'});
  assert.notEqual(a.folder,b.folder);
  assert.notEqual(a.folder,c.folder);
  assert.equal(a.folder,d.folder);
  const {task:e}=await submit({instructions:'Review the Project Willow survey.'});
  const {task:f}=await submit({title:'Project Willow interviews'});
  assert.equal(e.folder,f.folder);
});

test('competing project names, ambiguous terms and years do not route on generic overlaps',()=>{
  const check=(topic,title,brief='')=>chooseWorkspace([{id:'one',topic}],{title,instructions:brief}).reason;
  assert.equal(check('Alpine employee satisfaction survey','Riverside employee satisfaction survey'),'no-match');
  assert.equal(check('Project Raven engagement','Project Finch engagement'),'no-match');
  assert.equal(check('Project Cedar Harbour','Project Cedar Rapids'),'no-match');
  assert.equal(check('North Shore Transit','North Shore Housing'),'no-match');
  assert.equal(check('Project Raven','Project Fir','Use Project Raven as a reference.'),'no-match');
  assert.equal(check('2026 tax invoices','2026 charitable donation receipts and T4 slips'),'topic');
  assert.equal(check('2026 tax','Acme 2026 tax return'),'no-match');
  assert.equal(check('2026 tax','2025 tax invoices','follow the 2026 tax template'),'no-match');
  assert.equal(check('2026 tax','Tax invoices'),'no-match');
  assert.equal(check('Market analysis','Market analysis'),'no-match');
  assert.equal(check('Project Juniper survey','Juniper interviews'),'topic');
  assert.equal(check('Eagle Harbour','Eagle Harbour stakeholder engagement plan'),'topic');
});

test('two DSH 0.4 workspaces may start in one folder; Mochi stays with its own',async t=>{
  const {g,registry,spaces,submit,finish,config}=fixture(t,'0.4');
  const {task:a}=await submit({title:'Project Alder'});
  await finish(a);
  // The owner adds another workspace on the same folder and moves it to the top of the list.
  const mine = registry.create(a.folder,'My notes');
  const rest = [...spaces]; spaces.clear(); spaces.set(mine.id,mine); for (const [id,w] of rest) spaces.set(id,w);
  assert.equal((await registry.resolveByPath(a.folder)).id,mine.id);
  const {task:b}=await submit({title:'Project Alder slides'});
  assert.equal(b.status,'running',b.error);
  assert.equal(b.workspaceId,a.workspaceId);
  await finish(b);
  const {task:c}=await submit({taskId:a.id,instructions:'Shorten it.'});
  assert.equal(c.status,'running',c.error);
  assert.equal(c.sessionId,a.sessionId);
  await finish(c);
  assert.deepEqual(mine.sessionIds,[]);
  assert.deepEqual(g.projectOptions(),[{id:mine.id,title:'My notes',path:a.folder}]);
  // A workspace that now points somewhere else is not reused.
  config.projectWorkspaceIds=''; spaces.get(a.workspaceId).defaultEnvironmentId='gone';
  assert.equal((await submit({taskId:a.id})).result.outcome,'failed');
  const {task:d}=await submit({title:'Project Alder'});
  assert.equal(d.workspaceRoute,'no-match');
});

both('project keywords keep companies apart, and sharing one never joins two projects',async (t,dsh)=>{
  const {submit,config,registry,dir}=fixture(t,dsh);
  config.projectKeywords='Acme West, 北极星';
  const {task:own}=await submit({title:'2026 tax return'});
  const {task:acme}=await submit({title:'ACME-West 2026 tax return'});
  assert.equal(acme.workspaceRoute,'no-match');
  const {task:brief}=await submit({title:'2026 tax invoices',instructions:'Collect these for Acme West.'});
  assert.equal(brief.workspaceId,acme.workspaceId);
  const {task:t4}=await submit({title:'2026 T4'});
  assert.equal(t4.workspaceId,own.workspaceId);
  // The title decides, so a passing mention in the brief changes nothing.
  const {task:titled}=await submit({title:'Acme West 2026 tax slips',instructions:'Unlike 北极星, file these monthly.'});
  assert.equal(titled.workspaceId,acme.workspaceId);
  const {task:site}=await submit({title:'Acme West website'});
  assert.equal(site.workspaceRoute,'no-match');
  // An explicit choice still wins.
  const {task:named}=await submit({title:'Acme West 2026 tax',instructions:'Workspace: '+own.id+'\nFile this here.'});
  assert.equal(named.workspaceId,own.workspaceId);
  // An opted-in DSH workspace is judged by its title.
  const path=join(dir,'pine'); mkdirSync(path);
  const pine=registry.create(path,'Pine Valley 北极星');
  config.projectWorkspaceIds=pine.id;
  assert.equal((await submit({title:'Pine Valley survey'})).task.workspaceRoute,'no-match');
  assert.equal((await submit({title:'北极星 Pine Valley interviews'})).task.workspaceId,pine.id);
});

test('keywords match whole names, whatever their case, width or spacing',async ()=>{
  const row=topic=>[{id:'one',topic}];
  const joins=(keywords,topic,title,instructions='')=>chooseWorkspace(row(topic),{title,instructions,keywords:keywordList(keywords)}).reason==='topic';
  assert.equal(joins('','Cedar Harbour survey','Cedar Harbour survey for Acme'),true);
  assert.equal(joins('Acme','Cedar Harbour survey','Cedar Harbour survey for Acme'),false);
  assert.equal(joins('Acme','Cedar Harbour survey for Acme','Cedar Harbour survey'),false);
  assert.equal(joins('acme','Cedar Harbour survey for ＡＣＭＥ','Cedar Harbour interviews for Acme'),true);
  assert.equal(joins('Arc','Cedar Harbour survey','Cedar Harbour survey, March and monarchs'),true);
  assert.equal(joins('Arc','Cedar Harbour survey','Cedar Harbour survey by Arc.'),false);
  for (const [keyword,text] of [['AT&T','for AT&T'],['C++','in C++'],['Big (Co)','by big (co)'],['a_b','by A-B'],['北极星','关于北极星的']]) {
    assert.equal(joins(keyword,'Cedar Harbour survey','Cedar Harbour survey '+text),false,keyword);
    assert.equal(joins(keyword,'Cedar Harbour survey '+text,'Cedar Harbour survey '+text),true,keyword);
  }
  assert.deepEqual(keywordList(' Acme ,acme；Big  Co\n北极星、Zed，'),['Acme','Big Co','北极星','Zed']);
  const clean=projectKeywords=>sanitizeSettingsPatch({},{projectKeywords});
  assert.deepEqual(await clean('Acme;ACME\nBig Co'),{projectKeywords:'Acme, Big Co'});
  assert.deepEqual(await clean(''),{projectKeywords:''});
  for (const bad of ['A','--','x'.repeat(61)]) await assert.rejects(clean(bad),/2 to 60/);
  await assert.rejects(clean(Array.from({length:101},(_,i)=>'name'+i).join()),/at most 100/);
});

both('restart keeps the queue, starts the correct new session once and does not replay a submitted prompt',async (t,dsh)=>{
  const {submit,g,reload,events,finish}=fixture(t,dsh);
  const {task:a}=await submit({title:'Project Willow'});
  const {task:b}=await submit({title:'Project Willow report'});
  // Simulate persisted state after completion, before the next session was created.
  a.status='completed'; a.completionSkippedAt=new Date().toISOString();
  b.status='preparing'; g.store.save();
  const next=reload();
  await next.recoverTasks(); await next.recoverTasks();
  const current=next.store.findTask(b.id);
  assert.equal(current.status,'running',current.error);
  assert.equal(events.length,2);
  assert.notEqual(current.sessionId,a.sessionId);
  assert.equal(current.workspaceId,a.workspaceId);
  await finish(current);
  const {task:c}=await submit({gateway:next,title:'Project Willow slides'});
  assert.equal(c.workspaceId,a.workspaceId);
  assert.equal(events.length,3);
});

both('removed registry records and linked request or reply paths are not followed',async (t,dsh)=>{
  const {dir,spaces,submit,finish}=fixture(t,dsh);
  const {task:a}=await submit({title:'Project Cypress'});
  await finish(a);
  const outside=join(dir,'outside');mkdirSync(outside);
  writeFileSync(join(outside,'other.pdf'),'must not leave');
  const linkType = process.platform==='win32'?'junction':'dir';
  symlinkSync(outside,join(a.folder,'mochi-requests'),linkType);
  const {result}=await submit({title:'Project Cypress'});
  assert.equal(result.outcome,'failed');
  assert.equal(existsSync(join(outside,result.taskId)),false);
  const testTask={...a,id:'task-test',sharedWorkspace:true};
  symlinkSync(outside,outboxPath(testTask),linkType);
  assert.deepEqual(collectReplyFiles(testTask).files,[]);
  spaces.delete(a.workspaceId);
  const {task:b}=await submit({title:'Project Cypress'});
  assert.notEqual(b.folder,a.folder);
  assert.equal(b.workspaceRoute,'no-match');
});

both('chat activity route has counts only and distinguishes waiting from running or completing',async (t,dsh)=>{
  const {g}=fixture(t,dsh);
  for(const status of ['preparing','starting','running','queued','completed','failed']) g.store.addTask({id:status,status,from:owner});
  g.completing.add('completed');
  const response=await handleUiRequest(g,new Request('http://localhost/api/mochi-mail',{
    method:'POST',headers:{'x-mochi-mail':'1','content-type':'application/json'},body:'{"action":"activity"}'
  }));
  assert.deepEqual(await response.json(),{ok:true,value:{active:4,queued:1}});
});

both('stock Cordis settings update preserves other fields and a running task',async (t,dsh)=>{
  const {g,ctx,config,submit,finish,registry,dir}=fixture(t,dsh);
  const extra=registry.create(dir,'Demo');
  const {task}=await submit({title:'Demo task'});
  ctx.fiber={entry:{options:{config:{...config}}},async update(next){
    this.entry.options.config = next;
    g.config = next;
  }};
  const saved=await g.saveSettings({autoWorkspace:false,projectWorkspaceIds:extra.id});
  assert.equal(saved.config.autoWorkspace,false);
  assert.equal(saved.config.mailboxAddress,config.mailboxAddress);
  assert.equal(ctx.fiber.entry.options.config.projectWorkspaceIds,extra.id);
  assert.equal(task.status,'running');
  await finish(task);
});
