"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
test("Groq adapter sends authorization only to the official Groq endpoint", async t => {
  const originalFetch = global.fetch;
  const previous = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-only-not-real";
  t.after(() => {
    global.fetch = originalFetch;
    if (previous === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous;
  });
  global.fetch = async (url, opts) => {
    assert.equal(url,"https://api.groq.com/openai/v1/chat/completions");
    assert.equal(opts.headers.Authorization,"Bearer test-only-not-real");
    assert.equal(opts.method,"POST");
    assert.equal(JSON.parse(opts.body).messages[0].content,"test");
    return {ok:true,json:async()=>({choices:[{message:{content:"mock reply"}}]})};
  };
  const {chat}=require("../src/groq");
  assert.equal(await chat([{role:"user",content:"test"}]),"mock reply");
});
