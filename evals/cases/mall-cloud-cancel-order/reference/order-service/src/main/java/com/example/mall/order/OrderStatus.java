package com.example.mall.order;

public enum OrderStatus {
    /** 已下单，库存已扣减。 */
    CREATED,
    /** 已取消，库存已归还。 */
    CANCELLED
}
