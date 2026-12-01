// Usage statistics (laoshi stats): for whoever reports on how requirements went.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/react-native";
import { useState } from "react";
import { Text, View } from "react-native";
import { useGovernance, useStats } from "./data";
import { minutes, tokens, TYPE_LABELS } from "./format";
import { formatComplianceRate, GOVERNANCE_CATEGORY_LABELS, GOVERNANCE_SEVERITY_LABELS } from "../shared/view-model";
import { BrandHeader, Chip, Eyebrow, rk, Status, useStyles } from "./ui";

type Tokens = NonNullable<import("../shared/contracts").StatsSummary["tokens"]>;

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Where the tokens went (1.13): a bar per step and per model, and the share spent on rework. */
function TokenShare({ theme, compact, t }: { theme: import("@getpaseo/plugin/client").PluginHostProps["theme"]; compact: boolean; t: Tokens }) {
  const s = useStyles(theme, compact);
  const bar = (key: string, label: string, value: number, share: number, note: string) => (
    <View key={key} style={{ gap: 2 }}>
      <View style={[s.row, { justifyContent: "space-between", flexWrap: "nowrap" }]}>
        <Text style={[s.text, { flexShrink: 1 }]}>{label}</Text>
        <Text style={s.muted}>
          {tokens(value)} · {pct(share)}
          {note}
        </Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
        <View style={{ width: `${Math.max(1, Math.round(share * 100))}%`, height: 6, backgroundColor: rk(theme).data }} />
      </View>
    </View>
  );
  return (
    <View style={[s.card, { gap: 10 }]}>
      <Eyebrow theme={theme} right={<Text style={s.muted}>token 花在哪</Text>}>TOKENS</Eyebrow>
      <Text style={s.text}>
        合计 {tokens(t.total)} tokens
        {t.rework ? `，其中返工（修订、修复、复验和第 2 轮起的评审）占 ${pct(t.rework.share)}` : ""}
        {t.cachedShare !== null ? `；输入中 ${pct(t.cachedShare)} 来自提示缓存` : ""}
      </Text>
      {t.perRequirement.median !== null ? <Text style={s.muted}>每个完成的需求中位数 {tokens(t.perRequirement.median)}</Text> : null}
      <View style={{ gap: 8 }}>{t.byStep.slice(0, 12).map((r) => bar(r.stepId, r.title, r.tokens, r.share, `（${r.steps} 次）`))}</View>
      {t.byAgent.some((a) => a.agent !== "（未记录）") ? (
        <>
          <Text style={[s.text, { fontWeight: "600" }]}>按模型</Text>
          <View style={{ gap: 8 }}>{t.byAgent.map((r) => bar(r.agent, r.agent, r.tokens, r.share, `（${r.steps} 步）`))}</View>
        </>
      ) : null}
    </View>
  );
}

