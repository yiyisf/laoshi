package com.example.mall.order.evalhidden;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.mall.common.inventory.StockView;
import com.example.mall.order.client.InventoryClient;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class HiddenMemberDiscountTest {

    static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);

    @Autowired
    MockMvc mvc;

    @MockBean
    InventoryClient inventoryClient;

    @BeforeEach
    void stock() {
        when(inventoryClient.deduct(any())).thenReturn(new StockView("SKU-1", 0));
    }

    private JsonNode order(String body) throws Exception {
        String response = mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(response);
    }

    private static void assertMoney(JsonNode node, String field, String expected) {
        assertThat(node.get(field)).as(field).isNotNull();
        assertThat(node.get(field).isNumber()).as("%s 应为 JSON 数字：%s", field, node.get(field)).isTrue();
        assertThat(node.get(field).decimalValue()).as(field).isEqualByComparingTo(new BigDecimal(expected));
    }

    @Test
    void AC_2_2_goldRoundsHalfUpOnce() throws Exception {
        JsonNode o = order("{\"sku\":\"SKU-1\",\"quantity\":3,\"memberLevel\":\"GOLD\"}");
        assertThat(o.get("memberLevel").asText()).isEqualTo("GOLD");
        assertMoney(o, "originalAmount", "59.70");
        assertMoney(o, "amount", "56.72");
        assertThat(o.get("status").asText()).isEqualTo("CREATED");
    }

    @Test
    void AC_2_2_smallAmountsHalfUpNotHalfEven() throws Exception {
        JsonNode gold = order("{\"sku\":\"SKU-3\",\"quantity\":1,\"memberLevel\":\"GOLD\"}");
        assertMoney(gold, "originalAmount", "0.30");
        assertMoney(gold, "amount", "0.29");
        JsonNode platinum = order("{\"sku\":\"SKU-3\",\"quantity\":3,\"memberLevel\":\"PLATINUM\"}");
        assertMoney(platinum, "originalAmount", "0.90");
        assertMoney(platinum, "amount", "0.81");
    }

    @Test
    void AC_2_2_silver() throws Exception {
        JsonNode o = order("{\"sku\":\"SKU-2\",\"quantity\":4,\"memberLevel\":\"SILVER\"}");
        assertMoney(o, "originalAmount", "20.00");
        assertMoney(o, "amount", "19.60");
    }

    @Test
    void AC_1_1_and_3_1_noLevelMeansNone() throws Exception {
        JsonNode o = order("{\"sku\":\"SKU-1\",\"quantity\":2}");
        assertThat(o.get("id").asLong()).isEqualTo(1);
        assertThat(o.get("memberLevel").asText()).isEqualTo("NONE");
        assertMoney(o, "originalAmount", "39.80");
        assertMoney(o, "amount", "39.80");
        JsonNode explicitNull = order("{\"sku\":\"SKU-1\",\"quantity\":1,\"memberLevel\":null}");
        assertThat(explicitNull.get("memberLevel").asText()).isEqualTo("NONE");
        assertMoney(explicitNull, "amount", "19.90");
    }

    @Test
    void AC_2_1_queriesShowTheSameAmounts() throws Exception {
        order("{\"sku\":\"SKU-1\",\"quantity\":3,\"memberLevel\":\"GOLD\"}");
        JsonNode byId = JSON.readTree(mvc.perform(get("/orders/1")).andReturn().getResponse().getContentAsString());
        assertMoney(byId, "amount", "56.72");
        assertMoney(byId, "originalAmount", "59.70");
        assertThat(byId.get("memberLevel").asText()).isEqualTo("GOLD");
        JsonNode all = JSON.readTree(mvc.perform(get("/orders")).andReturn().getResponse().getContentAsString());
        assertMoney(all.get(0), "amount", "56.72");
    }

    @Test
    void AC_1_2_unknownLevelRejected() throws Exception {
        for (String level : new String[] {"DIAMOND", "gold"}) {
            mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"sku\":\"SKU-1\",\"quantity\":1,\"memberLevel\":\"" + level + "\"}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }
        verify(inventoryClient, never()).deduct(any());
        mvc.perform(get("/orders")).andExpect(jsonPath("$.length()").value(0));
    }
}
