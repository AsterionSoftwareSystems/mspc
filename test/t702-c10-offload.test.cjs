'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { TeamOffloadStore, classifyOffload, drainOffloadPeer, proposalDigest } = require('./load-ts.cjs')('src/main/teamlink/offload.ts');
const { TeamDeliveryStore } = require('./load-ts.cjs')('src/main/teamlink/delivery.ts');
const root = (t) => { const p = fs.mkdtempSync(path.join(os.tmpdir(), 'c10-')); t.after(() => fs.rmSync(p, { recursive: true, force: true })); return p; };
const fields = (workflow='wf') => ({ workflow_id: workflow, card_id: 't-1', destination_team_id: 'peer', required_capabilities: ['typescript'], project_id: 'msp-company', base_commit: '83badb1', remote_budget_ceiling: { tokens: 1000, usd: 1, wall_ms: 60000 }, deadline_ms: 1000, card: { objective: 'Implement bounded parser', output: 'reviewed patch', tools: ['read','edit'], boundaries: ['no credentials'] }, verification: { acceptance_criteria: ['tests green'], expected_evidence: ['tap log'] } });
const facts = { has_credentials:false, has_human_qa:false, requires_local_paths:false, is_release_cut:false, result_verifiable:true };
const auto = (classifier) => ({ auto_route:true, emergency_stop:false, peer_allowed:true, scope_allowed:true, budget_available:true, capability_available:true, classifier });
const enqueue = (delivery, peerId, workflowId, approval) => {
  const seq=delivery.nextSequence(); delivery.enqueue({ team_protocol:1, message_id:randomUUID(), seq, type:'task_request', origin_team:randomUUID(), destination_team:peerId,
    project:'msp-company', timestamp:100, correlation_id:approval.proposal_id, parent_task_id:null, features:['envelope-v1'], sig:'test',
    provenance:{workflow_id:workflowId,hop_count:0,generation:0,created_at:100,budget:{tokens:1,usd:1,wall_ms:1,bytes:1},operator_policy:{}},
    payload:{offload_approval:approval} });
};

test('C10: versioned approval binds the exact proposal digest and rejection leaves local ownership', (t) => {
  let now=100; const store=new TeamOffloadStore(root(t),()=>now); const f=fields(); const c=classifyOffload(f,facts); assert.deepEqual(c,{ok:true});
  const p=store.propose('p',f,'manual','local scarcity',c); assert.equal(p.state,'proposed'); assert.equal(p.digest,proposalDigest(f,1));
  assert.throws(()=>store.approve('p',1,'0'.repeat(64)),/digest mismatch/); const approved=store.approve('p',1,p.digest); assert.equal(approved.state,'approved'); assert.equal(approved.deadline_at,1100);
  const newer=store.propose('p',{...f,base_commit:'93badb1'},'manual','changed base',c); assert.equal(newer.revision,2); assert.notEqual(newer.digest,p.digest); assert.throws(()=>store.approve('p',1,p.digest),/digest mismatch/);
  const rejected=store.reject('p',2,newer.digest); assert.equal(rejected.card_id,'t-1'); assert.equal(rejected.state,'rejected');
});

test('C10: classifier cannot be overridden by auto-route and STOP/permission/budget dominate dispatch', (t) => {
  const f=fields(); const dir=root(t); const bad=classifyOffload(f,{...facts,has_credentials:true}); assert.deepEqual(bad,{ok:false,reason:'credentials'});
  const store=new TeamOffloadStore(dir,()=>100); assert.throws(()=>store.propose('bad',f,'auto','headroom',bad,auto(bad)),/not offloadable/);
  const good=classifyOffload(f,facts); const p=store.propose('p',f,'auto','headroom',good,auto(good));
  assert.deepEqual(store.beforeDispatch('p',p.digest,{emergency_stop:true,permission_current:true,budget_available:true}),{ok:false,reason:'emergency-stop'});
  assert.deepEqual(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:false,budget_available:true}),{ok:false,reason:'permission-revoked'});
  assert.deepEqual(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:false}),{ok:false,reason:'budget-unavailable'});
});

