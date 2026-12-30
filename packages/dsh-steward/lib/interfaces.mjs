// What a repository offers over HTTP, read from OpenAPI files or from Spring code, and whether a
// change to it breaks those who already use it. Reading code by its text has limits: whatever cannot
// be told is reported as unknown, never as compatible.
import { parseYaml } from "./yaml.mjs";

const VERBS = ["Get", "Post", "Put", "Delete", "Patch"];
/** Removes comments, leaving strings as they are. */
const bare = (s) => s.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === "/" ? " " : m));

/** Index just past the bracket that closes the one at `i`; strings are skipped. */
function closing(s, i) {
  const pair = { "(": ")", "{": "}", "<": ">", "[": "]" };
  const open = s[i], close = pair[open];
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === '"' || s[k] === "'") {
      const q = s[k];
      for (k++; k < s.length && s[k] !== q; k++) if (s[k] === "\\") k++;
    } else if (s[k] === open) depth++;
    else if (s[k] === close && --depth === 0) return k + 1;
  }
  return s.length;
}
function split(s) {
  const out = [];
  let from = 0;
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '"') for (k++; k < s.length && s[k] !== '"'; k++) s[k] === "\\" && k++;
    else if ("(<{[".includes(s[k])) k = closing(s, k) - 1;
    else if (s[k] === ",") (out.push(s.slice(from, k)), (from = k + 1));
  }
  out.push(s.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}
/** The annotations a piece of code starts with: { name: arguments }, and what follows them. */
function annotations(s) {
  const found = {};
  let rest = s.trim();
  for (let m; (m = /^@([\w.]+)\s*/.exec(rest)) && m[1] !== "interface"; ) {
    let end = m[0].length;
    let args = "";
    if (rest[end] === "(") {
      const to = closing(rest, end);
      args = rest.slice(end + 1, to - 1).trim();
      end = to;
    }
    found[m[1].split(".").at(-1)] = args;
    rest = rest.slice(end).trim();
  }
  return { found, rest };
}
/** An annotation's argument: { known, values }. A constant instead of a literal is not known. */
function argument(args, ...names) {
  if (!args) return { known: true, values: [] };
  for (const part of split(args)) {
    const named = /^(\w+)\s*=(?!=)\s*([\s\S]*)$/.exec(part);
    if (named ? !names.includes(named[1]) : !names.includes("value")) continue;
    const v = (named ? named[2] : part).trim();
    const items = split(v.startsWith("{") ? v.slice(1, -1) : v);
    const values = items.map((x) => /^"((?:\\.|[^"\\])*)"$/.exec(x)?.[1] ?? (/^(?:true|false)$/.test(x) ? x : null));
    return { known: values.every((x) => x !== null), values };
  }
  return { known: true, values: [] };
}
const join = (...parts) => `/${parts.flatMap((p) => p.split("/")).filter(Boolean).join("/")}`.replace(/\{(\w+):[^}]*\}/g, "{$1}");
const empty = () => ({ endpoints: new Map(), clients: [], types: new Map(), unknown: [] });

/** Fields that JSON shows: { name: { type, required } }. */
function fieldsOf(body) {
  const fields = {};
  for (let i = 0; i < body.length; ) {
    let to = i;
    for (; to < body.length && body[to] !== ";" && body[to] !== "{"; to++) {
      if (body[to] === "(") to = closing(body, to) - 1; // an annotation's arguments may hold braces
      else if (body[to] === '"') for (to++; to < body.length && body[to] !== '"'; to++) body[to] === "\\" && to++;
    }
    if (to >= body.length) break;
    const { found, rest } = annotations(body.slice(i, to));
    const f = /^((?:(?:private|protected|public|final|volatile)\s+)*)([\w.]+(?:\s*<[\s\S]*>)?(?:\[\])*)\s+(\w+)\s*(=[\s\S]*)?$/.exec(rest);
    if (f && !/\bstatic\b|\btransient\b/.test(rest.split("=")[0]) && !("JsonIgnore" in found) && !["return", "package", "import"].includes(f[2])) {
      const named = argument(found.JsonProperty, "value").values[0];
      fields[named ?? f[3]] = { type: f[2].replace(/\s+/g, ""), required: ["NotNull", "NotBlank", "NotEmpty"].some((a) => a in found) };
    }
    if (body[to] === "{") {
      to = closing(body, to);
      if (body[to] === ";") to++;
      i = to;
    } else i = to + 1;
  }
  return fields;
}

