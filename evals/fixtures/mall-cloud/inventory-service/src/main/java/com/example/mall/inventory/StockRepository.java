package com.example.mall.inventory;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Repository;

/** 库存数据（内存实现）。 */
@Repository
public class StockRepository {

    private final Map<String, Integer> stock = new ConcurrentHashMap<>();

    public StockRepository(InventoryProperties properties) {
        if (properties.initialStock() != null) {
            stock.putAll(properties.initialStock());
        }
    }

    public Optional<Integer> find(String sku) {
        return Optional.ofNullable(stock.get(sku));
    }

    public void save(String sku, int available) {
        stock.put(sku, available);
    }
}
