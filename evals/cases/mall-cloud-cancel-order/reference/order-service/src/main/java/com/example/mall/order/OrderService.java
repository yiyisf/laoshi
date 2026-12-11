package com.example.mall.order;

import com.example.mall.common.BusinessException;
import com.example.mall.common.inventory.StockRequest;
import com.example.mall.order.client.InventoryClient;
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
        inventoryClient.deduct(new StockRequest(request.sku(), request.quantity()));
        BigDecimal amount = price.multiply(BigDecimal.valueOf(request.quantity()));
        return repository.save(new Order(request.sku(), request.quantity(), amount, OrderStatus.CREATED));
    }

    /** 取消订单：先归还库存，成功后才改状态；归还失败时订单保持原状态。 */
    public synchronized Order cancel(long id) {
        Order order = get(id);
        if (order.getStatus() == OrderStatus.CANCELLED) {
            throw new BusinessException(HttpStatus.CONFLICT, "ORDER_ALREADY_CANCELLED", "订单已取消：" + id);
        }
        try {
            inventoryClient.restore(new StockRequest(order.getSku(), order.getQuantity()));
        } catch (FeignException e) {
            throw new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, "INVENTORY_UNAVAILABLE", "库存服务暂不可用，请稍后再试");
        }
        order.setStatus(OrderStatus.CANCELLED);
        return repository.save(order);
    }

    public Order get(long id) {
        return repository.findById(id)
                .orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "ORDER_NOT_FOUND", "订单不存在：" + id));
    }

    public List<Order> list() {
        return repository.findAll();
    }
}
