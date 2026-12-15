// Run after npm run build. Only a temporary database and loopback mock worker are used.
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";

const data = mkdtempSync(join(tmpdir(),"pitch-test-"));
const auth = randomUUID();
const ids = ["grf-race-ent-s0-it140k","quad-fork83002-56k-seed83012-it56000","quad-magstd05-56k-seed83003-it56000"];
const sha = value => createHash("sha256").update(value).digest("hex");
const headers = {"x-open-pitch-secret":auth};
let dispatches = 0, checks = 0;
const worker = createServer(async(req,res)=>{
  let raw = "";
  for await (const chunk of req) raw+=chunk;
  const msg = JSON.parse(raw || "{}");
  assert.equal(req.headers["x-open-pitch-secret"],auth);
  if (req.url === "/validate") {
    const file = await fetch(msg.download_url,{headers});
    assert.equal(file.status,200);
    const bytes = await file.text();
    assert.equal(sha(bytes),msg.sha256);
    if (msg.policy_format === "python-wasi") {
      checks++;
      const success = !bytes.includes("invalid");
      res.end(JSON.stringify({ok:success,sha256:bytes.includes("mismatch") ? "wrong" : msg.sha256,
        runtime:"cpython-wasi-3.12.0",frames:3,width:msg.track==="puffer-grf" ? 115 : 78}));
      return;
    }
    res.end(JSON.stringify({ok:true,sha256:msg.sha256}));
  } else if (req.url === "/dispatch") {
    dispatches++;
    assert.equal(msg.policy_a.sha256,sha(ids[0]));
    res.end(JSON.stringify({modal_call_id:"fc-test"}));
  } else res.end(JSON.stringify({status:"running"}));
});
worker.listen(0,"127.0.0.1");
await once(worker,"listening");
const port=worker.address().port;
let base;
const server=spawn(process.execPath,["--import","tsx","server/index.ts"],{
  env:{...process.env,PORT:"0",PUBLIC_URL:"",DATA_DIR:data,OPEN_PITCH_MODAL_SECRET:auth,
  OPEN_PITCH_FUNCTION_CHECKS:"3",ADMIN_KEY:auth,
  MODAL_BASE_URL:"http://127.0.0.1:"+port,OPEN_PITCH_RUN_LIMIT:"1",OPEN_PITCH_APPROVED:ids.map(id=>sha(id)+":"+id).join(",")},
  stdio:["ignore","pipe","inherit"]});
