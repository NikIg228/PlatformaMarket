import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"market-cdek-compose-"));
try {
  const env=join(dir,"fixture.env"), reset=join(dir,"reset.yaml");
  writeFileSync(env,"SHARED_DIR=/market-test-fixture\nMARKET_ORIGIN=https://market.example.test\n"+["API","WEB","GATE","POSTGRES","REDIS","CLAMAV"].map(name=>`${name}_IMAGE=sha256:${"a".repeat(64)}\n`).join(""));
  writeFileSync(reset,"services:\n"+["api","worker","stand-access","cdek-sandbox-egress"].map(name=>`  ${name}:\n    env_file: !reset []\n`).join(""));
  const config=JSON.parse(execFileSync("docker",["compose","--env-file",env,"-f","deploy/limited-stand/compose.yaml","-f","deploy/limited-stand/compose.cdek-sandbox.yaml","-f",reset,"config","--no-env-resolution","--format","json"],{encoding:"utf8",windowsHide:true}));
  assert.equal(config.networks.market.internal,true);
  assert.notEqual(config.networks["cdek-egress"].internal,true);
  for(const [name,service] of Object.entries(config.services)) {
    assert.equal(service.ports?.length??0,0);
    assert.equal(service.read_only,true);assert(service.cap_drop.includes("ALL"));
    assert(service.security_opt.includes("no-new-privileges:true"));
    assert.equal(service.cgroup_parent,"platformamarket.slice");
    if(name!=="cdek-sandbox-egress") assert.deepEqual(Object.keys(service.networks),["market"]);
  }
  assert.deepEqual(Object.keys(config.services["cdek-sandbox-egress"].networks).sort(),["cdek-egress","market"]);
  assert.equal(config.services.api.depends_on["cdek-sandbox-egress"].condition,"service_started");
  console.log("PASS sandbox proxy is the sole egress service; API remains isolated; no published ports; container controls retained");
} finally {rmSync(dir,{recursive:true,force:true});}
