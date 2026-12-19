package com.example.mall.order;

import java.math.BigDecimal;

/** 会员等级及其折扣率。 */
public enum MemberLevel {
    NONE("1.00"),
    SILVER("0.98"),
    GOLD("0.95"),
    PLATINUM("0.90");

    private final BigDecimal discount;

    MemberLevel(String discount) {
        this.discount = new BigDecimal(discount);
    }

    public BigDecimal discount() {
        return discount;
    }
}
