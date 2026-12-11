package com.example.mall.order;

import java.math.BigDecimal;

public class Order {

    private Long id;
    private String sku;
    private int quantity;
    /** 订单金额（元）= 单价 × 数量。 */
    private BigDecimal amount;
    private OrderStatus status;

    public Order() {
    }

    public Order(String sku, int quantity, BigDecimal amount, OrderStatus status) {
        this.sku = sku;
        this.quantity = quantity;
        this.amount = amount;
        this.status = status;
    }

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public String getSku() {
        return sku;
    }

    public void setSku(String sku) {
        this.sku = sku;
    }

    public int getQuantity() {
        return quantity;
    }

    public void setQuantity(int quantity) {
        this.quantity = quantity;
    }

    public BigDecimal getAmount() {
        return amount;
    }

    public void setAmount(BigDecimal amount) {
        this.amount = amount;
    }

    public OrderStatus getStatus() {
        return status;
    }

    public void setStatus(OrderStatus status) {
        this.status = status;
    }
}
