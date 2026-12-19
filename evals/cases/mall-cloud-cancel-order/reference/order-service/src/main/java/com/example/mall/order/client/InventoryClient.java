package com.example.mall.order.client;

import com.example.mall.common.inventory.StockRequest;
import com.example.mall.common.inventory.StockView;
import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;

/** 调用库存服务。地址取配置 inventory.url（生产环境经注册中心按服务名发现，这里为了能单独运行直接配地址）。 */
@FeignClient(name = "inventory-service", url = "${inventory.url}")
public interface InventoryClient {

    @PostMapping("/inventory/deduct")
    StockView deduct(@RequestBody StockRequest request);

    @PostMapping("/inventory/restore")
    StockView restore(@RequestBody StockRequest request);
}
