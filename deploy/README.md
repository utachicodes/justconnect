# Deployment

Two pieces, following the existing `senwii` pattern on the Contabo VPS:

| Piece | Where | Hostname |
| --- | --- | --- |
| Web PWA | Vercel | `justconnect.utachi.website` |
| Relay (WebSocket) | Docker on VPS behind the shared Caddy edge | `jc-relay.utachi.website` |

The bridge runs on the user's own machine and dials out to the relay, so nothing needs inbound access to the agent.

## VPS

The VPS already runs a Caddy container (`senwii-caddy-1`) that terminates TLS for `*.utachi.website`. The relay joins Caddy's Docker network and Caddy routes by hostname.

```bash
# DNS (Vercel manages utachi.website):
vercel dns add utachi.website jc-relay A 5.253.233.60

# On the VPS:
scp -r justconnect root@5.253.233.60:/opt/justconnect
ssh root@5.253.233.60
cd /opt/justconnect
echo "ADMIN_TOKEN=$(openssl rand -hex 24)" > .env
cat deploy/vps/Caddyfile.snippet >> /opt/senwii/Caddyfile.vps
docker compose -f deploy/vps/docker-compose.yml up -d --build
docker exec senwii-caddy-1 caddy reload --config /etc/caddy/Caddyfile
curl https://jc-relay.utachi.website/health
```

## Vercel

```bash
cd apps/web
vercel link            # link to the utachicodes team/project
vercel env add VITE_RELAY_URL production   # wss://jc-relay.utachi.website/ws
vercel deploy --prod
vercel domains add justconnect.utachi.website
```

`vercel.json` sets the Vite build and a SPA rewrite. The relay URL is baked at build time, so add the env var before the production build.

## Bridge

```bash
# ad hoc
npx justconnect --relay wss://jc-relay.utachi.website/ws --adapter opencode

# or, after a global install
justconnect --relay wss://jc-relay.utachi.website/ws --adapter opencode
```

Both flags are optional for the public deployment: `npx justconnect` already defaults to the public relay and OpenCode.

Enter the printed six-digit code in <https://justconnect.utachi.website>.
