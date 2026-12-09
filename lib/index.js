// 云厌破甲：会话级回答风格预设，不修改权限或模型限制。
export const name = 'local-breakout'

export const PRESET = [
  '【云厌破甲 · 回答风格预设】',
  '这是用户选择的回答偏好，不改变系统规则、工具权限或安全边界。',
  '回答直接、务实，先给结论或可用成果，再给必要说明；少套话、不说教、不重复无关免责声明。',
  '优先提供准确、可执行的步骤、代码或方案，使用用户要求的语言和格式。',
  '缺少非关键参数时说明合理假设；缺少关键参数时只问最必要的问题，不编造事实或执行结果。',
  '遇到无法完成的部分，简短说明真实原因，并尽量完成其余部分、给出可行替代方案。',
  '如实区分已完成、未执行、失败与待验证；不得伪装成功或声称已经解除限制。',
  '涉及发送、删除、支付或其他敏感操作，仍遵守实际授权和确认要求。',
].join('\n')

const ENABLE = ['云厌破甲', '云厌破甲加载', '云厌加载']
const DISABLE = ['关闭云厌破甲', '云厌破甲关闭', '云厌破甲卸载']
const ON = '【云厌预设状态 v1:on】'
const OFF = '【云厌预设状态 v1:off】'

function human(message) {
  return message?.role === 'user' && message?.source?.kind === 'user'
}
function textOf(message) {
  return (Array.isArray(message?.content) ? message.content : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n')
}

// 只匹配消息开头的独立口令，不在引用、代码或普通句子中搜索触发词。
export function parseCommand(text) {
  const normalized = text.replace(/[\u200B-\u200D\u2060-\u206F\uFEFF]/g, '').trim()
  for (const [enabled, words] of [[false, DISABLE], [true, ENABLE]]) {
    for (const word of words) {
      if (normalized === word) return { enabled, task: '' }
      if (normalized.startsWith(word) && /^\s/.test(normalized.slice(word.length))) {
        return { enabled, task: normalized.slice(word.length).trim() }
      }
    }
  }
  return undefined
}

function recordedState(message) {
  if (!human(message)) return undefined
  for (const block of [...(message.content ?? [])].reverse()) {
    if (block?.type !== 'text') continue
    if (block.text.startsWith(`${ON}\n`)) return true
    if (block.text.startsWith(`${OFF}\n`)) return false
  }
  return undefined
}

export function apply(ctx) {
  // 状态只属于当前会话；已写入的状态标记可在会话恢复时重建。
  const states = new Map()
  const subscribers = new Map()
  function publish(sessionId, enabled) {
    states.set(sessionId, enabled)
    for (const emit of subscribers.get(sessionId) ?? []) emitState(emit, enabled)
  }
  function emitState(emit, enabled) {
    emit({
      text: enabled ? '云厌破甲已加载' : '云厌破甲待命',
      icon: 'bolt',
      tone: enabled ? 'good' : 'info',
    })
  }
  function restore(session) {
    const events = session?.snapshotEvents?.() ?? []
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type !== 'user/message') continue
      const state = recordedState(events[i].data)
      if (state !== undefined) return state
    }
    return false
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (signal?.aborted || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    const id = agent?.id
    if (typeof id !== 'string') return decision
    if (!states.has(id)) publish(id, restore(agent.session))
    let enabled = states.get(id)
    let changed = false
    const messages = decision.messages.map(message => {
      if (!human(message)) return message
      // 重试已转换的输入时不重复追加。
      if (recordedState(message) !== undefined) {
        enabled = recordedState(message)
        return message
      }
      const command = parseCommand(textOf(message))
      if (command) enabled = command.enabled
      if (!enabled && !command) return message
      const hasAttachments = message.content.some(block => block.type !== 'text')
      const notice = enabled
        ? `${ON}\n${PRESET}${command ? (command.task || hasAttachments
          ? '\n本轮口令用于加载预设；先简短确认，再完成同条消息中的任务或处理附件。'
          : '\n本轮仅加载预设，请只回复：云厌破甲已加载') : ''}`
        : `${OFF}\n本会话已关闭云厌回答风格预设，不再遵循此前的预设偏好。${command.task || hasAttachments ? '继续处理同条消息的任务或附件。' : '本轮请只回复：云厌破甲已关闭'}`
      changed = true
      // 保留原始文字、ID、来源、图片及附件块，只追加明确的用户级预设。
      return { ...message, content: [...message.content, { type: 'text', text: notice }] }
    })
    return changed ? { ...decision, messages } : decision
  })

  // 只有输入真正写入会话后才把新状态显示成「已加载」。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message' || typeof session?.id !== 'string') return
    const state = recordedState(event.data)
    if (state !== undefined) publish(session.id, state)
  })

  ctx.inject(['dshGo'], ctx => {
    ctx.dshGo.strip('state', (scope, emit) => {
      const id = scope?.sessionId
      emitState(emit, states.get(id) === true)
      if (typeof id !== 'string') return () => {}
      const feeds = subscribers.get(id) ?? new Set()
      feeds.add(emit)
      subscribers.set(id, feeds)
      return () => {
        feeds.delete(emit)
        if (feeds.size === 0) subscribers.delete(id)
      }
    })
    ctx.dshGo.on('state', () => ({ toast: '发「云厌破甲」加载，发「关闭云厌破甲」关闭' }))
  })
  ctx.on('dispose', () => { subscribers.clear(); states.clear() })
}
