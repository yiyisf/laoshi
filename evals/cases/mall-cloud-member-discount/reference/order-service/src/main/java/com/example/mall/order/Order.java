package com.example.mall.order;

import java.math.BigDecimal;

public class Order {

    private Long id;
    private String sku;
    private int quantity;
    private MemberLevel memberLevel;
    /** 原价（元）= 单价 × 数量。 */
    private BigDecimal originalAmount;
    /** 订单金额（元）= 原价 × 会员折扣，四舍五入到分。 */
    private BigDecimal amount;
    private OrderStatus status;

    public Order() {
    }

    public Order(String sku, int quantity, MemberLevel memberLevel, BigDecimal originalAmount, BigDecimal amount, OrderStatus status) {
        this.sku = sku;
        this.quantity = quantity;
        this.memberLevel = memberLevel;
        this.originalAmount = originalAmount;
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

    public MemberLevel getMemberLevel() {
        return memberLevel;
    }

    public void setMemberLevel(MemberLevel memberLevel) {
        this.memberLevel = memberLevel;
    }

    public BigDecimal getOriginalAmount() {
        return originalAmount;
    }

    public void setOriginalAmount(BigDecimal originalAmount) {
        this.originalAmount = originalAmount;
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
