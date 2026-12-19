package com.example.mall.inventory;

import com.example.mall.common.inventory.StockRequest;
import com.example.mall.common.inventory.StockView;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/inventory")
public class InventoryController {

    private final InventoryService service;

    public InventoryController(InventoryService service) {
        this.service = service;
    }

    @GetMapping("/{sku}")
    public StockView get(@PathVariable String sku) {
        return service.get(sku);
    }

    /** 扣减库存。库存不足返回 409 INSUFFICIENT_STOCK，商品不存在返回 404 SKU_NOT_FOUND。 */
    @PostMapping("/deduct")
    public StockView deduct(@Valid @RequestBody StockRequest request) {
        return service.deduct(request.sku(), request.quantity());
    }

    /** 归还库存（取消订单时调用）。商品不存在返回 404 SKU_NOT_FOUND。 */
    @PostMapping("/restore")
    public StockView restore(@Valid @RequestBody StockRequest request) {
        return service.restore(request.sku(), request.quantity());
    }
}