const api=(p,opts)=>fetch(base+"/api/"+p,opts);
const post=(p,obj,h={})=>api(p,{method:"POST",headers:{"content-type":"application/json",...h},body:JSON.stringify(obj)});
const board=async t=>(await(await api("leaderboard?track="+t)).json()).totalEpisodes;
try {
  const [banner] = await once(server.stdout,"data");
  base = "http://127.0.0.1:"+banner.toString().match(/0\.0\.0\.0:(\d+)/)[1];
  assert.equal(await board("puffer-grf"),480);
  assert.equal(await board("quadruped"),38400);
  const grfBoard = async () => (await api("leaderboard?track=puffer-grf")).json();
  const original = await grfBoard();
  const clips = async () => (await (await api("replays/grf")).json()).clips;
  const initial = await clips();
  assert.equal(initial.length,4);
  assert.ok(initial.every(clip => !clip.rated && clip.id.startsWith("showcase-")));
  assert.equal(original.replayByPolicy[ids[0]],initial[0].replayUrl);
  const file = await api("replays/grf/"+initial[0].id+".bin");
  assert.equal(file.headers.get("content-encoding"),"gzip");
  const frames = Buffer.from(await file.arrayBuffer());
  assert.equal(frames.toString("ascii",0,4),"GRF1");
  assert.equal(frames.length,8 + 100*(initial[0].ticks+1));
  assert.equal(frames.readUInt16LE(4),initial[0].ticks+1);
  assert.equal(frames[6],10);
  assert.equal((await api("replays/grf/missing.bin")).status,404);
  const pair = async () => (await api("compare/head-to-head?track=puffer-grf&a="+ids[0]+"&b=grf-bot-hard")).json();
  const before = await pair();
  assert.equal(before.direct.episodes,64);
  assert.equal(before.recentMatches.find(m => !m.rated).replayUrl,initial[0].replayUrl);
  assert.ok(before.recentMatches.filter(m => m.rated).every(m => !m.replayUrl));
  assert.equal((await api("leaderboard?track=puffer-ocean")).status,400);
  assert.deepEqual((await(await api("tracks")).json()).tracks.map(t=>t.id).sort(),["puffer-grf","quadruped"]);
  assert.equal((await post("webhooks/modal",{})).status,401);
  const fn = {track:"puffer-grf",name:"Chaser",source:"def policy(obs): return 12"};
  assert.equal((await post("functions",null)).status,400);
  assert.equal((await post("functions",{...fn,externalUrl:"https://invalid.example/"})).status,400);
  assert.equal((await post("functions",{...fn,source:"x".repeat(32769)})).status,413);
  assert.equal((await post("functions",{...fn,source:"x".repeat(100000)})).status,413);
  const submitted = await post("functions",fn);
  assert.equal(submitted.status,201);
  const receipt = await submitted.json();
  assert.equal(receipt.policy.validationStatus,"valid");
  assert.equal(receipt.policy.approved,false);
  assert.equal(receipt.policy.fileSha256,sha(fn.source));
  assert.equal(receipt.policy.policyFormat,"python-wasi");
  assert.equal(receipt.comparisons.length,0);
  const id = receipt.policy.id;
  assert.equal((await api("policies/"+id+"/download")).status,403);
  assert.ok(!(await (await api("policies/"+id)).text()).includes(fn.source));
  assert.equal((await (await post("functions",fn)).json()).policy.id,id);
  assert.equal(checks,1);
  assert.equal((await post("comparisons",{track:fn.track,policyAId:id,policyBId:"grf-bot-hard",
    execution:"native",episodes:8,conditions:["adr:difficulty:0.5"]},
    {cookie:submitted.headers.get("set-cookie").split(";")[0]})).status,403);
  const rejected = await (await post("functions",{...fn,source:"invalid"})).json();
  assert.equal(rejected.policy.validationStatus,"failed");
  assert.ok(!(await (await api("policies?track="+fn.track)).text()).includes(rejected.policy.id));
  const mismatch = await (await post("functions",{...fn,source:"# mismatch"})).json();
  assert.equal(mismatch.policy.validationStatus,"pending");
  const pending = await (await post("functions",{...fn,track:"quadruped",source:"def policy(obs): return [0]*12"})).json();
  assert.equal(pending.policy.validationStatus,"pending");
  assert.equal(checks,3);
  const route="functions/"+pending.policy.id+"/check";
  assert.equal((await post(route,{})).status,403);
  assert.equal((await (await post(route,{},{"x-admin-key":auth})).json()).policy.validationStatus,"valid");
  assert.equal((await post(route,{},{"x-admin-key":auth})).status,409);
  assert.equal(checks,4);
  const cookies=[];
  for (const [i,id] of ids.entries()) {
    const fd=new FormData();
    fd.append("track",i?"quadruped":"puffer-grf");
    fd.append("name","test");fd.append("file",new Blob([id]),"test.pt");
    fd.append("autoEval","true");
    const r=await api("policies",{method:"POST",body:fd});
    const {policy,comparisons}=await r.json();
    assert.equal(policy.id,id);
    assert.equal(policy.validationStatus,"valid");
    assert.equal(comparisons.length,0);
    assert.equal((await api("policies/"+id+"/download")).status,403);
    cookies.push(r.headers.get("set-cookie").split(";")[0]);
    const duplicate = await api("policies",{method:"POST",body:fd});
    assert.equal((await duplicate.json()).policy.id,id);
  }
  assert.equal(dispatches,0);
  const session={cookie:cookies.join("; ")};
  const preRunStandings = (await grfBoard()).standings;
  for (const i of [0,1]) {
    const track=i?"quadruped":"puffer-grf";
    const job={track,policyAId:ids[i],policyBId:i?ids[2]:"grf-bot-hard",execution:"native",episodes:8,
      seed:2026,conditions:[i?"field":"adr:difficulty:0.5"],rated:true};
    assert.equal((await post("comparisons",job)).status,403);
    assert.equal((await post("comparisons",{...job,episodes:1024},session)).status,403);
    const policies=async()=>await(await api("policies?track="+track)).json();
    const previous=(await(await api("comparisons?track="+track+"&limit=1")).json()).comparisons[0];
    assert.equal((await policies()).runCapacity,true);
    const res=await post("comparisons",job,session);
    const [cmp]=(await res.json()).comparisons;
    assert.equal((await policies()).runCapacity,false);
    const linked=await(await api("comparisons?track="+track+"&limit=1&series="+previous.id)).json();
    assert.deepEqual(linked.comparisons.map(c=>c.id),[cmp.id,previous.id]);
    assert.equal(cmp.rated,false);
    assert.equal((await post("comparisons",job,session)).status,403);
    if (i) {
      assert.equal(cmp.status,"queued");
      const claim="isaac/"+cmp.id+"/claim";
      assert.equal((await post(claim,{})).status,401);
      assert.equal((await post(claim,{},headers)).status,200);
      assert.equal((await post(claim,{},headers)).status,409);
    }
    const result={winsA:4,winsB:2,draws:2,episodes:8,scoreA:0.625,details:{runner:cmp.runner,sha256:{a:sha(ids[i]),b:sha(ids[2])}}};
    if (!i) {
      const match = {seed:2026, condition:"adr:difficulty:0.5", weight:2, goalsA:1, goalsB:0, scoreA:0.75,
        replay:gzipSync(frames).toString("base64"),replayUrl:"https://invalid.example/"};
      result.matches = [match, {...match,sideA:"blue",goalsB:1,scoreA:0.5}, {...match,goalsB:1,scoreA:0.5}, match];
    }
    const callback=()=>post("webhooks/modal",{job_id:cmp.id,status:"completed",result},headers);
    result.details.simulated=true;
    assert.equal((await callback()).status,422);
    delete result.details.simulated;
    assert.equal((await callback()).status,200);
    assert.equal((await callback()).status,409);
    const saved = await(await api("comparisons/"+cmp.id)).json();
    assert.equal(saved.status,"completed");
    if (!i) {
      assert.deepEqual(saved.replayUrls,[0,1].map(n=>"/replays/?match="+cmp.id+"-m"+n));
      assert.ok(!JSON.stringify(saved).includes(result.matches[0].replay));
      const published = (await clips()).filter(clip => clip.id.startsWith(cmp.id));
      assert.equal(published.length,2);
      assert.equal(published[1].attackerId,"grf-bot-hard");
      const recorded = await api("replays/grf/"+cmp.id+"-m0.bin");
      assert.deepEqual(Buffer.from(await recorded.arrayBuffer()),frames);
      assert.deepEqual((await pair()).direct,before.direct);
      assert.deepEqual((await grfBoard()).standings,preRunStandings);
      assert.equal((await grfBoard()).replayByPolicy[ids[0]],saved.replayUrls[0]);
    }
    assert.equal(await board(track),i?38400:480);
  }
  assert.equal(dispatches,1);
  // Malformed, oversized and excessively expanding optional data cannot create a public replay.
  const n = (await clips()).length;
  for (const replay of ["garbage", "a".repeat(200001), gzipSync(Buffer.alloc(160000)).toString("base64"),
      gzipSync(frames.subarray(0,frames.length-1)).toString("base64")]) {
    const imported = await post("comparisons/import",{summary:{checkpoint:"test",defence:"bot:easy",
      episodes:1,scored:0,conceded:0},replay},{"x-admin-key":auth});
    assert.equal(imported.status,201);
    assert.equal((await clips()).length,n);
  }
  assert.equal((await post("policies",{track:"puffer-ocean"})).status,400);
  assert.equal((await post("comparisons",{track:"puffer-ocean"})).status,400);
  console.log("PASS: two ladders, private uploads, function checks, validation quotas, deduplication, dispatch limits, claims, callbacks, retired track rejection, unrated persistence, GRF replay validation, limits and rating isolation.");
} finally {
  worker.close();
  const exited=once(server,"exit");
  server.kill();
  await exited;
  rmSync(data,{recursive:true,force:true});
}
