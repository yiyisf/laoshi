package com.example.mall.inventory;

import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** 启动时的初始库存（演示用，生产环境来自数据库）。 */
@ConfigurationProperties("inventory")
public record InventoryProperties(Map<String, Integer> initialStock) {
}