export function fromJava(files) {
  const out = empty();
  for (const [file, source] of files) {
    const s = bare(source);
    const decl = /\b(class|interface|record|enum)\s+(\w+)/g;
    for (let m; (m = decl.exec(s)); ) {
      // Everything since the last statement or block belongs to this declaration.
      let from = m.index;
      for (let depth = 0; from > 0; from--) {
        const c = s[from - 1];
        if (c === ")") depth++;
        else if (c === "(") depth--;
        else if (!depth && (c === ";" || c === "}" || c === "{")) break;
      }
      const { found, rest } = annotations(s.slice(from, m.index));
      if (/[^\w\s-]/.test(rest)) continue; // the word stood in some expression
      const open = s.indexOf("{", m.index + m[0].length);
      if (open < 0) continue;
      const body = s.slice(open + 1, closing(s, open) - 1);
      const [, kind, name] = m;
      const at = `${file} ${name}`;
      if (kind === "record") {
        const paren = s.indexOf("(", m.index);
        const fields = {};
        for (const p of split(s.slice(paren + 1, closing(s, paren) - 1))) {
          const a = annotations(p);
          const [, type, id] = /^([\s\S]+?)\s+(\w+)$/.exec(a.rest) ?? [];
          if (id) fields[argument(a.found.JsonProperty, "value").values[0] ?? id] = { type: type.replace(/\s+/g, ""), required: ["NotNull", "NotBlank", "NotEmpty"].some((x) => x in a.found) };
        }
        out.types.set(name, { fields });
        continue;
      }
      if (kind === "enum") {
        out.types.set(name, { values: split(body.split(";")[0]).map((v) => annotations(v).rest.match(/^\w+/)?.[0]).filter(Boolean) });
        continue;
      }
      const head = s.slice(m.index, open);
      const serves = "RestController" in found || "Controller" in found;
      const feign = "FeignClient" in found;
      if (!serves && !feign) {
        if (kind === "class") out.types.set(name, { fields: fieldsOf(body), extends: /\bextends\s+(\w+)/.exec(head)?.[1] ?? null });
        continue;
      }
      if (serves && /\bimplements\b|\bextends\b/.test(head)) out.unknown.push(`${at} 的部分接口可能写在父类或接口里`);
      const prefix = feign ? argument(found.FeignClient, "path") : argument(found.RequestMapping, "value", "path");
      const service = feign ? argument(found.FeignClient, "name", "value") : null;
      if (!prefix.known || (service && !service.known)) {
        out.unknown.push(`${at} 的路径不是直接写出来的`);
        continue;
      }
      const outer = feign ? argument(found.RequestMapping, "value", "path").values[0] ?? "" : "";
      const mapping = /@(Get|Post|Put|Delete|Patch|Request)Mapping\b/g;
      for (let k; (k = mapping.exec(body)); ) {
        // Back to the first annotation of the method, forward past the last one.
        const { found: on, rest: method } = annotations(body.slice(k.index));
        const args = on[`${k[1]}Mapping`];
        const where = argument(args, "value", "path");
        const paren = method.indexOf("(");
        const signature = /^((?:(?:public|protected|private|final|default)\s+)*)([\s\S]+?)\s+(\w+)\s*$/.exec(method.slice(0, paren));
        if (!where.known || !signature) {
          out.unknown.push(`${at} 有接口的路径不是直接写出来的`);
          continue;
        }
        const verbs = k[1] === "Request" ? [...(args?.matchAll(/RequestMethod\.(\w+)/g) ?? [])].map((x) => x[1]) : [k[1].toUpperCase()];
        const params = {};
        let request = null;
        for (const p of split(method.slice(paren + 1, closing(method, paren) - 1))) {
          const a = annotations(p);
          const [, type, id] = /^(?:final\s+)?([\s\S]+?)\s+(\w+)$/.exec(a.rest) ?? [];
          if (!id) continue;
          if ("RequestBody" in a.found) request = type.replace(/\s+/g, "");
          for (const [n, loc] of [["RequestParam", "query"], ["RequestHeader", "header"]]) {
            if (!(n in a.found)) continue;
            const named = argument(a.found[n], "value", "name");
            if (!named.known) out.unknown.push(`${at}.${signature[3]} 的参数 ${id} 的名字不是直接写出来的`);
            const optional = argument(a.found[n], "required").values[0] === "false" || /\bdefaultValue\s*=/.test(a.found[n]) || /^Optional</.test(type);
            params[`${loc}:${named.values[0] ?? id}`] = { type: type.replace(/\s+/g, ""), required: !optional };
          }
        }
        const endpoint = { params, request, response: signature[2].replace(/\s+/g, ""), at: `${file} ${name}.${signature[3]}` };
        for (const verb of verbs.length ? verbs : ["ANY"]) for (const p of prefix.values.length ? prefix.values : [""]) for (const w of where.values.length ? where.values : [""]) {
          const path = join(p, outer, w);
          if (feign) out.clients.push({ service: service.values[0] ?? name, verb, path, ...endpoint });
          else out.endpoints.set(`${verb} ${path}`, { verb, path, ...endpoint });
        }
      }
    }
  }
  return out;
}

