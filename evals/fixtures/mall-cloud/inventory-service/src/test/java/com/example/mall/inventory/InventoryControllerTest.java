package com.example.mall.inventory;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class InventoryControllerTest {

    @Autowired
    MockMvc mvc;

    @Test
    void getStock() throws Exception {
        mvc.perform(get("/inventory/SKU-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sku").value("SKU-1"))
                .andExpect(jsonPath("$.available").value(10));
    }

    @Test
    void deduct() throws Exception {
        mvc.perform(post("/inventory/deduct").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-1\",\"quantity\":3}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.available").value(7));
        mvc.perform(get("/inventory/SKU-1")).andExpect(jsonPath("$.available").value(7));
    }

    @Test
    void insufficientStock() throws Exception {
        mvc.perform(post("/inventory/deduct").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-2\",\"quantity\":6}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INSUFFICIENT_STOCK"))
                .andExpect(jsonPath("$.message").value("库存不足：SKU-2 剩余 5"));
    }

    @Test
    void unknownSku() throws Exception {
        mvc.perform(get("/inventory/SKU-404"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SKU_NOT_FOUND"));
    }

    @Test
    void invalidQuantity() throws Exception {
        mvc.perform(post("/inventory/deduct").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-1\",\"quantity\":0}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
    }
}
