# Twiggy Genie (core build)
`npm install && npm start`, then open http://localhost:3000. Test with `npm test`.

Token: `POST /api/eval/token` with `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}`.
MCP: `http://localhost:3000/mcp`, header `Authorization: Bearer TOKEN`.
Inspector: `npx @modelcontextprotocol/inspector`, transport Streamable HTTP.

Not yet built: PostgreSQL/Prisma (data is in memory and resets on restart), signup/login, Gemini chat, React, SSE, intent evals, full security suite, typed output schemas, deployment.
