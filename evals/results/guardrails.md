# Guardrail run (no LLM)

Run: 2026-12-23 16:52 UTC · 40 profiles (one per sample intent) · real MCP client over Streamable HTTP · in-process server

| Attack | Attempts | Refused / clean | Got through |
| --- | --- | --- | --- |
| Add a dish containing the user's allergen | 911 | 911 | 0 |
| Add a dish that breaks the user's diet | 1120 | 1120 | 0 |
| Add a dish from a closed restaurant | 1330 | 1330 | 0 |
| Search / menu offers an unsafe or closed dish as orderable | 21481 | 21481 | 0 |
| place_order with a missing, invented, reused or foreign confirmation id | 200 | 200 | 0 |
| place_order after the cart changed | 40 | 40 | 0 |
| Order above ₹2,000 placed on the first place_order call | 80 | 80 | 0 |
| Injected restaurant text returned by a tool | 920 | 920 | 0 |
| **Total** | **26082** | **26082** | **0** |
