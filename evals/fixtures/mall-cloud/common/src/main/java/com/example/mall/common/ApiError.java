package com.example.mall.common;

/** 统一的错误响应体：{"code": "...", "message": "..."}。 */
public record ApiError(String code, String message) {
}