export function fromOpenApi(files) {
  const out = empty();
  for (const [file, source] of files) {
    let doc;
    try {
      doc = file.endsWith(".json") ? JSON.parse(source) : parseYaml(source);
    } catch (e) {
      out.unknown.push(`${file} 读不出来：${String(e.message).slice(0, 120)}`);
      continue;
    }
    if (!doc?.paths) continue;
    const deref = (o) => (o?.$ref ? o.$ref.replace(/^#\//, "").split("/").reduce((x, k) => x?.[k.replace(/~1/g, "/")], doc) : o);
    const typeOf = (schema, name) => {
      if (!schema) return null;
      if (schema.$ref) return define(schema.$ref.split("/").at(-1), deref(schema));
      if (schema.type === "array") return `List<${typeOf(schema.items, `${name}项`) ?? "?"}>`;
      if (schema.properties || schema.allOf || schema.enum) return define(name, schema);
      if (schema.oneOf || schema.anyOf) return (out.unknown.push(`${file} ${name} 有多种形式`), "?");
      return [schema.type, schema.format].filter(Boolean).join(":") || "?";
    };
    const define = (name, schema) => {
      if (out.types.has(name)) return name;
      if (schema?.enum) return (out.types.set(name, { values: schema.enum.map(String) }), name);
      const type = { fields: {} };
      out.types.set(name, type);
      for (const part of [schema, ...(schema?.allOf ?? []).map(deref)]) for (const [k, v] of Object.entries(part?.properties ?? {})) type.fields[k] = { type: typeOf(v, `${name}.${k}`), required: Boolean(part.required?.includes(k)) };
      return name;
    };
    const json = (content) => content && (content["application/json"] ?? content["*/*"] ?? Object.values(content)[0])?.schema;
    for (const [path, item] of Object.entries(doc.paths)) for (const verb of VERBS.map((v) => v.toLowerCase())) {
      const op = item?.[verb];
      if (!op) continue;
      const key = `${verb.toUpperCase()} ${join(doc.basePath ?? "", path)}`;
      const params = {};
      let request = json(deref(op.requestBody)?.content);
      for (const p of [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref)) {
        if (p?.in === "body") request = p.schema;
        else if (p?.in === "query" || p?.in === "header") params[`${p.in}:${p.name}`] = { type: typeOf(p.schema ?? p, `${key} ${p.name}`), required: Boolean(p.required) };
      }
      const ok = deref(Object.entries(op.responses ?? {}).find(([c]) => /^2/.test(c))?.[1]);
      out.endpoints.set(key, { verb: verb.toUpperCase(), path: key.split(" ")[1], params, request: typeOf(request, `${key} 请求`), response: typeOf(json(ok?.content) ?? ok?.schema, `${key} 返回`), at: file });
    }
  }
  return out;
}

const shape = (path) => path.replace(/\{[^}]+\}/g, "{}");
const names = (type) => [...new Set(type?.match(/[^\s<>,[\]?]+/g) ?? [])];
const PLAIN = new Set(["void", "Void", "String", "string", "Integer", "int", "Long", "long", "Boolean", "boolean", "Double", "double", "Float", "float", "Short", "short", "Byte", "byte", "char", "BigDecimal", "BigInteger", "Date", "LocalDate", "LocalDateTime", "LocalTime", "Instant", "UUID", "Object", "List", "Set", "Map", "Collection", "Optional", "ResponseEntity", "integer", "number", "object", "file"]);
/** The same JSON, written with another Java type. */
const same = (a, b) => {
  const norm = (t) => String(t).replace(/\b(int|Integer|long|Long|short|Short)\b/g, "整数").replace(/\b(double|Double|float|Float|BigDecimal)\b/g, "小数").replace(/\bBoolean\b/g, "boolean").replace(/\b(Set|Collection|ArrayList)</g, "List<").replace(/^(?:ResponseEntity|Optional)<([\s\S]*)>$/, "$1");
  return norm(a) === norm(b);
};

/**
 * What changed between two readings of the same repository, as those who already call it feel it:
 * `breaks` stops working for them, `unknown` could, `adds` does not touch them.
 */
export function compare(before, after) {
  const out = { breaks: [], unknown: [], adds: [] };
  const byShape = (s) => new Map([...s.endpoints.values()].map((e) => [`${e.verb} ${shape(e.path)}`, e]));
  const [was, now] = [byShape(before), byShape(after)];
  const unclear = after.unknown.filter((u) => !before.unknown.includes(u));
  const seen = new Set();
  const types = (typeName, incoming, trail) => {
    for (const n of names(typeName)) {
      if (PLAIN.has(n) || seen.has(`${incoming}${n}`)) continue;
      seen.add(`${incoming}${n}`);
      const a = before.types.get(n), b = after.types.get(n);
      if (!a && !b) {
        if (/^[A-Z]\w+$/.test(n) && n.length > 1) out.unknown.push(`${trail}：类型 ${n} 不在这个仓库里，没有比较它的字段`);
        continue;
      }
      if (!a || !b) continue; // its use changed, and that is reported where it is used
      if (a.values && b.values) {
        const gone = a.values.filter((v) => !b.values.includes(v)), more = b.values.filter((v) => !a.values.includes(v));
        if (gone.length) (incoming ? out.breaks : out.unknown).push(`${n} 去掉了取值 ${gone.join("、")}`);
        if (more.length) (incoming ? out.adds : out.unknown).push(`${n} 增加了取值 ${more.join("、")}${incoming ? "" : "，使用方不一定认识"}`);
        continue;
      }
      if ((a.extends ?? null) !== (b.extends ?? null)) out.unknown.push(`${n} 换了父类`);
      if (b.extends) types(b.extends, incoming, trail);
      for (const [f, x] of Object.entries(a.fields ?? {})) {
        const y = b.fields?.[f];
        if (!y) (incoming ? out.unknown : out.breaks).push(`${trail}：${n} 去掉了字段 ${f}${incoming ? "，使用方传来的值会被忽略或拒绝" : ""}`);
        else if (!same(x.type, y.type)) out.breaks.push(`${trail}：${n}.${f} 的类型从 ${x.type} 变成 ${y.type}`);
        else if (incoming && y.required && !x.required) out.breaks.push(`${trail}：${n}.${f} 变成必填`);
        if (y) types(y.type, incoming, trail);
      }
      for (const [f, y] of Object.entries(b.fields ?? {})) if (!a.fields?.[f]) (incoming && y.required ? out.breaks : out.adds).push(`${trail}：${n} 增加了${incoming && y.required ? "必填" : ""}字段 ${f}`);
    }
  };
  for (const [key, a] of was) {
    const b = now.get(key) ?? now.get(`ANY ${shape(a.path)}`);
    const name = `${a.verb} ${a.path}`;
    if (!b) {
      if (unclear.length) out.unknown.push(`找不到 ${name} 了，但有些接口认不出来，不能确定是不是去掉了`);
      else out.breaks.push(`去掉了接口 ${name}`);
      continue;
    }
    for (const [p, x] of Object.entries(a.params)) {
      const y = b.params[p], label = p.split(":")[1];
      if (!y) out.unknown.push(`${name}：去掉了参数 ${label}，使用方传的值不再起作用`);
      else if (!same(x.type, y.type)) out.breaks.push(`${name}：参数 ${label} 的类型从 ${x.type} 变成 ${y.type}`);
      else if (y.required && !x.required) out.breaks.push(`${name}：参数 ${label} 变成必填`);
    }
    for (const [p, y] of Object.entries(b.params)) if (!a.params[p]) (y.required ? out.breaks : out.adds).push(`${name}：增加了${y.required ? "必填" : "可选"}参数 ${p.split(":")[1]}`);
    for (const [side, incoming, word] of [["request", true, "请求内容"], ["response", false, "返回内容"]]) {
      if (!a[side] && !b[side]) continue;
      if (!a[side]) out[incoming ? "breaks" : "adds"].push(`${name}：增加了${word}`);
      else if (!b[side] || !same(a[side], b[side])) (names(a[side]).concat(names(b[side])).every((n) => PLAIN.has(n)) || !b[side] ? out.breaks : out.unknown).push(`${name}：${word}的类型从 ${a[side]} 变成 ${b[side] ?? "无"}`);
      if (a[side] && b[side]) types(b[side], incoming, name);
    }
  }
  for (const [key, b] of now) if (!was.has(key)) out.adds.push(`增加了接口 ${b.verb} ${b.path}`);
  out.unknown.push(...unclear);
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k])];
  return out;
}

