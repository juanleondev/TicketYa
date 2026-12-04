# TicketYa

Multi-tenant, offline-first POS on Cloudflare (Next.js web app + Hono API Worker).
Setup, commands and architecture: [README.md](README.md) and [docs/STACK.md](docs/STACK.md).

## Pull requests must include visual evidence

Every PR that changes something a user can see or do (admin panel, POS, onboarding, exports,
or an API change that shows up in the app) must include screenshots or videos in its
description. A PR without evidence is not ready for review.

1. **Record it on the local stack.** Run the PR branch with `pnpm dev` (see
   "First run (local)" in the README) and capture the evidence from
   http://localhost:3000, with real data from the onboarding and the mock catalog. Do not
   use staging, production or mocked screens.
2. **Screenshots** for each changed screen or state (empty, loading, error, success). Show
   the POS on a tablet viewport too when the change touches it.
3. **Videos** for flows: multi-step interactions, sales, sync, offline behavior.
4. **Videos must look natural**, like a person using the app:
   - One continuous take per flow: no cuts, no stitched clips, no speed-ups.
   - No jumps: every screen change must come from a visible click or navigation, never a
     teleport to another URL mid-flow.
   - Human pacing: visible cursor and clicks, typing at human speed, short pauses after each
     step so the result can be read, and wait for loads and animations to settle before the
     next action.
   - No blank or half-rendered frames at the start or the end.
   - If something goes wrong, record again instead of editing the video.
   - With Playwright, use `slowMo`, `locator.pressSequentially(text, { delay })` and explicit
     waits for the expected UI instead of `page.goto` jumps between steps.
5. **Attach the files to the PR**, not to the repository: upload them as GitHub attachments
   (for example with the `gh image` extension) and embed them in an `## Evidence` section of
   the description with a one-line caption each. Never commit screenshots or videos.
6. **Check the preview.** The Preview workflow deploys every PR to an isolated stack and
   comments its URL on the PR (`https://ticketya-web-pr-<number>.jjleoncamilo.workers.dev`).
   Open it once it is green, confirm the change works there and link it in the description.

PRs with no visible effect (CI, docs, internal refactors, tests) say "No visual changes" and
why. API-only changes include the relevant request and response, or the test output, instead.

## Artifacts: always Spanish

Every Artifact generated in this project (analyses, proposals, plans, mockups,
reports published with the Artifact tool) MUST be written in Spanish (Peru),
following the product voice in `docs/BRANDING.md`. This overrides the global
"written artifacts in English" rule for Artifacts only; code, comments, commits,
PRs and repo docs stay in English.
