import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, MODELS_PATH } from '../src/index.js'

const MODULES='/home/bandiera/.nvm/versions/node/v26.14.0/lib/node_modules/@deepseek-ai/dsh/node_modules'
const { Context } = await import(MODULES+'/@deepseek-ai/cordis/lib/index.js')
const { HostConnectionService } = await import(MODULES+'/@deepseek-ai/dsh-client-connection/lib/index.js')

function setup(fetchImpl, options={}) {
  const connection=new HostConnectionService(new Context(),[],{})
  let dispose
  apply({connection,effect(body){dispose=body()}}, options.config||{}, {
    fetchImpl, timeoutMs: options.timeoutMs||1000,
    now: options.now||(()=>1000),
  })
  return {
    dispose:()=>dispose?.(),
    call(provider='qoder') {
      const handler=connection.createSharedFetchHandler('/api')
      return handler.fetch(new Request('http://127.0.0.1:3080'+MODELS_PATH+'?provider='+provider),{principal:{kind:'owner'}})
    },
  }
}

test('model route scopes providers, projects safe metadata and coalesces cache', async () => {
  let calls=0
  let time=1000
  const route=setup(async (url,init)=>{
    calls++
    assert.equal(url,'http://127.0.0.1:3065/v1/models')
    assert.equal(init.headers.authorization,'Bearer test-qoder-key')
    return {ok:true,json:async()=>({data:[
      {id:'Qwen4-Max',name:'Qwen4-Max',credits:'x0.4 credits',pricing:{input:1.4},secret:'never'},
      {id:'MiniMax-M4',credits:'x0',pricing:null},
    ]})}
  },{config:{modelGateway:{providers:{qoder:'TEST_QODER_KEY'}}},now:()=>time})
  process.env.TEST_QODER_KEY='test-qoder-key'
  try {
    const [a,b]=await Promise.all([route.call(),route.call()])
    assert.equal(a.status,200)
    const body=await a.json()
    const follower=await b.json()
    assert.equal(follower.ok,true,'concurrent follower receives the same top-level payload')
    assert.equal(follower.payload,undefined,'inflight wrapper must not leak into the response')
    assert.equal(calls,1,'concurrent reads share one upstream request')
    assert.equal(body.ok,true)
    assert.deepEqual(body.data,[
      {id:'Qwen4-Max',credits:'x0.4 credits',pricing:{input:1.4}},
      {id:'MiniMax-M4',credits:'x0',pricing:null},
    ])
    assert.equal(body.data[0].name,undefined)
    assert.equal(body.data[0].secret,undefined)
    assert.equal(body.stale,false)
    const cachedBody=await (await route.call()).json()
    assert.equal(cachedBody.ok,true)
    assert.ok(Array.isArray(cachedBody.data))
    assert.equal(calls,1,'fresh cache is reused')
    delete process.env.TEST_QODER_KEY
    time=62000
    const stale=await (await route.call()).json()
    assert.equal(stale.ok,true,'missing credentials preserve the last good snapshot')
    assert.equal(stale.stale,true)
    assert.ok(Array.isArray(stale.data))
  } finally { await route.dispose(); delete process.env.TEST_QODER_KEY }
})

test('model route rejects unknown providers and reports missing keys without secrets', async () => {
  let calls=0
  const route=setup(async()=>{calls++;throw new Error('unexpected')},{
    config:{modelGateway:{providers:{qoder:'TEST_MISSING_MODEL_KEY'}}},
  })
  try {
    const unknown=await route.call('not-a-provider')
    assert.equal(unknown.status,400)
    const missing=await route.call('qoder')
    assert.deepEqual(await missing.json(),{ok:false,error:'missing_key',provider:'qoder'})
    assert.equal(calls,0)
  } finally { await route.dispose() }
})

test('model route timeout covers body parsing and allows retry', async () => {
  let calls=0, time=1000
  const route=setup(async()=>{
    calls++
    if(calls===1) return {ok:true,json:()=>new Promise(()=>{})}
    return {ok:true,json:async()=>({data:[{id:'Qwen4-Max',credits:'x0.4'}]})}
  },{timeoutMs:10,now:()=>time,config:{modelGateway:{providers:{qoder:'TEST_QODER_KEY'}}}})
  process.env.TEST_QODER_KEY='test-qoder-key'
  try {
    const first=await route.call()
    assert.equal((await first.json()).error,'timeout')
    time+=61000
    const second=await route.call()
    const body=await second.json()
    assert.equal(body.ok,true)
    assert.equal(body.data[0].credits,'x0.4')
  } finally { await route.dispose(); delete process.env.TEST_QODER_KEY }
})
