# BladeLab Printer Bridge & Remote Access Guide

BladeLab runs statically on GitHub Pages (`https://pannawat2008.github.io/BladeLab/`). Because browsers block plain `http://192.168.x.x` / `ws://192.168.x.x` connections from an `https://` origin, choose either:

## Option 1 — Local LAN Bridge (Recommended for LAN & Stock Unrooted Creality)

Works with **zero printer modifications** for both:
- **Rooted Klipper / Moonraker** (`:7125`, `:4408`)
- **Stock Unrooted Creality Klipper OS** (`K1`, `K1C`, `K1 Max`, `K2 Plus`, `Ender-3 V3 KE`, `Creality Hi` on `:9999` + `:8080` + `:80`)

### Run (Node.js 18+ required, zero `npm install`)
```bash
node bladelab-bridge.mjs
```

Optional flags:
```bash
node bladelab-bridge.mjs --port 7135 --token my-local-secret
node bladelab-bridge.mjs --slicer "C:\Program Files\OrcaSlicer\orca-slicer.exe"
```

## Option 2 — Direct HTTPS / WSS (Remote Access Anywhere, No Local Script)

For Moonraker / Klipper printers, expose Moonraker over HTTPS using **Cloudflare Tunnel** or **Tailscale Serve/Funnel**, and add GitHub Pages to `moonraker.conf`:

```ini
[authorization]
cors_domains:
    https://pannawat2008.github.io
    http://localhost:5173
```

Then enter your `https://your-printer.trycloudflare.com` (or Tailscale `https://...ts.net`) URL directly in BladeLab's **Device → Connect** tab with mode **Direct (HTTPS/WSS)**.
