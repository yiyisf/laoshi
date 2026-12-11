# mall-cloud

商城的两个微服务（Spring Boot 3.3 + Spring Cloud 2023.0，Java 17，Maven 多模块）：

| 模块 | 端口 | 说明 |
| --- | --- | --- |
| `common` | - | 各服务共用：统一错误响应 `ApiError`、`BusinessException`、`GlobalExceptionHandler`；服务间接口的数据结构（`common.inventory`） |
| `inventory-service` | 8082 | 库存服务：`GET /inventory/{sku}` 查询，`POST /inventory/deduct` 扣减 |
| `order-service` | 8081 | 订单服务：`POST /orders` 下单（经 OpenFeign 调用库存服务扣减库存），`GET /orders`、`GET /orders/{id}` 查询 |

数据都在内存里，重启即清空。生产环境服务经注册中心（Nacos）互相发现；这里为了能单独运行，订单服务直接用配置 `inventory.url` 访问库存服务。

## 约定

- 错误一律返回 `{"code": "错误码", "message": "中文说明"}`，由 `common` 中的 `GlobalExceptionHandler` 统一处理；业务错误抛 `BusinessException(状态, 错误码, 说明)`
- 金额用 `BigDecimal`，单位元
- 服务之间的接口数据结构放在 `common`，两边共用

## 命令

```bash
mvn -B test                                  # 全部测试（需要 JDK 17、Maven 3.9）
mvn -B test -pl order-service -am            # 只测订单服务
mvn -B spring-boot:run -pl inventory-service # 启动库存服务（另开终端启动 order-service）
```

内网环境：依赖从 `~/.m2/settings.xml` 中配置的私服下载；完全离线时先在能访问私服的机器上执行一次 `mvn -B dependency:go-offline test`，之后加 `-o` 运行。

手工验证：

```bash
curl -s localhost:8081/orders -H 'Content-Type: application/json' -d '{"sku":"SKU-1","quantity":2}'
curl -s localhost:8082/inventory/SKU-1
```
