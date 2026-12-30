// Reading interfaces from code and interface files, and telling what a change does to their users.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, fromJava, read, unanswered, withTypes } from "../lib/interfaces.mjs";
import { parseYaml } from "../lib/yaml.mjs";

const controller = (methods, extra = "") => [["src/main/java/Stock.java", `package a; import x.Y;
/** 旧接口：@GetMapping("/not-this") */
@RestController
@RequestMapping(value = "/stock", produces = "application/json")
public class StockController {
  private final StockService service; // class Fake {
  public StockController(StockService service) { this.service = service; }
${methods}
}
${extra}`]];
const GET = '@GetMapping("/{sku}") public ResponseEntity<StockVO> get(@PathVariable("sku") String sku, @RequestParam(required = false) String unit) { return null; }';
const VO = 'class StockVO { private static final long serialVersionUID = 1L; private String sku; @JsonProperty("count") private Integer amount = 0; private List<Batch> batches = new ArrayList<>(); public String getSku() { return sku; } }\nrecord Batch(String no, int left) {}';
const diff = (a, b) => compare(read(a), read(b));

test("Spring code: paths, parameters and the fields JSON shows", () => {
  const s = fromJava(controller(GET, VO));
  assert.deepEqual([...s.endpoints.keys()], ["GET /stock/{sku}"]);
  const e = s.endpoints.get("GET /stock/{sku}");
  assert.deepEqual([e.params, e.response], [{ "query:unit": { type: "String", required: false } }, "ResponseEntity<StockVO>"]);
  assert.deepEqual(Object.keys(s.types.get("StockVO").fields), ["sku", "count", "batches"]);
  assert.deepEqual(s.unknown, []);
});

test("what stops working for a caller is named; what does not is not", () => {
  const same = diff(controller(GET, VO), controller(GET.replaceAll("sku", "id").replace("ResponseEntity<StockVO>", "StockVO"), VO.replace("Integer amount", "long amount")));
  assert.deepEqual([same.breaks, same.unknown], [[], []]);
  const add = diff(controller(GET, VO), controller(GET.replace("String unit", 'String unit, @RequestParam(name = "wh", defaultValue = "all") String w'), VO.replace("private String sku;", "private String sku; private String name;")));
  assert.deepEqual(add.breaks, []);
  assert.equal(add.adds.length, 2);
  const bad = diff(controller(GET, VO), controller(GET.replace("(required = false) ", " "), VO.replace("private String sku;", "").replace("int left", "String left")));
  assert.deepEqual(bad.breaks, ["GET /stock/{sku}：参数 unit 变成必填", "GET /stock/{sku}：StockVO 去掉了字段 sku", "GET /stock/{sku}：Batch.left 的类型从 int 变成 String"]);
  assert.deepEqual(diff(controller(GET, VO), controller("", VO)).breaks, ["去掉了接口 GET /stock/{sku}"]);
});

test("a request body is judged from the other side: a new required field breaks, a new optional one does not", () => {
  const post = "@PostMapping public void add(@RequestBody @Valid AddReq req) {}";
  const r = diff(controller(post, "class AddReq { String sku; }"), controller(post, "class AddReq { String sku; @NotBlank(message = \"a, {b}\") String warehouse; String memo; }"));
  assert.deepEqual(r.breaks, ["POST /stock：AddReq 增加了必填字段 warehouse"]);
  assert.equal(r.adds.length, 1);
});

test("what cannot be told is unknown, not compatible", () => {
  const constant = diff(controller(GET, VO), controller("@GetMapping(Paths.STOCK) public StockVO get() { return null; }", VO));
  assert.deepEqual(constant.breaks, []);
  assert.match(constant.unknown.join(), /不能确定是不是去掉了/);
  assert.match(diff(controller(GET), controller(GET)).unknown.join(), /StockVO 不在这个仓库里/);
});

test("a type from a shared library is compared where it is used", () => {
  const [before, after] = [VO, VO.replace("private String sku;", "")].map((vo) => withTypes(read(controller(GET)), [read([["common/StockVO.java", vo]])]));
  const r = compare(before, after);
  assert.deepEqual([r.breaks, r.unknown], [["GET /stock/{sku}：StockVO 去掉了字段 sku"], []]);
});

test("Feign calls are matched with what the provider answers now", () => {
  const client = read([["C.java", '@FeignClient(name = "stock", path = "/stock")\npublic interface StockClient { @GetMapping("/{id}") StockVO get(@PathVariable("id") String id); @DeleteMapping("/{id}") void drop(@PathVariable("id") String id); }']]);
  const provider = read(controller(GET.replace("(required = false) ", " "), VO));
  const out = unanswered(client, provider, (n) => n === "stock");
  assert.equal(out.length, 2);
  assert.match(out.join("\n"), /必填参数 unit[\s\S]*DELETE \/stock\/\{id\}，对方没有这个接口/);
  assert.deepEqual(unanswered(client, provider, () => false), []);
});

const YAML = `openapi: "3.0.1"   # 版本
info: {title: 库存, version: '1.0'}
paths:
  /stock/{sku}:
    get:
      summary: >-
        查询库存: 按商品
        和仓库
      parameters:
      - name: sku
        in: path
        required: true
        schema: {type: string}
      - $ref: '#/components/parameters/Unit'
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Stock"
components:
  parameters:
    Unit: {name: unit, in: query, required: false, schema: {type: string}}
  schemas:
    Stock:
      type: object
      required: [sku]
      properties:
        sku: {type: string}
        tags:
          type: array
          items:
            type: string
            enum: [hot, "new"]
`;
test("interface files are read in place of the code", () => {
  const files = (y) => [["docs/openapi.yaml", y], ...controller(GET, VO)];
  assert.equal(read(files(YAML)).source, "接口文件");
  const r = diff(files(YAML), files(YAML.replace("        sku: {type: string}\n", "").replace("in: query, required: false", "in: query, required: true").replace('[hot, "new"]', "[hot]")));
  assert.deepEqual(r.breaks, ["GET /stock/{sku}：参数 unit 变成必填", "GET /stock/{sku}：Stock 去掉了字段 sku"]);
  assert.match(r.unknown.join(), /去掉了取值 new/);
});

test("YAML is read right or refused", () => {
  assert.deepEqual(parseYaml("a:\n- b: 1\n  c: |\n    x: y\n    # z\n- - no\nd: 'it''s'\ne: http://x/#y # note\nf:\n  long text\n  goes on\n"), { a: [{ b: 1, c: "x: y\n# z\n" }, ["no"]], d: "it's", e: "http://x/#y", f: "long text goes on" });
  for (const bad of ["a: &x 1", "a: *x", "a: !t 1", "a: 1\n---\nb: 2", "a: 1\n   b: 2", "a: [1,\n 2]", "a:\n\tb: 1"]) assert.throws(() => parseYaml(bad), undefined, bad);
});
