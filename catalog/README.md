# Model catalog

`catalog.json` is the file Gateway downloads (twice a day, if "Update the model catalog automatically" is on) and
`catalog.json.sig` is its signature. Gateway checks the signature before it reads the file and ignores a file that is not newer
than the one it already has.

```json
{
  "version": "2026.12.18",
  "generatedAt": "2026-12-18T00:00:00Z",
  "models": [
    {
      "platform": "groq",
      "modelId": "openai/gpt-oss-120b",
      "intelligenceRank": 3,
      "sizeLabel": "Large",
      "limits": { "rpd": 100, "tpd": 200000 },
      "monthlyTokenBudget": "~6M",
      "contextWindow": 131072,
      "supportsTools": true,
      "source": "https://console.groq.com/docs/rate-limits",
      "checked": "2026-12-18"
    }
  ],
  "quirks": [
    { "platform": "mistral", "severity": "warning", "note": "The free plan does not include API use.", "source": "https://docs.mistral.ai/deployment/laplateforme/tier/" }
  ]
}
```

Rules:

- `platform` is the provider preset id (`groq`, `openrouter`, ...). Every field except `platform` and `modelId` is optional; a field that is
  left out does not erase what Gateway already knows.
- Any model with `limits` or `monthlyTokenBudget` **must** carry `source` (the official page) and `checked` (the day it was read).
  Never write a number a provider has not published.
- `monthlyTokenBudget` is a label such as `~6M`, `~50-100M` or `500K tokens/day`.
- A hand-edited row in the app is never overwritten by a catalog update.

Signing: `node scripts/catalog-keys.mjs gen`, keep the private key out of the repository, then
`CATALOG_PRIVATE_KEY=... node scripts/catalog-keys.mjs sign catalog/catalog.json`. The public key goes in `BUILT_IN_CATALOG_KEY`
(`api/src/providers/catalog-file.ts`) or the server's `CATALOG_PUBLIC_KEY` setting.