test('C10: auto-route has one global and one-workflow slot including offline and overdue work', (t) => {
  let now=100; const store=new TeamOffloadStore(root(t),()=>now); const c=classifyOffload(fields(),facts); const p=store.propose('p',fields(),'auto','headroom',c,auto(c));
  assert.equal(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:true}).ok,true);
  assert.throws(()=>store.propose('p2',fields('wf2'),'auto','headroom',c,auto(c)),/slot unavailable/);
  now=1200; store.sweep(); assert.equal(store.snapshot('p').state,'overdue'); assert.throws(()=>store.propose('p2',fields('wf2'),'auto','headroom',c,auto(c)),/slot unavailable/);
  store.mark('p','abandoned'); assert.equal(store.propose('p2',fields('wf2'),'auto','headroom',c,auto(c)).state,'approved');
});

test('C10: offline expiry never sends on reconnect and timeout asks for a decision without redelegating', (t) => {
  let now=100; const store=new TeamOffloadStore(root(t),()=>now); const f=fields(); const c=classifyOffload(f,facts); const p=store.propose('p',f,'manual','requested',c); store.approve('p',1,p.digest);
  assert.equal(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:true}).ok,true); // held offline
  now=1100; assert.deepEqual(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:true}),{ok:false,reason:'overdue'});
  assert.equal(store.snapshot('p').dispatched_at,null); assert.equal(store.inbox()[0].state,'overdue');
  assert.throws(()=>store.propose('auto',fields(),'auto','retry timeout',c,auto(c)),/slot unavailable/);
});

test('C10: restart with a backward wall clock blocks dispatch as deadline-uncertain', (t) => {
  const dir=root(t); let now=1000; const one=new TeamOffloadStore(dir,()=>now); const f=fields(); const c=classifyOffload(f,facts); const p=one.propose('p',f,'manual','requested',c); one.approve('p',1,p.digest);
  now=900; const restarted=new TeamOffloadStore(dir,()=>now); assert.equal(restarted.snapshot('p').state,'deadline-uncertain');
  assert.deepEqual(restarted.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:true}),{ok:false,reason:'deadline-uncertain'});
});

test('C10: delegated state remains an Inbox substate and cancel-before-send is terminal', (t) => {
  const store=new TeamOffloadStore(root(t),()=>100); const f=fields(); const c=classifyOffload(f,facts); const p=store.propose('p',f,'auto','operator policy',c,auto(c));
  assert.equal(store.inbox()[0].mode,'auto'); assert.equal(store.inbox()[0].reason,'operator policy');
  const cancelled=store.requestCancel('p',p.revision,p.digest); assert.equal(cancelled.state,'cancelled'); assert.equal(cancelled.cancellation_requested,true);
  assert.equal(Object.prototype.hasOwnProperty.call(cancelled,'kanban_status'),false);
});

test('C10: stale cancel cannot cancel a newer proposal revision', (t) => {
  const store=new TeamOffloadStore(root(t),()=>100), f=fields(), c=classifyOffload(f,facts);
  const first=store.propose('p',f,'manual','first',c); const second=store.propose('p',{...f,base_commit:'93badb1'},'manual','second',c);
  assert.throws(()=>store.requestCancel('p',first.revision,first.digest),/digest mismatch/);
  assert.equal(store.snapshot('p').revision,second.revision); assert.equal(store.snapshot('p').state,'proposed');
});

test('C10: failed durable approval rolls memory back and cannot later dispatch', (t) => {
  const dir=root(t), store=new TeamOffloadStore(dir,()=>100), f=fields(), c=classifyOffload(f,facts), p=store.propose('p',f,'manual','disk test',c);
  const tmp=path.join(dir,'team',`offload-state.json.tmp-${process.pid}`); fs.mkdirSync(tmp);
  assert.throws(()=>store.approve('p',p.revision,p.digest)); fs.rmSync(tmp,{recursive:true});
  assert.equal(store.snapshot('p').state,'proposed');
  assert.deepEqual(store.beforeDispatch('p',p.digest,{emergency_stop:false,permission_current:true,budget_available:true}),{ok:false,reason:'not-approved'});
});

