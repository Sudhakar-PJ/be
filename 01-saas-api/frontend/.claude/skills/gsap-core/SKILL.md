---
name: gsap-core
description: GSAP in this frontend - read before writing or suggesting any GSAP, gsap.to/from/timeline, ScrollTrigger, useGSAP or other GreenSock code, or when GSAP comes up as the way to animate something. This app does not use GSAP in its product UI.
---

# GSAP in this app

This app's product UI does not use GSAP. Every animation in it (overlays, sheets, toasts, press and hover states, view swaps, drag and board reordering) is built with the `animate` skill: CSS transitions, tw-animate-css on shadcn components, `@starting-style`, WAAPI, Motion (`motion/react`) and dnd-kit. Use that skill instead.

GSAP becomes relevant only if the user explicitly asks for a marketing or landing page with scroll-driven or cinematic sequences. In that case, confirm with the user before adding the dependency, and keep GSAP out of the app's product screens.
