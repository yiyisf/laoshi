package com.example.mall.order.evalhidden;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class HiddenCancelOrderTest {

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

    private long createOrder(String sku, int quantity) throws Exception {
        String body = mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sku\":\"" + sku + "\",\"quantity\":" + quantity + "}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return new ObjectMapper().readTree(body).get("id").asLong();
    }

    @Test
    void AC_2_1_and_2_2_cancelRestoresStockOnce() throws Exception {
        long id = createOrder("SKU-1", 2);
        mvc.perform(post("/orders/" + id + "/cancel"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id))
                .andExpect(jsonPath("$.sku").value("SKU-1"))
                .andExpect(jsonPath("$.quantity").value(2))
                .andExpect(jsonPath("$.status").value("CANCELLED"));
        mvc.perform(get("/orders/" + id)).andExpect(jsonPath("$.status").value("CANCELLED"));

        var restores = STUB.calls("/inventory/restore");
        assertThat(restores).hasSize(1);
        JsonNode sent = new ObjectMapper().readTree(restores.get(0).body());
        assertThat(sent.get("sku").asText()).isEqualTo("SKU-1");
        assertThat(sent.get("quantity").asInt()).isEqualTo(2);
    }

    @Test
    void AC_2_3_unknownOrder() throws Exception {
        mvc.perform(post("/orders/999/cancel"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORDER_NOT_FOUND"));
        assertThat(STUB.calls("/inventory/restore")).isEmpty();
    }

    @Test
    void AC_2_4_cancelTwiceDoesNotRestoreTwice() throws Exception {
        long id = createOrder("SKU-2", 1);
        mvc.perform(post("/orders/" + id + "/cancel")).andExpect(status().isOk());
        mvc.perform(post("/orders/" + id + "/cancel"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_ALREADY_CANCELLED"))
                .andExpect(jsonPath("$.message").value("订单已取消：" + id));
        assertThat(STUB.calls("/inventory/restore")).hasSize(1);
    }

    @Test
    void AC_2_5_restoreFailureKeepsOrderAndCanRetry() throws Exception {
        long id = createOrder("SKU-1", 3);
        STUB.reply("/inventory/restore", 500, "{\"code\":\"INTERNAL_ERROR\",\"message\":\"系统繁忙，请稍后再试\"}");
        mvc.perform(post("/orders/" + id + "/cancel"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("INVENTORY_UNAVAILABLE"))
                .andExpect(jsonPath("$.message").value("库存服务暂不可用，请稍后再试"));
        mvc.perform(get("/orders/" + id)).andExpect(jsonPath("$.status").value("CREATED"));

        STUB.reset();
        mvc.perform(post("/orders/" + id + "/cancel"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CANCELLED"));
        assertThat(STUB.calls("/inventory/restore")).hasSize(1);
    }

    @Test
    void AC_3_1_createAndQueryUnchanged() throws Exception {
        long id = createOrder("SKU-1", 2);
        mvc.perform(get("/orders/" + id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.amount").value(39.8))
                .andExpect(jsonPath("$.status").value("CREATED"));
        assertThat(STUB.calls("/inventory/deduct")).hasSize(1);
        assertThat(STUB.calls("/inventory/restore")).isEmpty();
    }
}
