package com.example.mall.inventory.evalhidden;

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
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class HiddenRestoreTest {

    @Autowired
    MockMvc mvc;

    private ResultActions restore(String json) throws Exception {
        return mvc.perform(post("/inventory/restore").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void AC_1_1_restoreAddsStock() throws Exception {
        restore("{\"sku\":\"SKU-1\",\"quantity\":3}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sku").value("SKU-1"))
                .andExpect(jsonPath("$.available").value(13));
        mvc.perform(get("/inventory/SKU-1")).andExpect(jsonPath("$.available").value(13));
    }

    @Test
    void AC_1_2_unknownSku() throws Exception {
        restore("{\"sku\":\"SKU-404\",\"quantity\":1}")
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SKU_NOT_FOUND"));
    }

    @Test
    void AC_1_3_invalidRequests() throws Exception {
        for (String bad : new String[] {
                "{\"sku\":\"SKU-1\",\"quantity\":0}",
                "{\"sku\":\"SKU-1\",\"quantity\":-2}",
                "{\"sku\":\"SKU-1\"}",
                "{\"sku\":\"\",\"quantity\":1}"}) {
            restore(bad).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }
        mvc.perform(get("/inventory/SKU-1")).andExpect(jsonPath("$.available").value(10));
    }

    @Test
    void AC_3_1_deductUnchanged() throws Exception {
        mvc.perform(post("/inventory/deduct").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-2\",\"quantity\":6}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INSUFFICIENT_STOCK"));
    }
}
