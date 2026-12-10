package com.example.mall.common.inventory;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

/** 库存服务接口的请求体：对某个商品的库存做数量变更。 */
public record StockRequest(@NotBlank String sku, @NotNull @Min(1) Integer quantity) {
}