function month(offset: number, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const OUTCOME: Record<string, string> = { completed: "已完成", completed_with_issues: "有遗留问题", not_completed: "未完成", unknown: "结论未记录" };

function GovernanceSection({ theme, compact }: { theme: import("@getpaseo/plugin/client").PluginHostProps["theme"]; compact: boolean }) {
  const s = useStyles(theme, compact);
  const periods = [
    { label: "最近 7 天", value: { since: "7d" } },
    { label: "最近 30 天", value: { since: "30d" } },
    { label: "本月", value: { month: month(0) } },
    { label: "全部", value: { since: "all" } },
  ];
  const categories: Array<{ label: string; value?: "deviation" | "security" | "policy" }> = [
    { label: "全部分类" },
    { label: "流程偏离", value: "deviation" },
    { label: "安全事件", value: "security" },
    { label: "策略背离", value: "policy" },
  ];
  const [pick, setPick] = useState(1);
  const [catPick, setCatPick] = useState(0);
  const [userFilter, setUserFilter] = useState<string | undefined>(undefined);
  const [projectFilter, setProjectFilter] = useState<string | undefined>(undefined);
  const query = useGovernance({
    ...periods[pick].value,
    ...(categories[catPick].value ? { category: categories[catPick].value } : {}),
    ...(userFilter ? { user: userFilter } : {}),
    ...(projectFilter ? { project: projectFilter } : {}),
  });
  const g = query.data;
  const codeLabels = new Map((g?.byDimension.codes ?? []).map((c) => [c.code, c.label]));

  const card = (label: string, value: string, note?: string) => (
    <View key={label} style={[s.card, { minWidth: compact ? "45%" : 160, flexGrow: 1 }]}>
      <Text style={s.muted}>{label}</Text>
      <Text style={[s.text, { fontSize: 22, fontWeight: "600" }]}>{value}</Text>
      {note ? <Text style={s.muted}>{note}</Text> : null}
    </View>
  );

  return (
    <>
      <View style={s.row}>
        {periods.map((p, i) => (
          <Chip key={p.label} theme={theme} label={p.label} active={i === pick} onPress={() => setPick(i)} />
        ))}
      </View>
      <View style={s.row}>
        {categories.map((c, i) => (
          <Chip key={c.label} theme={theme} label={c.label} active={i === catPick} onPress={() => setCatPick(i)} />
        ))}
      </View>
      {g && g.byDimension.users.length > 0 ? (
        <View style={s.row}>
          <Chip theme={theme} label="全部成员" active={!userFilter} onPress={() => setUserFilter(undefined)} />
          {g.byDimension.users.slice(0, 8).map((u) => (
            <Chip key={u.user} theme={theme} label={u.user} active={userFilter === u.user} onPress={() => setUserFilter(userFilter === u.user ? undefined : u.user)} />
          ))}
        </View>
      ) : null}
      {g && g.byDimension.codebases.length > 0 ? (
        <View style={s.row}>
          <Chip theme={theme} label="全部代码库" active={!projectFilter} onPress={() => setProjectFilter(undefined)} />
          {g.byDimension.codebases.slice(0, 8).map((c) => (
            <Chip key={c.codebase} theme={theme} label={c.codebase} active={projectFilter === c.codebase} onPress={() => setProjectFilter(projectFilter === c.codebase ? undefined : c.codebase)} />
          ))}
        </View>
      ) : null}
      <Status
        theme={theme}
        loading={query.isPending}
        error={query.error}
        empty={g && g.summary.requirementsTotal === 0 && g.events.length === 0 ? "这个时间段和筛选条件下没有合规审计或运行记录。" : null}
      />
      {g && (g.summary.requirementsTotal > 0 || g.events.length > 0) ? (
        <>
          <View style={[s.row, { alignItems: "stretch" }]}>
            {card(
              "需求合规率",
              formatComplianceRate(g.summary.complianceRate),
              `${g.summary.requirementsTotal > 0 ? `合规 ${g.summary.compliantCount}/${g.summary.requirementsTotal} · ` : ""}${g.policy.mode === "report" ? "策略：仅报告" : "策略：未启用"}`,
            )}
            {card("流程偏离", String(g.summary.deviationCount), `高严重级 ${g.summary.highSeverityCount} 条`)}
            {card(
              "安全命中",
              String(g.summary.security.secretHits + g.summary.security.dangerCommands),
              `密钥 ${g.summary.security.secretHits}（未解决 ${g.summary.security.secretUnresolved}）· 危险命令 ${g.summary.security.dangerCommands} · 自动放行 ${g.summary.security.autoApprovedPermissions}`,
            )}
            {card("覆盖范围", `${g.machines.length} 台机器`, `${g.byDimension.users.length} 名成员 · ${g.byDimension.codebases.length} 个代码库`)}
          </View>
          {g.byDimension.users.length > 0 ? (
            <View style={s.card}>
              <Text style={s.heading}>按成员</Text>
              {g.byDimension.users.map((u) => (
                <Text key={u.user} style={s.text}>
                  {u.user}：需求 {u.requirements}，合规 {u.compliant}，偏离 {u.deviations}，安全 {u.securityEvents}
                </Text>
              ))}
            </View>
          ) : null}
          {g.byDimension.codebases.length > 0 ? (
            <View style={s.card}>
              <Text style={s.heading}>按代码库</Text>
              {g.byDimension.codebases.map((c) => (
                <Text key={c.codebase} style={s.text}>
                  {c.codebase}：需求 {c.requirements}，合规 {c.compliant}，偏离 {c.deviations}，安全 {c.securityEvents}
                </Text>
              ))}
            </View>
          ) : null}
          {g.byDimension.codes.length > 0 ? (
            <View style={s.card}>
              <Text style={s.heading}>按事件类型</Text>
              {g.byDimension.codes.map((c) => (
                <Text key={c.code} style={s.text}>
                  {c.label}（{c.code}）：{c.count} 次（{GOVERNANCE_CATEGORY_LABELS[c.category] ?? c.category}）
                </Text>
              ))}
            </View>
          ) : null}
          {g.events.length > 0 ? (
            <View style={s.card}>
              <Text style={s.heading}>最近审计事件（{Math.min(30, g.events.length)} 条）</Text>
              {g.events.slice(0, 30).map((ev) => (
                <View key={ev.id} style={{ gap: 2, paddingBottom: 6 }}>
                  <Text style={s.text}>
                    [{GOVERNANCE_SEVERITY_LABELS[ev.severity] ?? ev.severity}] {codeLabels.get(ev.code) ?? ev.code}（{ev.at.slice(0, 19).replace("T", " ")} · {ev.user}）
                  </Text>
                  {ev.requirement ? (
                    <Text style={s.muted}>
                      需求：{ev.requirement.project}/{ev.requirement.name}（{ev.requirement.title}）
                    </Text>
                  ) : null}
                  {ev.reason ? <Text style={s.muted}>{ev.reason}</Text> : null}
                </View>
              ))}
            </View>
          ) : null}
          <Text style={s.muted}>导出管理汇报：laoshi governance --report --month {month(0)}；跨机汇总：laoshi governance --export 与 --merge。</Text>
        </>
      ) : null}
    </>
  );
}

export function StatsScreen({ theme, layout }: PluginScreenProps) {
  const s = useStyles(theme, layout.compact);
  const [subTab, setSubTab] = useState<"usage" | "governance">("usage");
  const periods = [
    { label: "最近 30 天", value: { since: "30d" } },
    { label: "本月", value: { month: month(0) } },
    { label: "上月", value: { month: month(-1) } },
  ];
  const [pick, setPick] = useState(0);
  const query = useStats(periods[pick].value);
  const d = query.data;
  const card = (label: string, value: string, note?: string) => (
    <View key={label} style={[s.card, { minWidth: layout.compact ? "45%" : 160, flexGrow: 1 }]}>
      <Text style={s.muted}>{label}</Text>
      <Text style={[s.text, { fontSize: 22, fontWeight: "600" }]}>{value}</Text>
      {note ? <Text style={s.muted}>{note}</Text> : null}
    </View>
  );
  return (
    <View style={s.screen}>
      <ScrollView contentContainerStyle={s.body}>
        <BrandHeader theme={theme} page="使用统计" />
        <View style={s.row}>
          <Chip theme={theme} label="效率与用量" active={subTab === "usage"} onPress={() => setSubTab("usage")} />
          <Chip theme={theme} label="合规与安全" active={subTab === "governance"} onPress={() => setSubTab("governance")} />
        </View>
        {subTab === "governance" ? (
          <GovernanceSection theme={theme} compact={layout.compact} />
        ) : (
          <>
            <View style={s.row}>
              {periods.map((p, i) => (
                <Chip key={p.label} theme={theme} label={p.label} active={i === pick} onPress={() => setPick(i)} />
              ))}
            </View>
            <Status theme={theme} loading={query.isPending} error={query.error} empty={d && d.active === 0 ? "这段时间没有流水线运行记录。" : null} />
            {d && d.active > 0 ? (
              <>
                <View style={[s.row, { alignItems: "stretch" }]}>
                  {card("有进展的需求", String(d.active), Object.entries(d.byType).map(([k, v]) => `${TYPE_LABELS[k] ?? "普通"} ${v}`).join("，"))}
                  {card("完成", String(d.completed.total), Object.entries(d.completed.byOutcome).map(([k, v]) => `${OUTCOME[k] ?? k} ${v}`).join("，"))}
                  {card("交付周期中位数", d.cycleHours.median === null ? "-" : `${d.cycleHours.median} 小时`, "首次开始到完成")}
                  {card("平均评审轮数", d.rework.averageReviewRounds === null ? "-" : String(d.rework.averageReviewRounds), d.rework.withDefectRounds === null ? undefined : `${Math.round(d.rework.withDefectRounds * 100)}% 需要缺陷修复`)}
                  {card("agent 合计用时", minutes(d.usage.agentMinutes), `输入 ${tokens(d.usage.inputTokens)}，输出 ${tokens(d.usage.outputTokens)} tokens`)}
                  {d.usage.costUsd !== null ? card("费用", `$${d.usage.costUsd.toFixed(2)}`) : null}
                </View>
                {d.oversight && d.oversight.reviews.total + d.oversight.acceptance.total + d.oversight.merged.requirements + d.oversight.issues.total > 0 ? (
                  <View style={s.card}>
                    <Eyebrow theme={theme} right={<Text style={s.muted}>人工把关和合并后</Text>}>OVERSIGHT</Eyebrow>
                    <Text style={s.text}>
                      人工代码评审 {d.oversight.reviews.total} 次（{d.oversight.reviews.requirements} 个需求），退回修改 {d.oversight.reviews.sentBack} 次；第一次就通过 {d.oversight.reviews.passedFirstTime} 个
                    </Text>
                    <Text style={s.text}>
                      需求方验收 {d.oversight.acceptance.total} 次，不通过 {d.oversight.acceptance.failed} 次；第一次就通过 {d.oversight.acceptance.passedFirstTime} 个
                    </Text>
                    <Text style={s.text}>
                      合并进主干 {d.oversight.merged.requirements} 个需求
                      {d.oversight.merged.medianHoursAfterCompletion === null ? "" : `，完成到合并中位数 ${d.oversight.merged.medianHoursAfterCompletion} 小时`}；合并后发现问题 {d.oversight.issues.total} 个
                    </Text>
                  </View>
                ) : null}
                {d.tokens?.total ? <TokenShare theme={theme} compact={layout.compact} t={d.tokens} /> : null}
                {d.waits.length > 0 ? (
                  <View style={s.card}>
                    <Text style={s.heading}>等待</Text>
                    {d.waits.map((w) => (
                      <Text key={w.kind} style={s.text}>
                        {w.label}：{w.requirements} 个需求，平均 {minutes(w.averageMinutes)}
                      </Text>
                    ))}
                  </View>
                ) : null}
                <View style={s.card}>
                  <Text style={s.heading}>各步骤用时</Text>
                  {d.steps.map((st) => (
                    <Text key={st.stepId} style={s.text}>
                      {st.title}：{st.count} 次，平均 {minutes(st.averageMinutes)}，合计 {minutes(st.totalMinutes)}
                    </Text>
                  ))}
                  <Text style={s.muted}>
                    质量门运行 {d.rework.gateRuns} 次，发现新失败 {d.rework.gateFailed} 次。机器：{d.machines.join("、")}
                  </Text>
                </View>
                <Text style={s.muted}>给管理方的汇报文件：在终端运行 laoshi stats --report --month {month(0)}；几台机器一起汇报见 laoshi stats --export 和 --merge。</Text>
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}
