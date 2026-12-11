package com.example.mall.order.client;

import com.example.mall.common.RequestIdFilter;
import feign.RequestInterceptor;
import feign.RequestTemplate;
import org.springframework.stereotype.Component;

/** 调用其他服务时带上当前请求的链路标识。 */
@Component
public class RequestIdFeignInterceptor implements RequestInterceptor {

    @Override
    public void apply(RequestTemplate template) {
        String id = RequestIdFilter.current();
        if (id != null) {
            template.header(RequestIdFilter.HEADER, id);
        }
    }
}
