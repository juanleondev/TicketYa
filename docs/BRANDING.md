# TicketYa brand

Direction: **"Confianza índigo"**. TicketYa should feel like a reliable,
professional tool for store owners, while staying fast and touch-friendly at
the register. Indigo carries every action, mint is a small brand highlight,
and neutrals are cool slate.

## Logo

- Mark: a white sale note with a torn bottom edge on an indigo rounded tile,
  with a mint dot (the "ya": done, issued). Source: `apps/web/public/icon.svg`.
- In the app use `Logo` (mark + wordmark) or `LogoMark` from
  `apps/web/src/components/brand/logo.tsx`. The React mark uses theme tokens,
  so it follows dark mode; keep it in sync with `icon.svg`.
- Wordmark: "Ticket" in the foreground color and "Ya" in primary, Geist
  semibold, tight tracking. Never translate or split the name.

## Color

All colors are CSS variables in `apps/web/src/app/globals.css` and exposed as
Tailwind utilities. Do not use raw Tailwind palette colors (`amber-*`,
`emerald-*`, ...) in components; add or reuse a token instead.

| Token         | Light     | Use                                                     |
| ------------- | --------- | ------------------------------------------------------- |
| `primary`     | `#4338CA` | Primary buttons, active nav, prices, totals, focus ring |
| `secondary`   | `#EEF2FF` | Tinted surfaces: active items, icon bubbles, badges     |
| `brand-mint`  | `#2DD4BF` | Logo dot and rare brand highlights (never for text)     |
| `background`  | `#F8FAFC` | App canvas                                              |
| `card`        | `#FFFFFF` | Cards, sidebar, POS header, cart                        |
| `foreground`  | `#0F172A` | Body text                                               |
| `success`     | green-700 | Online, synced; use as text on `success/10`             |
| `warning`     | amber-700 | Offline, pending, "falta"; use as text on `warning/15`  |
| `destructive` | red       | Errors, rejected notes, delete                          |

Soft status chips follow one pattern: `bg-<state>/10 text-<state>` (warning
uses `/15`). Dark mode values live under `.dark` in the same file.

## Typography

- Geist for everything, with `tabular-nums` on every amount, quantity and
  note number.
- Headings use tight tracking (set globally on `h1`–`h3`).
- Amounts that matter (cart total, "Cobrar") are larger and in `primary`.

## Shape and depth

- Base radius `0.5rem` (`--radius`); cards and touch targets use `rounded-xl`.
- Soft shadows only: `shadow-xs` on tappable cards, `shadow-sm` on panels, a
  primary-tinted shadow (`shadow-primary/20`) on the main checkout action.

## Voice

Spanish (Peru), short and direct, "tú" form. Say what happens next ("Se
enviará cuando haya conexión") instead of technical states.

## POS ergonomics

- Touch targets at least 44 px (`h-11`); primary register actions 56 px
  (`h-14`).
- The checkout button is always visible: in the cart on large screens and as a
  fixed bottom bar on small ones.
