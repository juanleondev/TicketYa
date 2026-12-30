<!-- claude-projects-attribution: {"github_login":"juanleondev"} -->
_Requested by **Juan** · [project thread](https://claude.ai/code/project/chan_01RrPvnjvz9pBVyAq57dCgh1?thread=cmsg_01RrPvnjvz9pBVyAq57dCgh1NLwkAzBxL5dERJRkwFyKL7)_

Task: [E7 · manage several stores in TicketYa](https://app.clickup.com/t/1dfmz30adk8). First of two stacked PRs; the store filter, column and totals come in the next one (`feat/multi-store-filters`).

## What and why

Onboarding created one store and there was no way to add another. Now an owner or admin can:

- add, edit, deactivate and reactivate stores (name, address, phone) in the new **Tiendas** screen;
- deactivate and reactivate registers in **Cajas**. This was missing, and without it a store could never meet the "no active registers" rule.

Tickets and cash vouchers print the address and phone of the register's store, and the business ones when the store has none.

### Decisions to confirm

- **A register cannot be moved to another store.** Create a new register there. Old notes and series keep their store.
- **A seller's PIN works in every store.** Nothing to assign.

Both can be changed later without touching existing data.

### Rules

- Nothing is deleted: deactivating sets `deleted_at` (stores) or `active = false` (registers), and both can be undone. The audit log keeps the replaced values, written in the same transaction as the change.
- A store with active registers cannot be deactivated, nor can the only active one. Both rules are part of the UPDATE, so simultaneous requests cannot get around them.
- **A deactivated register still sends what it recorded** (notes, cash movements, photos) and then stops selling. Every other device route answers 403; before, an inactive register got 401 everywhere and its sales stayed on the tablet. A sale already in the cart can be finished.
- Businesses with one store get no new steps: there is a new menu entry, and "Desactivar" is not offered for their only store.

### Migration `0009_store_phone`

Adds `store.phone` and a unique index on the names of active stores. Tickets used to print the business address first, and stores only had a copy made at onboarding. The migration clears that copy where the business has an address, so tickets keep printing what they print today; the old value is saved in the audit log.

## Tests

- `pnpm lint`: clean. `pnpm turbo run typecheck test`: all pass (API 107, web 81, shared 47, search 5, agent 2).
- New `apps/api/test/stores.test.ts` (8 tests): success, validation, no session, wrong role, other tenant, not found, duplicate name, repeated and simultaneous requests, a register that was offline during the change, and the migration.
- New `apps/web/e2e/stores.spec.ts`, on desktop and tablet: two stores with their own tickets, blocked deactivation, and a register deactivated while offline with a payment open.
- Full Playwright suite: 26 passed, 2 skipped (the Susii tests run on tablet only). That run was before the last small POS fixes; the stores and POS specs were repeated after them and pass.
- `a returning owner signs in…` failed on tablet in two earlier runs and passed in the full run. It also failed on `main` without these changes. It is a race in the test, not in these changes: after "Salir" the login page reloads, the test types before the form is ready, the text is wiped and "Ingresar" stays disabled.

## Code review

`/code-review max` ran 4 times. In this environment it works as a single reviewer, not as several in parallel. Fixed: sales left behind on a deactivated register, that register selling again after a reload or a failed sync, an open payment lost when the register is deactivated, activating a device on an inactive register, and changes saved without their audit row.

Left out:

- A phone linked for payment photos stops working as soon as its register is deactivated, so a photo being taken at that moment has to be taken on the register.
- A stolen tablet can still send notes after its register is deactivated. To cut it off, activate the register on another device (README updated).
- The duplicate-name check ignores case only for unaccented letters ("Breña" and "BREÑA" are both accepted).
- If a business has no address but its store kept the onboarding copy, that copy keeps printing until it is edited in Tiendas.
- Reprinting a note from a device that now belongs to another store prints the business address.
- Two admins editing the same store at once: the last one to save wins (the audit log keeps the earlier values).
- Open loans of a deactivated store can only be collected after reactivating it.

## Evidence

Recorded on the local stack (`pnpm dev`) with a business created through onboarding and the mock catalog. The pointer is drawn by the recording script because headless browsers show none.

Videos:

Add "Tienda Norte", create its register, activate it and sell.

![](./pr1-video-1-add-store-and-sell-desktop.webm)

Deactivation blocked by an active register, then done, then undone; the note is still there.

![](./pr1-video-2-deactivate-store-desktop.webm)

A tablet sells offline, its register is deactivated meanwhile, and on reconnecting it sends the sale and stops selling.

![](./pr1-video-3-offline-register-deactivated-tablet.webm)

Screenshots:

Tiendas for a business with one store.

![pr1-01-one-store-no-extra-steps](./pr1-01-one-store-no-extra-steps.png)

Ticket with the store's own address and phone.

![pr1-02-ticket-tienda-norte](./pr1-02-ticket-tienda-norte.png)

Two stores.

![pr1-03-stores-desktop](./pr1-03-stores-desktop.png)

![pr1-07-stores-tablet](./pr1-07-stores-tablet.png)

Name already used.

![pr1-04-duplicate-name-error](./pr1-04-duplicate-name-error.png)

Edit dialog.

![pr1-05-edit-store](./pr1-05-edit-store.png)

Cajas with an inactive register.

![pr1-06-registers-inactive-desktop](./pr1-06-registers-inactive-desktop.png)

POS of a deactivated register.

![pr1-08-pos-deactivated-tablet](./pr1-08-pos-deactivated-tablet.png)

![pr1-09-history-deactivated-tablet](./pr1-09-history-deactivated-tablet.png)

Ticket that falls back to the business address.

![pr1-10-ticket-tienda-principal](./pr1-10-ticket-tienda-principal.png)

The offline sale in the admin panel.

![pr1-11-both-notes-arrived](./pr1-11-both-notes-arrived.png)

[Preview](https://ticketya-web-pr-17.jjleoncamilo.workers.dev): it deployed correctly, with migration 0009 applied to its copy of staging. **It still has to be opened and checked by hand**: the network of the session that made this PR blocks that address.

https://claude.ai/code/session_017j6kgJ4udknkuajfNCPRnH

---
_Generated by [Claude Code](https://claude.ai/code)_
