import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { allowedRequest, sandboxProxy } from "./cdek-sandbox-proxy.mjs";

test("fixed sandbox routes exclude other providers and unsupported operations", () => {
  assert(allowedRequest("GET", "/v2/location/cities?city=%D0%90%D0%BB%D0%BC%D0%B0%D1%82%D1%8B"));
  assert(allowedRequest("POST", "/v2/orders"));
  for (const target of ["https://api.cdek.ru/v2/orders", "//api.cdek.ru/v2/orders", "/v2/../orders", "/v2/%2e%2e/orders", "/v2/orders/../oauth/token", "/v2/webhooks", "/v2/intakes"]) assert.equal(allowedRequest("GET",target),false,target);
  assert.equal(allowedRequest("PATCH","/v2/orders"),false);
});
test("proxy authenticates, rejects unknown paths and bounds request/response bodies", async () => {
  const key="k".repeat(48); const calls=[]; let large=false;
  const server=sandboxProxy(key,async(url,options)=>{
    calls.push({url,...options});
    return {status:202,text:async()=>large?"x".repeat(1024*1024+1):'{"entity":{}}'};
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const base=`http://127.0.0.1:${server.address().port}`;
  const headers={"x-market-sandbox-key":key,authorization:"Bearer synthetic"};
  try {
    assert.equal((await fetch(base+"/v2/orders")).status,403);
    assert.equal((await fetch(base+"/v2/webhooks",{headers})).status,403);
    assert.equal(calls.length,0);
    assert.equal((await fetch(base+"/v2/orders",{headers,method:"POST",body:"x".repeat(1024*1024+1)})).status,413);
    assert.equal(calls.length,0);
    const response=await fetch(base+"/v2/orders",{headers,method:"POST",body:"{}"});
    assert.equal(response.status,202);assert.equal(await response.text(),'{"entity":{}}');
    assert.equal(calls[0].url,"https://api.edu.cdek.ru/v2/orders");assert.deepEqual(calls[0].allowedHosts,["api.edu.cdek.ru"]);
    assert.equal(calls[0].timeoutMs,9000);assert.equal(calls[0].maxResponseBytes,1024*1024);
    assert.equal(calls[0].headers["x-market-sandbox-key"],undefined);
    large=true;assert.equal((await fetch(base+"/v2/orders",{headers})).status,502);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
