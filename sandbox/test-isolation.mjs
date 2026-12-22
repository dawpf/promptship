import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { podman, run } from "./runtime.mjs";

// This script runs as the sandbox administrator, never via a workbench request.
const image = process.argv[2];
assert.match(image, /^[0-9a-f]{64}$/);
process.env.PROMPTSHIP_TEST_SECRET = "host-marker";
const marker = randomUUID();
const probe = `
const fs=require('node:fs'), os=require("node:os"),assert=require('node:assert/strict')
assert.equal(process.getuid(),10001)
assert.equal(process.pid,1)
assert.deepEqual(Object.keys(os.networkInterfaces()).filter(n=>n!=='lo'),[])
const status=fs.readFileSync('/proc/self/status','utf8')
assert.match(status,/CapEff:\\s+0+\\n/)
assert.match(status,/NoNewPrivs:\\s+1/)
assert.match(status,/Seccomp:\\s+2/)
for(const key of ['PROMPTSHIP_TEST_SECRET','PROMPTSHIP_MODEL_API_KEY','DATABASE_URL','PROMPTSHIP_APK_SIGNING_KEYSTORE','HTTP_PROXY'])assert(!(key in process.env))
for(const path of ['/opt/promptship','/etc/promptship','/run/promptship-builder','/var/run/docker.sock','/run/user','/var/run/postgresql','/workspace/${marker}']) assert(!fs.existsSync(path))
assert.throws(()=>fs.writeFileSync('/opt/builder/test','x'))
const limits={}
for(const file of ['cpu.max','memory.max','memory.swap.max','pids.max'])limits[file]=fs.readFileSync('/sys/fs/cgroup/'+file,'utf8').trim()
assert.equal(limits['memory.max'],'268435456')
assert.equal(limits['memory.swap.max'],'0')
assert.equal(limits['pids.max'],'64')
assert.equal(limits['cpu.max'],'50000 100000')
fs.writeFileSync('/workspace/${marker}','only this job')
const ns=['mnt','pid','net','user','ipc'].map(n=>fs.readlinkSync('/proc/self/ns/'+n))
console.log(JSON.stringify({js:JSON.stringify({limits,ns,uid:process.getuid(),pid:process.pid}),css:''}))
`;
async function test(code, limit) {
  const id = randomUUID();
  const r = await run(image, id, "", ["/bin/node", "-e", code], limit);
  console.log(r.report.name, r.report.exitCode, r.error, r.js);
  assert.equal(r.report.cleaned, true);
  assert.equal((await podman(["container", "exists", r.report.name])).code, 1);
  return r;
}
// Hold both namespaces live: Linux can recycle inode numbers after teardown.
const [a, b] = await Promise.all([
  test(probe + ";setTimeout(()=>{},2500)"),
  test(probe),
]);
assert.equal((await test(probe)).report.exitCode, 0);
assert(!a.error && !b.error);
for (const [i, ns] of JSON.parse(a.js).ns.entries())
  assert.notEqual(ns, JSON.parse(b.js).ns[i]);
assert.equal(
  (await test("const x=[];for(;;)x.push(Buffer.alloc(4*1024*1024,7))")).report
    .exitCode,
  137,
);
assert.equal((await test("process.exit(9)")).report.exitCode, 9);
assert.equal((await test("setInterval(()=>{},1000)", 2)).error, "timeout");
console.log(
  "PASS isolated workspaces, credentials, network, cgroups, memory, crash, timeout and cleanup",
);