/** Calls one repository makes that the other, as it is now, does not answer as called. */
export function unanswered(consumer, provider, isProvider) {
  const at = new Map([...provider.endpoints.values()].map((e) => [`${e.verb} ${shape(e.path)}`, e]));
  const out = [];
  for (const c of consumer.clients.filter((x) => isProvider(x.service))) {
    const e = at.get(`${c.verb} ${shape(c.path)}`) ?? at.get(`ANY ${shape(c.path)}`);
    if (!e) {
      if (!provider.unknown.length) out.push(`${c.at} 调用 ${c.verb} ${c.path}，对方没有这个接口`);
      continue;
    }
    for (const [p, y] of Object.entries(e.params)) if (y.required && !c.params[p]) out.push(`${c.at} 调用 ${c.verb} ${c.path} 时没有传必填参数 ${p.split(":")[1]}`);
  }
  return out;
}

export const INTERFACE_FILES = /(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$/i;
/** Types a repository uses from another one of the same change, such as a shared library. */
export const withTypes = (surface, others) => ({ ...surface, types: new Map([...others.flatMap((o) => [...o.types]), ...surface.types]) });
/** Interface files say more than code does; where there are any, they are what is compared. */
export function read(files) {
  const specs = files.filter(([f]) => INTERFACE_FILES.test(f));
  const java = fromJava(files.filter(([f]) => f.endsWith(".java") && !/(^|\/)src\/test\//.test(f)));
  const api = specs.length ? fromOpenApi(specs) : null;
  return api?.endpoints.size ? { ...api, clients: java.clients, source: "接口文件" } : { ...java, source: "代码" };
}
