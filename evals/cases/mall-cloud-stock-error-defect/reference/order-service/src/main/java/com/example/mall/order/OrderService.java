package com.example.mall.order;

import com.example.mall.common.BusinessException;
import com.example.mall.common.inventory.StockRequest;
import com.example.mall.order.client.InventoryClient;
import com.example.mall.order.client.InventoryErrors;
import feign.FeignException;
import java.math.BigDecimal;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class OrderService {

    private final OrderRepository repository;
    private final InventoryClient inventoryClient;
    private final OrderProperties properties;

    public OrderService(OrderRepository repository, InventoryClient inventoryClient, OrderProperties properties) {
        this.repository = repository;
        this.inventoryClient = inventoryClient;
        this.properties = properties;
    }

    /** 下单：先向库存服务扣减库存，成功后保存订单。 */
    public Order create(CreateOrderRequest request) {
        BigDecimal price = properties.prices() == null ? null : properties.prices().get(request.sku());
        if (price == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, "SKU_NOT_FOUND", "商品不存在：" + request.sku());
        }
        try {
            inventoryClient.deduct(new StockRequest(request.sku(), request.quantity()));
        } catch (FeignException e) {
            throw InventoryErrors.translate(e);
        }
        BigDecimal amount = price.multiply(BigDecimal.valueOf(request.quantity()));
        return repository.save(new Order(request.sku(), request.quantity(), amount, OrderStatus.CREATED));
    }

    public Order get(long id) {
        return repository.findById(id)
                .orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "ORDER_NOT_FOUND", "订单不存在：" + id));
    }

    public List<Order> list() {
        return repository.findAll();
    }
}
