package com.example.mall.inventory.evalhidden;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class HiddenInventoryRequestIdTest {

    @Autowired
    MockMvc mvc;

    @Test
    void AC_2_2_validIdIsEchoed() throws Exception {
        mvc.perform(get("/inventory/SKU-1").header("X-Request-Id", "from-order-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.available").value(10))
                .andExpect(header().string("X-Request-Id", "from-order-1"));
    }

    @Test
    void AC_1_2_missingOrInvalidIdIsGenerated() throws Exception {
        String a = mvc.perform(get("/inventory/SKU-1")).andReturn().getResponse().getHeader("X-Request-Id");
        String b = mvc.perform(get("/inventory/SKU-1").header("X-Request-Id", "bad id")).andReturn().getResponse().getHeader("X-Request-Id");
        assertThat(a).matches("^[0-9a-f]{32}$");
        assertThat(b).matches("^[0-9a-f]{32}$").isNotEqualTo(a);
    }

    @Test
    void AC_1_3_errorResponsesCarryTheId() throws Exception {
        mvc.perform(post("/inventory/deduct").contentType(MediaType.APPLICATION_JSON)
                        .header("X-Request-Id", "err-2").content("{\"sku\":\"SKU-2\",\"quantity\":99}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INSUFFICIENT_STOCK"))
                .andExpect(header().string("X-Request-Id", "err-2"));
    }
}
