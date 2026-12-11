package com.example.mall.common.inventory;

/** 库存服务接口的响应体：某个商品当前的可用库存。 */
public record StockView(String sku, int available) {
}
