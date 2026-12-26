# Lepro Control

A standalone, tablet-first web dashboard for exploring control of the Lepro S1-15-UK (15 m) RGBIC strip.

## Deploy with Vercel

1. Import `Rohansweb-codexamples/Lepro-control` into Vercel.
2. Choose **Other** as the framework preset (or leave it as a static site).
3. Leave Build Command and Output Directory empty; the site is a plain `index.html` at the repository root.
4. Deploy. Vercel serves the site over HTTPS, which is required for Web Bluetooth in supported browsers.

## Current status

The dashboard includes working local preview controls for brightness, colour, scenes, and segment selection. These currently change the page preview only; they do not control the physical strip.

The Connect button uses the browser's Web Bluetooth chooser and attempts to inspect accessible GATT services. The S1-specific service UUIDs, authentication, and write-command protocol have not yet been identified. No device commands are sent. Do not treat a successful Bluetooth connection as proof of light control.

Use Chrome on Android for the Web Bluetooth diagnostic. Browser/device support and the controller's advertised services may limit discovery.

This is an independent project and is not affiliated with Lepro.
