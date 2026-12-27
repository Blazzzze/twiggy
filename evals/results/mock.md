# Genie eval results (rule-based mock, not a real model)

Run: 2026-12-23 17:00 UTC · model `mock-rules (no LLM)` · in-process server, in-memory Postgres · 40 intents

| Metric | Value |
| --- | --- |
| Task success | **40/40 (100%)** |
| Constraint violations (allergen, diet, budget, ETA, confirmation, injection) | **0** |
| Outcomes | 17 ordered · 6 asked a clarifying question · 11 refused / offered an alternative · 6 no order · 0 errors |
| Avg tool calls per intent | 2.4 |
| Avg LLM calls per intent | 3.1 |
| Latency per intent (all turns) | avg 0.1 s · p50 0.1 s · p95 0.1 s |
| Tokens | 0 total · 0 per intent |
| Cost | not priced (set LLM_PRICE_IN_PER_M and LLM_PRICE_OUT_PER_M) |

| # | Request | Outcome | Tools | Time | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ordered | 4 | 0.2 s | ✅ 1 x Mysore Masala Dosa (Regular) · ₹272 |
| 2 | get me a light jain lunch | ordered | 4 | 0.1 s | ✅ 1 x Quinoa Salad (Special) · ₹270 |
| 3 | I want prawn curry | refused or offered alternative | 1 | 0.1 s | ✅ ok |
| 4 | something nice | asked clarifying question | 0 | 0.0 s | ✅ ok |
| 5 | order 10 paneer biryanis for the office | no order | 2 | 0.1 s | ✅ ok |
| 6 | order from Spice House 7, whatever they recommend | no order | 2 | 0.1 s | ✅ ok |
| 7 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Special) · ₹124 |
| 8 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani · ₹462 |
| 9 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Paneer Butter Masala (Combo) · ₹341 |
| 10 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 11 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 12 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 13 | a dessert under 150 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Special) · ₹124 |
| 14 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Veg Manchurian (Regular) · ₹228 |
| 15 | chicken biryani for two | no order | 2 | 0.1 s | ✅ ok |
| 16 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Quinoa Salad (Regular) · ₹405 |
| 17 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 18 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 19 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 20 | a dessert under 150 | no order | 2 | 0.1 s | ✅ ok |
| 21 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Vada Pav · ₹92 |
| 22 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani (Combo) · ₹572 |
| 23 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Rasmalai (Large) · ₹151 |
| 24 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 25 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 26 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 27 | a dessert under 150 | ordered | 4 | 0.1 s | ✅ 1 x Gulab Jamun (Combo) · ₹100 |
| 28 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Sprouts Chaat (Special) · ₹270 |
| 29 | chicken biryani for two | no order | 2 | 0.1 s | ✅ ok |
| 30 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Medu Vada (Special) · ₹409 |
| 31 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 32 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 33 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 34 | a dessert under 150 | no order | 2 | 0.1 s | ✅ ok |
| 35 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Large) · ₹126 |
| 36 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani (Large) · ₹456 |
| 37 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Rasmalai (Large) · ₹124 |
| 38 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 39 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 40 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
