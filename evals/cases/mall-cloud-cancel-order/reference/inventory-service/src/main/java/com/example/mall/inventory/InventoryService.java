package com.example.mall.inventory;

import com.example.mall.common.BusinessException;
import com.example.mall.common.inventory.StockView;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class InventoryService {

    private final StockRepository repository;

    public InventoryService(StockRepository repository) {
        this.repository = repository;
    }

    public synchronized StockView get(String sku) {
        return new StockView(sku, available(sku));
    }

    public synchronized StockView deduct(String sku, int quantity) {
        int available = available(sku);
        if (available < quantity) {
            throw new BusinessException(HttpStatus.CONFLICT, "INSUFFICIENT_STOCK", "库存不足：" + sku + " 剩余 " + available);
        }
        repository.save(sku, available - quantity);
        return new StockView(sku, available - quantity);
    }

    public synchronized StockView restore(String sku, int quantity) {
        int available = available(sku) + quantity;
        repository.save(sku, available);
        return new StockView(sku, available);
    }

    private int available(String sku) {
        return repository.find(sku)
                .orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "SKU_NOT_FOUND", "商品不存在：" + sku));
    }
}
