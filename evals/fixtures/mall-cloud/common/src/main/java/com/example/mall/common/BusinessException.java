package com.example.mall.common;

import org.springframework.http.HttpStatus;

/** 业务错误：带 HTTP 状态和错误码，由 {@link GlobalExceptionHandler} 转成统一的错误响应。 */
public class BusinessException extends RuntimeException {

    private final HttpStatus status;
    private final String code;

    public BusinessException(HttpStatus status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public HttpStatus getStatus() {
        return status;
    }

    public String getCode() {
        return code;
    }
}
