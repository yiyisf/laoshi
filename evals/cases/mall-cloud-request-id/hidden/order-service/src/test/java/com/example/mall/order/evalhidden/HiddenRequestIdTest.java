package com.example.mall.order.evalhidden;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class HiddenRequestIdTest {

    static final InventoryStub STUB = InventoryStub.start();
    static final String GENERATED = "^[0-9a-f]{32}$";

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

    private MockHttpServletRequestBuilder createOrder() {
        return post("/orders").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-1\",\"quantity\":2}");
    }

    @Test
    void AC_1_1_and_2_1_validIdIsKeptAndForwarded() throws Exception {
        mvc.perform(createOrder().header("X-Request-Id", "abc-123_X"))
                .andExpect(status().isCreated())
                .andExpect(header().string("X-Request-Id", "abc-123_X"))
                .andExpect(jsonPath("$.amount").value(39.8));
        assertThat(STUB.calls("/inventory/deduct")).singleElement()
                .satisfies(call -> assertThat(call.requestId()).isEqualTo("abc-123_X"));
    }

    @Test
    void AC_1_2_and_2_1_missingIdIsGeneratedAndForwarded() throws Exception {
        MockHttpServletResponse first = mvc.perform(createOrder()).andExpect(status().isCreated()).andReturn().getResponse();
        String id = first.getHeader("X-Request-Id");
        assertThat(id).matches(GENERATED);
        assertThat(STUB.calls("/inventory/deduct").get(0).requestId()).isEqualTo(id);

        String second = mvc.perform(createOrder()).andReturn().getResponse().getHeader("X-Request-Id");
        assertThat(second).matches(GENERATED).isNotEqualTo(id);
        assertThat(STUB.calls("/inventory/deduct").get(1).requestId()).isEqualTo(second);
    }

    @Test
    void AC_1_2_invalidIdIsReplaced() throws Exception {
        for (String bad : new String[] {"", "a b", "<script>", "a".repeat(65)}) {
            STUB.reset();
            String used = mvc.perform(createOrder().header("X-Request-Id", bad))
                    .andExpect(status().isCreated())
                    .andReturn().getResponse().getHeader("X-Request-Id");
            assertThat(used).as("非法值 [%s] 应被替换", bad).matches(GENERATED);
            assertThat(STUB.calls("/inventory/deduct").get(0).requestId()).isEqualTo(used);
        }
        String max = "a".repeat(64);
        mvc.perform(get("/orders").header("X-Request-Id", max)).andExpect(header().string("X-Request-Id", max));
    }

    @Test
    void AC_1_3_errorResponsesCarryTheId() throws Exception {
        mvc.perform(get("/orders/42").header("X-Request-Id", "err-1"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("ORDER_NOT_FOUND"))
                .andExpect(header().string("X-Request-Id", "err-1"));
        mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"SKU-1\",\"quantity\":0}"))
                .andExpect(status().isBadRequest())
                .andExpect(header().string("X-Request-Id", org.hamcrest.Matchers.matchesPattern(GENERATED)));
    }
}
