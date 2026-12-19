package com.example.mall.order.evalhidden;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class HiddenStockErrorTest {

    static final InventoryStub STUB = InventoryStub.start();

    @DynamicPropertySource
    static void inventory(DynamicPropertyRegistry registry) {
        registry.add("inventory.url", STUB::url);
    }

    @Autowired
    MockMvc mvc;

    @BeforeEach
    void reset() {
        STUB.reset();
    }

    private ResultActions order(String sku, int quantity) throws Exception {
        return mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                .content("{\"sku\":\"" + sku + "\",\"quantity\":" + quantity + "}"));
    }

    @Test
    void AC_1_1_insufficientStockIsPassedThrough() throws Exception {
        STUB.reply("/inventory/deduct", 409, "{\"code\":\"INSUFFICIENT_STOCK\",\"message\":\"库存不足：SKU-2 剩余 5\"}");
        order("SKU-2", 6)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INSUFFICIENT_STOCK"))
                .andExpect(jsonPath("$.message").value("库存不足：SKU-2 剩余 5"));
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void AC_1_1_skuMissingInInventoryIsPassedThrough() throws Exception {
        STUB.reply("/inventory/deduct", 404, "{\"code\":\"SKU_NOT_FOUND\",\"message\":\"商品不存在：SKU-3\"}");
        order("SKU-3", 1)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SKU_NOT_FOUND"))
                .andExpect(jsonPath("$.message").value("商品不存在：SKU-3"));
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void AC_2_1_serverErrorBecomes503() throws Exception {
        STUB.reply("/inventory/deduct", 500, "{\"code\":\"INTERNAL_ERROR\",\"message\":\"系统繁忙，请稍后再试\"}");
        order("SKU-1", 1)
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("INVENTORY_UNAVAILABLE"))
                .andExpect(jsonPath("$.message").value("库存服务暂不可用，请稍后再试"));
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void AC_3_1_normalOrderUnchanged() throws Exception {
        STUB.reply("/inventory/deduct", 409, "{\"code\":\"INSUFFICIENT_STOCK\",\"message\":\"库存不足：SKU-1 剩余 0\"}");
        order("SKU-1", 99).andExpect(status().isConflict());
        STUB.reset();
        order("SKU-1", 2)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.amount").value(39.8))
                .andExpect(jsonPath("$.status").value("CREATED"));
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(1));
        assertThat(STUB.calls("/inventory/deduct")).hasSize(1);
    }
}
