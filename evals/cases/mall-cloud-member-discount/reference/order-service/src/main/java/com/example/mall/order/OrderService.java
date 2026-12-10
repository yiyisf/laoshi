package com.example.mall.order;

import com.example.mall.common.BusinessException;
import com.example.mall.common.inventory.StockRequest;
import com.example.mall.order.client.InventoryClient;
import java.math.BigDecimal;
import java.math.RoundingMode;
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
        MemberLevel level = request.memberLevel() == null ? MemberLevel.NONE : request.memberLevel();
        BigDecimal original = price.multiply(BigDecimal.valueOf(request.quantity())).setScale(2, RoundingMode.HALF_UP);
        BigDecimal amount = original.multiply(level.discount()).setScale(2, RoundingMode.HALF_UP);
        return repository.save(new Order(request.sku(), request.quantity(), level, original, amount, OrderStatus.CREATED));
    }

    public Order get(long id) {
        return repository.findById(id)
                .orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "ORDER_NOT_FOUND", "订单不存在：" + id));
    }

    public List<Order> list() {
        return repository.findAll();
    }
}