test('C10: real FIFO drain rejects a queued older approval after a newer revision is approved', async (t) => {
  const dir=root(t), delivery=new TeamDeliveryStore(dir,()=>100), store=new TeamOffloadStore(dir,()=>100), peerId=randomUUID(), workflowId=randomUUID();
  const f=fields(workflowId), c=classifyOffload(f,facts), first=store.propose(randomUUID(),f,'manual','first',c); store.approve(first.proposal_id,1,first.digest);
  enqueue(delivery,peerId,workflowId,{proposal_id:first.proposal_id,revision:first.revision,digest:first.digest});
  const second=store.propose(first.proposal_id,{...f,base_commit:'93badb1'},'manual','second',c); store.approve(second.proposal_id,2,second.digest);
  let sent=0; await drainOffloadPeer({delivery,offload:store,peerId,peer:()=>({addresses:[{host:'127.0.0.1',port:1}],pubkey:'k',orchestrationConsent:true}),
    facts:()=>({layer_current:true,emergency_stop:false,peer_comm:true,remote_task_out:true,budget_available:true}),send:async()=>{sent++;return {kind:'acked'};}});
  assert.equal(sent,0); assert.equal(delivery.snapshot().outbox[0].status,'bounced');
});

test('C10: real FIFO drain revalidates consent before each item send', async (t) => {
  const dir=root(t), delivery=new TeamDeliveryStore(dir,()=>100), store=new TeamOffloadStore(dir,()=>100), peerId=randomUUID(), workflowId=randomUUID(), c=classifyOffload(fields(workflowId),facts);
  for (const id of [randomUUID(),randomUUID()]) { const p=store.propose(id,{...fields(workflowId),card_id:id},'manual','queued',c); store.approve(id,1,p.digest); enqueue(delivery,peerId,workflowId,{proposal_id:id,revision:1,digest:p.digest}); }
  let consent=true,sent=0; await drainOffloadPeer({delivery,offload:store,peerId,peer:()=>({addresses:[{host:'127.0.0.1',port:1}],pubkey:'k',orchestrationConsent:consent}),
    facts:()=>({layer_current:true,emergency_stop:false,peer_comm:true,remote_task_out:true,budget_available:true}),send:async()=>{sent++;consent=false;return {kind:'acked'};}});
  assert.equal(sent,1); assert.equal(delivery.snapshot().outbox[1].status,'bounced');
});

test('C10: production snapshot and operator IPC expose exact proposals without changing kanban', () => {
  const source=fs.readFileSync(path.join(__dirname,'../src/main/index.ts'),'utf8');
  const preload=fs.readFileSync(path.join(__dirname,'../src/preload/index.ts'),'utf8');
  const sidebar=fs.readFileSync(path.join(__dirname,'../src/renderer/src/components/TeamsSidebarSection.tsx'),'utf8');
  assert.match(source,/teamOffload\?\.inbox\(\)\.map/);
  assert.match(source,/teams:offloadDecision[\s\S]*?teamOffload\.approve\(value\.proposal_id, value\.revision as number, value\.digest\)/);
  assert.match(source,/value\.action === 'reject'[\s\S]*?teamOffload\.reject/);
  assert.match(source,/teamOffload\.requestCancel\(value\.proposal_id, value\.revision as number, value\.digest\)/);
  assert.match(preload,/teamsOffloadDecision:[\s\S]*?teams:offloadDecision/);
  assert.match(sidebar,/data-team-offload[\s\S]*?decideOffload\('approve'[\s\S]*?decideOffload\('reject'[\s\S]*?decideOffload\('cancel'/);
  assert.doesNotMatch(source,/teamOffload[\s\S]{0,120}kanban/);
  assert.match(source,/beforeQueue:[\s\S]*?proposalDigest[\s\S]*?offload\.beforeDispatch/,
    'queueing must bind the exact approved proposal before C9 reserves or enqueues');
  assert.match(source,/drainOffloadPeer\([\s\S]*?requestEnvelope/,
    'production must use the behaviorally tested drain path before transport');
});
