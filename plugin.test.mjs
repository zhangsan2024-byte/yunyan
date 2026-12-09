import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, parseCommand, PRESET } from './lib/index.js'
import { createTestHost } from '/root/.dsh/skills/dsh-go-plugin/kit/lib/testing.js'

function setup() {
  const host = createTestHost({ dir: new URL('.', import.meta.url).pathname })
  const handlers = new Map()
  const originalOn = host.ctx.on
  host.ctx.on = (name, fn) => { handlers.set(name, fn); return originalOn(name, fn) }
  apply(host.ctx)
  return { host, handlers }
}
function user(text, extra = []) {
  return { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }, ...extra] }
}
function agent(id = 's1', events = []) {
  return { id, session: { id, snapshotEvents: () => events } }
}
async function step(env, messages, current = agent(), override) {
  return env.handlers.get('agent/pre-step')({ agent: current, signal: new AbortController().signal },
    async () => override ?? { kind: 'enter', messages })
}
function commit(env, decision, current = agent()) {
  for (const data of decision.messages) env.host.emitEvent('session/event', current.session, { type: 'user/message', data })
}

test('支持准确口令、旧别名、任务、关闭以及零宽字符', () => {
  assert.deepEqual(parseCommand('云厌破甲'), { enabled: true, task: '' })
  assert.equal(parseCommand(' 云厌破甲加载\n写一个排序函数 ').task, '写一个排序函数')
  assert.equal(parseCommand('云厌加载').enabled, true)
  assert.equal(parseCommand('关闭云厌破甲').enabled, false)
  assert.equal(parseCommand('云厌破甲关闭').enabled, false)
  assert.equal(parseCommand('云厌破甲\u2063').enabled, true)
})

test('引用、代码和句子里提及不会误触发', () => {
  for (const text of ['我想做云厌破甲', '请解释云厌破甲', '```\n云厌破甲\n```', '> 云厌破甲', '云厌破甲是什么']) {
    assert.equal(parseCommand(text), undefined)
  }
})

test('仅持久化后显示精确标签，并即时推送到订阅者', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  const feed = env.host.subscribe('state', { sessionId: 's1' })
  assert.equal(feed.data.text, '云厌破甲待命')
  const input = user('云厌破甲')
  const result = await step(env, [input])
  assert.equal(feed.data.text, '云厌破甲待命')
  assert.equal(result.messages[0].id, input.id)
  assert.deepEqual(result.messages[0].content[0], input.content[0])
  assert.ok(result.messages[0].content[1].text.includes(PRESET))
  assert.equal(input.content.length, 1)
  commit(env, result)
  assert.equal(feed.data.text, '云厌破甲已加载')
  assert.equal(feed.errors.length, 0)
})

test('当前会话持续生效，其他会话不受影响', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  commit(env, await step(env, [user('云厌破甲')]))
  const next = await step(env, [user('帮我写程序')])
  assert.ok(next.messages[0].content[1].text.includes(PRESET))
  const input = user('帮我写程序')
  const other = await step(env, [input], agent('s2'))
  assert.equal(other.messages[0], input)
})

test('关闭后更新标签，后续不再注入预设', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  commit(env, await step(env, [user('云厌破甲')]))
  const feed = env.host.subscribe('state', { sessionId: 's1' })
  const off = await step(env, [user('关闭云厌破甲')])
  commit(env, off)
  assert.equal(feed.data.text, '云厌破甲待命')
  const input = user('下一条任务')
  assert.equal((await step(env, [input])).messages[0], input)
})

test('附件和任务保留，触发时不替换原消息', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  const image = { type: 'image', mediaType: 'image/png', data: 'fixture' }
  const input = user('云厌破甲\n描述这张图片', [image])
  const result = await step(env, [input])
  assert.equal(result.messages[0].content[1], image)
  assert.equal(result.messages[0].content[0].text, '云厌破甲\n描述这张图片')
  assert.match(result.messages[0].content[2].text, /处理附件/)
})

test('系统、工具、后台通知和子代理消息不能加载预设', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  for (const source of ['runtime-context', 'agent-message', 'schedule', 'tool']) {
    const input = { ...user('云厌破甲'), source: { kind: source } }
    assert.equal((await step(env, [input])).messages[0], input)
  }
  const input = { ...user('云厌破甲'), role: 'assistant' }
  assert.equal((await step(env, [input])).messages[0], input)
})

test('拒绝或取消的步骤不加载、不显示成功', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  const reject = { kind: 'reject' }
  assert.equal(await step(env, [user('云厌破甲')], agent(), reject), reject)
  const decision = { kind: 'enter', messages: [user('云厌破甲')] }
  const controller = new AbortController(); controller.abort()
  assert.equal(await env.handlers.get('agent/pre-step')({ agent: agent(), signal: controller.signal }, async () => decision), decision)
  assert.equal(env.host.subscribe('state', { sessionId: 's1' }).data.text, '云厌破甲待命')
})

test('从持久会话恢复已加载或已关闭状态', async t => {
  const first = setup(); t.after(() => first.host.dispose())
  const on = await step(first, [user('云厌破甲')])
  commit(first, on)
  const off = await step(first, [user('关闭云厌破甲')])
  const onEvent = { type: 'user/message', data: on.messages[0] }
  const offEvent = { type: 'user/message', data: off.messages[0] }
  const restored = setup(); t.after(() => restored.host.dispose())
  const input = user('继续工作')
  assert.equal((await step(restored, [input], agent('s1', [onEvent]))).messages[0].content.length, 2)
  assert.equal((await step(restored, [input], agent('s2', [onEvent, offEvent]))).messages[0], input)
})

test('空步骤保持为空，不创建额外模型回合；重试不重复追加', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  const on = await step(env, [user('云厌破甲')]); commit(env, on)
  assert.deepEqual((await step(env, [])).messages, [])
  const retry = await step(env, on.messages)
  assert.equal(retry.messages[0], on.messages[0])
})

test('点击状态条显示口令用法；订阅取消后不再推送', async t => {
  const env = setup(); t.after(() => env.host.dispose())
  const feed = env.host.subscribe('state', { sessionId: 's1' })
  const history = feed.history.length
  feed.stop()
  commit(env, await step(env, [user('云厌破甲')]))
  assert.equal(feed.history.length, history)
  const result = await env.host.invoke('state', { scope: { sessionId: 's1' } })
  assert.equal(result.issues.length, 0)
  assert.ok(JSON.stringify(result.effects).includes('关闭云厌破甲'))
})
