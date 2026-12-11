package com.example.mall.order.client;

import com.example.mall.common.ApiError;
import com.example.mall.common.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;
import feign.FeignException;
import org.springframework.http.HttpStatus;

/** 把调用库存服务的失败翻译成订单服务的业务错误。 */
public final class InventoryErrors {

    private static final ObjectMapper JSON = new ObjectMapper();

    private InventoryErrors() {
    }

    /** 4xx 且响应体是 ApiError：原样透传；其余（不可达、超时、5xx、响应体无法识别）：503。 */
    public static BusinessException translate(FeignException e) {
        HttpStatus status = HttpStatus.resolve(e.status());
        if (status != null && status.is4xxClientError()) {
            try {
                ApiError error = JSON.readValue(e.contentUTF8(), ApiError.class);
                if (error.code() != null && error.message() != null) {
                    return new BusinessException(status, error.code(), error.message());
                }
            } catch (Exception ignored) {
                // 响应体不是 ApiError：按库存服务不可用处理
            }
        }
        return new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, "INVENTORY_UNAVAILABLE", "库存服务暂不可用，请稍后再试");
    }
}
