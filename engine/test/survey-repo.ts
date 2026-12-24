// A small order system with a made-up history and 21 planted defects whose answers are known:
// which commit fixed each, which introduced it, when, and why. The survey is checked against it.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Expected {
  /** Where the fix was found; null: none. */
  fix: "given" | "number" | "guess" | null;
  /** Labels of the fix and introducing commits (the first is the main one). */
  fixes: string[];
  introduced: string | null;
  how?: "changed" | "nearby";
  era: "近期变更" | "历史遗留" | "无法判断";
  requirement?: string;
  source: string;
}

export interface KnownRepo {
  dir: string;
  csv: string;
  requirements: string;
  commits: Record<string, string>;
  expected: Record<string, Expected>;
}

const service = (name: string, body: string) => `package mall;\n\npublic class ${name} {\n${body}\n}\n`;
const method = (sig: string, ...lines: string[]) => [`    public ${sig} {`, ...lines.map((l) => `        ${l}`), "    }"].join("\n");

export function knownRepo(): KnownRepo {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "survey-known-")));
  const dir = path.join(root, "mall");
  fs.mkdirSync(dir);
  const commits: Record<string, string> = {};
  let clock = "";
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_AUTHOR_NAME: "某人", GIT_AUTHOR_EMAIL: "dev@example.invalid", GIT_COMMITTER_NAME: "某人", GIT_COMMITTER_EMAIL: "dev@example.invalid", GIT_AUTHOR_DATE: `${clock}T10:00:00+0800`, GIT_COMMITTER_DATE: `${clock}T10:00:00+0800` },
    }).trim();
  const src = (name: string) => `src/main/java/mall/${name}.java`;
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const edit = (file: string, from: string, to: string) => {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    if (!text.includes(from)) throw new Error(`${file}: no "${from}"`);
    put(file, text.replace(from, to));
  };
  const commit = (label: string, day: string, message: string) => {
    clock = day;
    git("add", "-A");
    git("commit", "-q", "-m", message);
    commits[label] = git("rev-parse", "HEAD");
  };

  clock = "2022-03-01";
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  // The code came from an older system in one go.
  for (let i = 0; i < 60; i++) put(src(`old/Legacy${i}`), service(`Legacy${i}`, method(`int v${i}()`, `return ${i};`)));
  put(src("PriceUtil"), service("PriceUtil", method("long round(double v)", "long cents = (long) (v * 100);", "return cents;")));
  put(src("StockService"), service("StockService", method("void deduct(long sku, int n)", "int left = dao.find(sku);", "dao.update(sku, left - n);")));
  put("src/main/resources/application.yml", "stock:\n  timeout: 3000\n");
  commit("import", "2022-03-01", "从旧系统迁移代码");

  put(src("RefundService"), service("RefundService", method("long fee(long amount)", "long fee = amount * 2 / 100;", "return fee;")));
  commit("refund", "2023-05-10", "REQ-3 退款手续费");
  put(src("OrderService"), service("OrderService", [method("void cancel(long id)", "Order order = dao.find(id);", "order.setStatus(CANCELLED);", "dao.save(order);"), "", method("List<Order> list(long user)", "return dao.listByUser(user);")].join("\n")));
  commit("order", "2025-09-01", "REQ-10 订单取消与列表");
  put(src("CouponService"), service("CouponService", [method("long discount(Coupon c, long total)", "long off = total * c.rate() / 10;", "return total - off;"), "", method("boolean usable(Coupon c, Date now)", "return c.end().after(now);")].join("\n")));
  commit("coupon", "2025-10-12", "REQ-11 优惠券");
  put(src("ExportService"), service("ExportService", [method("void export(Query q)", "List<Order> rows = dao.query(q);", "writer.write(rows);"), "", method("String fileName(Query q)", 'return "订单" + q.day() + ".xls";')].join("\n")));
  commit("export", "2025-11-03", "REQ-12 导出订单");
  put(src("MemberService"), service("MemberService", [method("int level(long points)", "if (points > 1000) return 2;", "return 1;"), "", method("void addPoints(long id, long n)", "long now = dao.points(id) + n;", "dao.savePoints(id, now);")].join("\n")));
  commit("member", "2025-12-05", "会员等级与积分");
  put("web/发货/shipping.js", "export function canShip(order) {\n  const ready = order.status === 'PAID';\n  return ready;\n}\n");
  put("docs/features/20260108-shipping/spec.md", "# 发货按钮\n\n已付款且未退款的订单才能发货。\n");
  commit("shipping", "2026-01-08", "feat: 发货按钮");
  put(src("NoticeService"), service("NoticeService", method("void send(Order o)", 'String text = "您的订单" + o.id() + "已发货";', "sms.send(o.phone(), text);")));
  commit("notice", "2026-01-15", "发货短信通知");
  put(src("InvoiceService"), service("InvoiceService", method("Invoice open(Order o)", "Invoice inv = new Invoice(o.title());", "inv.setAmount(o.total() + o.freight());", "return inv;")));
  commit("invoice", "2026-01-20", "REQ-13 开票");
  // Reformatting: spaces only, then also line breaks (this one has to be ignored by hand).
  put(src("CouponService"), fs.readFileSync(path.join(dir, src("CouponService")), "utf8").replace(/^ {4}/gm, "\t").replace(/^\t {4}/gm, "\t\t"));
  commit("tabs", "2026-02-01", "统一缩进");
  edit(src("ExportService"), 'return "订单" + q.day() + ".xls";', 'return "订单"\n            + q.day()\n            + ".xls";');
  commit("format", "2026-02-02", "格式化代码");
  // The member level moved to its own class.
  edit(src("MemberService"), `${method("int level(long points)", "if (points > 1000) return 2;", "return 1;")}\n\n`, "");
  put(src("LevelRule"), service("LevelRule", method("int level(long points)", "if (points > 1000) return 2;", "return 1;")));
  commit("move", "2026-02-10", "拆出等级规则");
  // A new requirement changes what an old feature relies on.
  edit(src("OrderService"), "return dao.listByUser(user);", "return dao.listByUserAndStatus(user, ACTIVE);");
  commit("active", "2026-02-20", "REQ-14 列表只显示进行中的订单");

  const expected: Record<string, Expected> = {};
  const rows: string[][] = [];
  const defect = (id: string, title: string, description: string, found: string, e: Expected, more: Partial<Record<"commit" | "req" | "module" | "closed" | "resolution", string>> = {}) => {
    expected[id] = e;
    rows.push([id, title, description, found, more.closed ?? "", "生产", more.module ?? "", more.commit ?? "", more.req ?? "", more.resolution ?? ""]);
  };

  edit(src("CouponService"), "c.rate() / 10", "c.rate() / 100");
  commit("fix101", "2026-03-02", "BUG-101 折扣算错");
  defect("BUG-101", "满减优惠多减了钱", "九折券减了九成", "2026-03-01", { fix: "number", fixes: ["fix101"], introduced: "coupon", how: "changed", era: "近期变更", requirement: "REQ-11", source: "实现错误" }, { module: "优惠券" });

  edit(src("OrderService"), "        order.setStatus(CANCELLED);", "        if (order.paid()) refund.start(order);\n        order.setStatus(CANCELLED);");
  commit("fix102", "2026-03-04", "BUG-102: 已付款订单取消时退款");
  defect("BUG-102", "取消已付款订单没有退款", "用户取消后钱没有退回", "2026-03-03", { fix: "number", fixes: ["fix102"], introduced: "order", how: "nearby", era: "无法判断", requirement: "REQ-10", source: "需求遗漏" }, { module: "订单" });

  edit(src("ExportService"), '+ ".xls"', '+ ".xlsx"');
  commit("fix103", "2026-03-06", "fix BUG-103 导出文件打不开");
  defect("BUG-103", "导出的文件打不开", "提示格式与扩展名不一致", "2026-03-05", { fix: "number", fixes: ["fix103"], introduced: "export", how: "changed", era: "近期变更", requirement: "REQ-12", source: "实现错误" });

  edit(src("RefundService"), "amount * 2 / 100", "Math.round(amount * 0.02)");
  commit("fix104", "2026-03-08", "BUG-104 手续费少一分");
  defect("BUG-104", "退款手续费偶尔少一分", "金额不是整数时少收一分", "2026-03-07", { fix: "number", fixes: ["fix104"], introduced: "refund", how: "changed", era: "历史遗留", requirement: "REQ-3", source: "历史逻辑缺陷" });

  edit(src("PriceUtil"), "(long) (v * 100)", "Math.round(v * 100)");
  commit("fix105", "2026-03-10", "BUG-105 价格舍入");
  defect("BUG-105", "价格 19.99 显示成 19.98", "舍入不对", "2026-03-09", { fix: "number", fixes: ["fix105"], introduced: "import", how: "changed", era: "历史遗留", source: "历史逻辑缺陷" });

  edit(src("LevelRule"), "points > 1000", "points >= 1000");
  commit("fix106", "2026-03-12", "等级边界修正");
  defect("BUG-106", "1000 分的会员没有升级", "应为二级", "2026-03-11", { fix: "given", fixes: ["fix106"], introduced: "member", how: "changed", era: "近期变更", source: "无法判断" }, { commit: commits.fix106.slice(0, 10) });

  edit(src("NoticeService"), "o.id()", "o.number()");
  commit("fix107", "2026-03-15", "修复发货短信中的订单号");
  defect("BUG-107", "发货短信里的订单号不对", "短信显示的是内部编号", "2026-03-13", { fix: "guess", fixes: ["fix107"], introduced: "notice", how: "changed", era: "近期变更", source: "无法判断" }, { module: "通知", closed: "2026-03-16" });

  defect("BUG-108", "客服不知道怎么查物流", "咨询操作方法，已答复", "2026-03-14", { fix: null, fixes: [], introduced: null, era: "无法判断", source: "非本系统缺陷" }, { closed: "2026-03-14" });

  edit("src/main/resources/application.yml", "3000", "800");
  commit("timeout", "2026-03-16", "库存超时改为 800");
  edit("src/main/resources/application.yml", "800", "5000");
  commit("fix109", "2026-03-18", "BUG-109 调大库存超时");
  defect("BUG-109", "下单经常提示库存超时", "生产的超时配置太小", "2026-03-17", { fix: "number", fixes: ["fix109"], introduced: "timeout", how: "changed", era: "近期变更", source: "环境或发布" });

  clock = "2026-03-20";
  git("checkout", "-q", "-b", "bugfix/BUG-110");
  edit(src("InvoiceService"), "o.total() + o.freight()", "o.total()");
  commit("branch110", "2026-03-20", "开票金额不含运费");
  git("checkout", "-q", "main");
  clock = "2026-03-21";
  git("merge", "-q", "--no-ff", "-m", "Merge branch 'bugfix/BUG-110' into 'main'", "bugfix/BUG-110");
  commits.fix110 = git("rev-parse", "HEAD");
  defect("BUG-110", "发票金额多了运费", "运费单独开票", "2026-03-19", { fix: "number", fixes: ["fix110"], introduced: "invoice", how: "changed", era: "近期变更", requirement: "REQ-13", source: "实现错误" });

  edit("web/发货/shipping.js", "order.status === 'PAID'", "order.status === 'PAID' && !order.refunding");
  commit("fix111", "2026-03-23", "退款中的订单不能发货\n\nSee merge request mall/web!45");
  defect("BUG-111", "退款中的订单还能发货", "按钮没有变灰", "2026-03-22", { fix: "given", fixes: ["fix111"], introduced: "shipping", how: "changed", era: "近期变更", requirement: "20260108-shipping", source: "实现错误" }, { commit: "https://git.example.invalid/mall/web/-/merge_requests/45" });

  edit(src("OrderService"), "listByUserAndStatus(user, ACTIVE)", "listByUser(user, view)");
  commit("fix112", "2026-03-25", "BUG-112 售后页恢复已完成订单");
  defect("BUG-112", "售后页看不到已完成的订单", "列表改版后就没有了", "2026-03-24", { fix: "number", fixes: ["fix112"], introduced: "active", how: "changed", era: "近期变更", requirement: "REQ-14", source: "影响旧功能" }, { module: "售后" });

  edit(src("StockService"), "        int left = dao.find(sku);", "        lock.acquire(sku);\n        int left = dao.find(sku);");
  commit("fix113", "2026-03-27", "BUG-113 扣库存加锁");
  defect("BUG-113", "大促时库存变成负数", "同时下单时出现", "2026-03-26", { fix: "number", fixes: ["fix113"], introduced: "import", how: "nearby", era: "历史遗留", source: "特殊条件" }, { module: "库存" });

  edit(src("CouponService"), "return c.end().after(now);", "return !c.end().before(now);");
  commit("fix114a", "2026-03-29", "BUG-114 当天到期的券可以使用");
  edit(src("CouponService"), "return !c.end().before(now);", "return !c.endOfDay().before(now);");
  commit("fix114b", "2026-04-01", "BUG-114 当天到期的券可以使用（补）");
  defect("BUG-114", "到期当天不能用券", "应当可以用到当天结束", "2026-03-28", { fix: "number", fixes: ["fix114a", "fix114b"], introduced: "coupon", how: "changed", era: "近期变更", requirement: "REQ-11", source: "实现错误" });

  for (let i = 0; i < 25; i++) edit(src(`old/Legacy${i}`), `return ${i};`, `return ${i} + 1;`);
  commit("fix115", "2026-04-03", "BUG-115 统一编号从 1 开始");
  defect("BUG-115", "编号从 0 开始", "应从 1 开始", "2026-04-02", { fix: "number", fixes: ["fix115"], introduced: null, era: "无法判断", source: "无法判断" });

  put(src("RetryJob"), service("RetryJob", method("void run()", "dao.failed().forEach(this::retry);")));
  commit("fix116", "2026-04-05", "BUG-116 增加失败重试任务");
  defect("BUG-116", "通知失败后没有重发", "网络中断时短信丢失", "2026-04-04", { fix: "number", fixes: ["fix116"], introduced: null, era: "无法判断", source: "特殊条件" });

  // 117: a short plain number that also appears as something else.
  edit("src/main/resources/application.yml", "5000", "4117");
  commit("noise", "2026-04-06", "超时改为 117 秒的一半以内");
  edit(src("MemberService"), "dao.points(id) + n", "Math.max(0, dao.points(id) + n)");
  commit("fix117", "2026-04-08", "修复bug#117积分变成负数");
  defect("117", "积分变成负数", "退货扣积分后为负", "2026-04-06", { fix: "number", fixes: ["fix117"], introduced: "member", how: "changed", era: "近期变更", source: "特殊条件" });

  defect("BUG-118", "导出数据量大时很慢", "尚未修复", "2026-04-09", { fix: null, fixes: [], introduced: null, era: "无法判断", source: "特殊条件" }, { closed: "2026-04-09" });

  edit(src("OrderService"), "        Order order = dao.find(id);", "        Order order = dao.find(id);\n        if (order == null) throw new NotFound(id);");
  commit("fix119", "2026-04-12", "BUG-119 取消不存在的订单时报错信息不对");
  defect("BUG-119", "取消不存在的订单时提示系统错误", "应提示订单不存在", "2026-04-11", { fix: "number", fixes: ["fix119"], introduced: "fix102", how: "nearby", era: "无法判断", requirement: "REQ-10", source: "需求遗漏" });

  edit(src("ExportService"), "dao.query(q)", "dao.query(q.withTenant())");
  commit("fix120", "2026-04-15", "BUG-1200 其他编号");
  defect("BUG-120", "导出了其他门店的订单", "只有总店账号会出现", "2026-04-14", { fix: "guess", fixes: ["fix120"], introduced: "export", how: "changed", era: "近期变更", requirement: "REQ-12", source: "特殊条件" }, { module: "ExportService 导出", closed: "2026-04-16", resolution: "ExportService 查询没有带门店" });

  edit(src("InvoiceService"), "new Invoice(o.title())", "new Invoice(o.invoiceTitle())");
  commit("fix121", "2026-04-18", "BUG-121 发票抬头");
  defect("BUG-121", "发票抬头是收货人名字", "应为开票信息中的抬头，客户电话 13800138000", "2026-04-17", { fix: "number", fixes: ["fix121"], introduced: "invoice", how: "changed", era: "近期变更", requirement: "REQ-13", source: "实现错误" });

  const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csv = path.join(root, "缺陷.csv");
  fs.writeFileSync(csv, `${[["编号", "标题", "描述", "发现时间", "关闭时间", "环境", "模块", "关联提交", "关联需求", "解决说明"], ...rows].map((r) => r.map(quote).join(",")).join("\r\n")}\r\n`);
  const requirements = path.join(root, "需求.csv");
  fs.writeFileSync(requirements, ["编号,标题,正文", "REQ-3,退款手续费,按退款金额的 2% 收取手续费。", "REQ-10,订单取消,用户可以取消订单，取消后状态变为已取消。", "REQ-11,优惠券,按折扣率计算；有效期含到期当天。", "REQ-12,导出订单,导出为 Excel 文件，能直接打开。", "REQ-13,开票,金额为商品金额，抬头取开票信息。", "REQ-14,进行中的订单,订单列表只显示进行中的订单。"].join("\n"));
  return { dir, csv, requirements, commits, expected };
}
