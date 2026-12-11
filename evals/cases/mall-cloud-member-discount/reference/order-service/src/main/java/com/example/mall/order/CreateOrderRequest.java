package com.example.mall.order;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

/** memberLevel 可选，不传时按 NONE。 */
public record CreateOrderRequest(@NotBlank String sku, @NotNull @Min(1) Integer quantity, MemberLevel memberLevel) {
}
