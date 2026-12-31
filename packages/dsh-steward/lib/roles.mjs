// Who can be given a task. A profile may override these or add its own (plugin config `roles`).
export const DEFAULT_ROLES = {
  builder: { name: "实现", writes: true, notes: "改代码、写测试、改文档，一切会改动文件的工作" },
  researcher: { name: "调研", writes: false, notes: "读代码、查资料、定位原因、比较方案、运行命令核对情况；只交报告，不改仓库，也不会建分支" },
  reviewer: { name: "评审", writes: false, internal: true, notes: "由程序在实现之后自动安排，不需要你指定" },
};

/** Roles with the profile's overrides. Only known fields are taken. */
export function resolveRoles(overrides = {}) {
  const roles = {};
  for (const id of new Set([...Object.keys(DEFAULT_ROLES), ...Object.keys(overrides ?? {})])) {
    const base = DEFAULT_ROLES[id] ?? { name: id, writes: false, notes: "" };
    const o = overrides?.[id] ?? {};
    if (Boolean(o.provider) !== Boolean(o.model)) throw new Error(`dsh-steward：角色 ${id} 的 provider 和 model 要一起写`);
    roles[id] = {
      ...base,
      ...(o.name ? { name: String(o.name) } : {}),
      ...(o.notes ? { notes: String(o.notes) } : {}),
      ...(typeof o.writes === "boolean" && !base.internal ? { writes: o.writes } : {}),
      ...(o.provider ? { model: { provider: o.provider, model: o.model, ...(o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}) } } : {}),
      ...(o.preset ? { preset: String(o.preset) } : {}),
    };
  }
  return roles;
}
