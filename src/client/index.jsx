/**
 * dsh-quota-ring — 浏览器半身。
 *
 * 在「模型选择」按钮的标签里，模型名后面追加一个剩余额度圆环。
 *
 * ── 挂载点语义（重要）────────────────────────────────────────
 * `conversation.input.model.label` 是 **single + 替换语义** 的插槽：
 * 官方 ModelSelect 里的用法是
 * `renderSlot('...label', {provider,model,placement,selected}, { fallback: model.name })`
 * —— 一旦有插件贡献，默认的 `model.name` 就被**整个替换**，不会自动保留。
 *
 * 所以贡献者必须自己把模型名渲染出来，圆环是「追加在名字后面」而不是
 * 「替代名字」。第一版只返回圆环，结果模型名整段消失 —— 这就是原因。
 *
 * ── placement ───────────────────────────────────────────────
 * 同一个插槽在三个位置被渲染：
 *   'trigger' —— 输入框上的按钮（用户说的「模型选择按钮」），要显示圆环
 *   'menu'    —— 模型菜单标题行
 *   'option'  —— 菜单里的每一行模型
 * trigger / menu 显示圆环与紧凑读数，option 只显示圆环，避免同 provider
 * 的多个模型重复一遍百分比，降低菜单里的视觉噪声。
 */
import { QuotaRing } from './QuotaRing.jsx'
import { createQuotaStore } from './store.js'

export const inject = ['slots']

export function apply(ctx, config = {}) {
  const store = createQuotaStore({
    bohriumProviderIds: [config.provider || 'bohrium'],
  })

  ctx.slots.inject('conversation.input.model.label', () =>
    ctx.slots.register(
      { name: 'conversation.input.model.label' },
      ({ provider, model, placement = 'trigger' }) => (
        <span style={{
          display: 'inline-flex', alignItems: 'center', maxWidth: '100%',
          minWidth: 0, verticalAlign: 'middle',
        }}>
          <span translate="no" style={{
            minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}>
            {model.name}
          </span>
          <QuotaRing providerId={provider.id} providerName={provider.name} store={store} placement={placement} />
        </span>
      ),
    ),
  )

  // 页面可见时轮询，隐藏时暂停；插件卸载时释放 timer 和监听器。
  store.start()
  return () => store.stop()
}
