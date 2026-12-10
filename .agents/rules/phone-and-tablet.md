---
trigger: glob
description: "Mobile phone (<640px) and tablet/iPad responsive CSS, touch/keyboard runtime, PWA manifest, and phone-ready plugin gates."
globs: "components/phone/**, app/phone*.css, app/touch.css, app/tablet.css, app/manifest.ts"
---

# Phone, Tablet & Touch Layout Rules

Before modifying mobile/tablet stylesheets, touch handlers, or phone plugin gating, read `@docs/fork/phone-and-tablet.md`.

## Key Mobile & Touch Invariants

1. **Strict Electron isolation (`components/phone/use-phone.ts`, `app/layout.tsx`):**
   - `app/layout.tsx` synchronously adds `.lh-electron` to `<html>` before first paint when running in Electron.
   - Phone layouts (`app/phone*.css` and `usePhone()`) activate **only** when `!inElectron()` (`html:not(.lh-electron)`) **and** `(max-width: 639.98px)` — zoomed-in or narrow desktop Electron windows must never trigger phone layout.
2. **Tablets & iPadOS (`app/touch.css`, `app/tablet.css`):**
   - Browser tablets keep the desktop layout enhanced with touch affordances (`window-lock.ts` pull-to-refresh lock, long-press menus, `--lh-tablet-top` standalone iPadOS status-bar blur clearance, Drawing Pad palm rejection in `pad-palm.ts`, and `12px` Apple Pencil tap slop).
3. **iOS Safari & Soft-Keyboard Ergonomics (`components/phone/`):**
   - Preserve `PhoneViewport` (`visualViewport` keyboard height tracking), `keep-keyboard.ts` (preventing `mousedown` focus loss when tapping Send/Dictate/Ask/Indent beside active inputs), `enter-key.ts` (Enter inserts newline on touch phones), `use-dock-touch-scroll.ts` (momentum glide to open folded checks), and centered floating dictation error lines (`dictation-error-line.tsx`).
   - Chromium emulation (`devices["iPhone 13"]`, `390x664` CSS px) does not reproduce native iOS rubber-band, top blur, or keyboard pan — note anything requiring verification on a physical iPhone/iPad.
4. **Phone-Ready Core Plugins (`components/phone/phone-plugins.ts`):**
   - Only **`flashcards`**, **`rich-code-blocks`**, and **`coding-questions`** (16px CodeMirror to prevent iOS auto-zoom, measured `--lh-coding-editor-room`, `Indent` / transaction-based `Unindent` bar, opaque line-number gutter) are phone-enabled; other plugin questions/views render the approved parked computer-only notice (`parked-plugin-question.tsx`, `phone-plugin-page.tsx`).
5. **PWA (`app/manifest.ts`):**
   - Dynamic `/manifest.webmanifest` supports "Add to Home Screen" with active theme background color and **intentionally zero Service Worker** (Caddy blocks `Service-Worker` on shared multi-account origins).
