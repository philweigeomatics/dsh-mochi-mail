// A synthetic DSH host for the gateway tests. No network, mailbox or real keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { MochiGateway } from '../lib/gateway.js';
import { buildSignedTask } from '../lib/signed-envelope.js';
import { createTokenList, writeTokenStore } from '../lib/tokens.js';

export const owner = 'one@example.org', second = 'two@example.org';
export const answer = text=>({role:'assistant',content:[{type:'text',text}]});
// DSH 0.3 keeps a folder on each workspace. DSH 0.4 keeps it on the workspace's default environment
// and lets several workspaces start in one folder. Everything below runs against both.
export const both = (name,run)=>{ for (const dsh of ['0.3','0.4']) test(name+' (DSH '+dsh+')',t=>run(t,dsh)); };
export function fixture(t,dsh='0.3',settings={}) {
  const dir = mkdtempSync(join(tmpdir(),'mm-qa-'));
  const home = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home;
    rmSync(dir, {recursive:true, force:true});
  });
  const folders = new Map(), folderOf = w=>w.path ?? folders.get(w.defaultEnvironmentId);
  const spaces = new Map(), agents = new Map(), events = [], inbox = new Map(), notices = [];
  const registry = {
    list: () => [...spaces.values()], get: id => spaces.get(id),
    resolveByPath: async path => [...spaces.values()].find(w=>folderOf(w)===path),
    create(path,title) {
      const id = 'ws-'+(spaces.size+1);
      const w = {id,title,sessionIds:[], async attachSession(session) { this.sessionIds.push(session); }};
      if (dsh==='0.3') w.path = path;
      else { w.defaultEnvironmentId = 'env-'+id; folders.set(w.defaultEnvironmentId,path); }
      spaces.set(id,w); return w;
    }
  };
  if (dsh==='0.4') registry.environments = {mainDirectory(id) {
    if (!folders.has(id)) throw new Error('unknown environment');
    return folders.get(id);
  }};
  const titles = new Map();
  // Cordis refuses ctx.sessionTitle to a plugin that did not ask for it, so Mochi has to use ctx.get.
  const services = {sessionTitle:{rename:(session,title)=>titles.set(session.id,title)}};
  const ctx = {
    get:name=>services[name],
    get sessionTitle(){ throw new Error('cannot get property "sessionTitle" without inject'); },
    agents, workspaceRegistry:registry, agentPresets:{list:async()=>[{id:'mochi'}]},
    llm:{ resolveCallConfig:async x=>x }, sessions:{flush:async()=>true},
    sessionController:{
      async create({cwd}) {
        const sessionId = 'sess-'+(agents.size+1);
        const session = {id:sessionId, cwd, deriveMessages:()=>[session.prompt,answer('Finished')]};
        agents.set(sessionId, {session, selected:[], model:{select:route=>{ agents.get(sessionId).selected.push(route); }},
          followup(message) {
            session.prompt = message;
            events.push({sessionId, message:message.content[0].text});
            this.ready = new Promise(resolve=>{ this.finish = resolve; });
          },
          whenIdle(){return this.ready;}
        });
        return {sessionId};
      },
      async resolveAgent(id) { return {agent:agents.get(id)}; }
    }
  };
  const config = {tasksRoot:join(dir,'tasks'), mailboxAddress:'test@example.org', allowFrom:owner+','+second,
    defaultProvider:'offline',defaultModel:'test',replyOnAccept:false,replyOnComplete:false,...settings};
  const mailbox = {
    read:async id=>inbox.get(id), markRead:async()=>{},
    attachments:async id=>({attachments:inbox.get(id).attachments}),
    attachmentBytes:async id=>inbox.get(id).data,
    send:async m=>{ notices.push(m); }
  };
  function reload() {
    const g = new MochiGateway({ctx,config,logger:{warn(){}}});
    g.mailbox = mailbox;
    return g;
  }
  const g = reload();
  const {store,privateTokens} = createTokenList({days:1,count:16});
  writeTokenStore(g.dataDir,store);
  async function submit({title, instructions='Please prepare a report.', from=owner, conversationId, taskId, file, subject, model, effort, received, gateway=g}={}) {
    const n = inbox.size, token = privateTokens[n], id = 'mail-'+n, now = Date.now();
    const data = file ? Buffer.from(file) : null;
    const attachments = data ? [{name:'invoice.pdf',size:data.length,sha256:createHash('sha256').update(data).digest('hex')}] : [];
    const payload = {version:1,tokenId:token.id,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+300000).toISOString(),
      title,instructions,taskId,attachments,...(model ? {model} : {}),...(effort ? {effort} : {})};
    inbox.set(id,{id,received,subject:'[DESKTOP-TASK] '+(subject || 'Untrusted transport subject'),from:{address:from},
      text:buildSignedTask(payload,token.privateKey),conversationId:conversationId || 'thread-'+n,
      attachments:attachments.map(a=>({...a,id:'att',kind:'file'})),data});
    const result = await gateway.handleCandidate({id});
    return {result, task:gateway.store.findTask(result.taskId)};
  }
  async function finish(task) {
    agents.get(task.sessionId).finish();
    await tick(); await tick();
    assert.equal(task.status,'completed',task.error);
  }
  return {dir,ctx,titles,g,config,spaces,registry,agents,notices,events,submit,finish,reload};
}
