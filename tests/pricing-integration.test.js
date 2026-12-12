import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/index.js'
import { createPricingStore } from '../src/client/pricing-store.js'
import { formatModelName } from '../src/client/pricing.js'

const MODULES='/home/bandiera/.nvm/versions/node/v26.14.0/lib/node_modules/@deepseek-ai/dsh/node_modules'
const {Context}=await import(MODULES+'/@deepseek-ai/cordis/lib/index.js')
const {HostConnectionService}=await import(MODULES+'/@deepseek-ai/dsh-client-connection/lib/index.js')

test('real Host model route feeds the client multiplier store end to end', async () => {
  const connection=new HostConnectionService(new Context(),[],{})
  let dispose
  apply({connection,effect(fn){dispose=fn()}},{
    modelGateway:{providers:{qoder:'TEST_QODER_KEY'}},
  },{fetchImpl:async()=>({ok:true,json:async()=>({data:[
    {id:'Qwen4-Max',credits:'x0.4 credits',pricing:{input:1.413}},
    {id:'MiniMax-M4',credits:'x0',pricing:null},
  ]})})})
  process.env.TEST_QODER_KEY='test-key'
  const handler=connection.createSharedFetchHandler('/api')
  const store=createPricingStore({
    fetchImpl:(url,init)=>handler.fetch(new Request('http://127.0.0.1:3080'+url,init),{principal:{kind:'owner'}}),
  })
  try {
    await store.ensure('qoder')
    const qwen=store.get('qoder','Qwen4-Max')
    const minimax=store.get('qoder','MiniMax-M4')
    assert.equal(qwen.status,'ok')
    assert.equal(qwen.multiplier,'x0.4')
    assert.equal(minimax.multiplier,'x0')
    assert.equal(formatModelName('Qwen4-Max',qwen),'Qwen4-Max·x0.4')
    assert.equal(formatModelName('Qwen4-Max·x0.4',qwen),'Qwen4-Max·x0.4')
    assert.equal(formatModelName('MiniMax-M4',minimax),'MiniMax-M4·x0')
  } finally {
    store.stop()
    await dispose?.()
    delete process.env.TEST_QODER_KEY
  }
})
