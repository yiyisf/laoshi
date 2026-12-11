package com.example.mall.order;

import java.math.BigDecimal;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** 商品单价（演示用，生产环境来自商品服务）。 */
@ConfigurationProperties("order")
public record OrderProperties(Map<String, BigDecimal> prices) {
}
