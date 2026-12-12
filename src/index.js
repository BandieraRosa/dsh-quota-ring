/**
 * dsh-quota-ring — Host 半身。
 *
 * 本插件的全部逻辑都在浏览器侧（`./client`）：它注册
 * `conversation.input.model.label` 插槽，在模型名旁渲染额度圆环。
 * Host 侧无需任何服务，这里只保留一个空 apply 让 bundle 能正常挂载。
 */

export function apply() {}

export const inject = []
