package com.example.mall.order.evalhidden;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.net.ServerSocket;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/** 库存服务地址指向一个没有监听的端口：连接被拒绝。 */
@SpringBootTest
@AutoConfigureMockMvc
class HiddenInventoryDownTest {

    @DynamicPropertySource
    static void inventory(DynamicPropertyRegistry registry) throws IOException {
        int port;
        try (ServerSocket socket = new ServerSocket(0)) {
            port = socket.getLocalPort();
        }
        registry.add("inventory.url", () -> "http://127.0.0.1:" + port);
    }

    @Autowired
    MockMvc mvc;

    @Test
    void AC_2_1_unreachableBecomes503() throws Exception {
        mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-1\",\"quantity\":1}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("INVENTORY_UNAVAILABLE"))
                .andExpect(jsonPath("$.message").value("库存服务暂不可用，请稍后再试"));
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(0));
    }
}
