/*
 * Real-time sync (Phase 1): the catch-up API and the Event Catalog. Every change a till must hear
 * about is saved as an event with a number (seq: 1, 2, 3… per store, no gaps); a till keeps the last
 * seq it handled and asks for what came after. The same events are pushed at once over the
 * Socket.IO connection (/socket.io); the catch-up API makes sure none is lost while a till is offline.
 * The catalog here follows the backend's src/realtime/events.js: change both together.
 */

const at = (minute) => `2026-12-04T10:${String(minute).padStart(2, "0")}:00.000Z`

// The events, as the backend's Event Catalog lists them.
export const SYNC_EVENTS = [
  {
    type: "products.changed",
    scope: "store",
    actions: ["created", "updated", "deleted"],
    ids: "product numbers (a variant's change names its product)",
    pos: "GET /products?ids=… (one call for all of them) and replace those products with their variants; an id missing from the reply (deleted / not sold here) = hide it.",
  },
  {
    type: "stock.changed",
    scope: "location",
    actions: ["updated"],
    ids: "product numbers (a variant's stock names its product)",
    pos: "GET /products/stock?ids=… (every stock row of those products and their variants) and replace their qty.",
  },
  {
    type: "discounts.changed",
    scope: "store",
    actions: ["created", "updated", "deleted"],
    ids: "the discount numbers of data.kind: order = /discounts, bulk = /bulk-discounts, bundle = /bundle-discounts",
    pos: "GET that list again (or GET /order-discounts for every discount of a cart).",
  },
  { type: "categories.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "category numbers", pos: "GET /categories?ids=… (an id missing from the reply = hide it); a category discount changes its products' prices too." },
  { type: "taxes.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "tax numbers", pos: "GET /taxes again." },
  { type: "surcharges.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "surcharge numbers", pos: "GET /payment-surcharges again." },
  { type: "customers.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "customer numbers (a sale, refund or payment on udhaar changes the balance too)", pos: "GET /customers?ids=…" },
  { type: "suppliers.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "supplier numbers", pos: "GET /suppliers?ids=…" },
  { type: "locations.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "location numbers", pos: "GET /locations/lists again." },
  { type: "store.settings.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "null; data.part = store (GET /stores/me) | currency (GET /currency) | tax_rates (GET /tax-rates)", pos: "GET the settings of data.part again." },
  { type: "orders.changed", scope: "location", actions: ["created", "updated", "deleted"], ids: "order numbers (a sale, a payment, a void / cancel, a refund's figures on the order)", pos: "Sales history open: GET /orders?ids=…; otherwise nothing." },
  { type: "refunds.changed", scope: "location", actions: ["created", "updated", "deleted"], ids: "refund numbers", pos: "Refund history open: GET /orders/refunds again; otherwise nothing." },
  { type: "batches.changed", scope: "location", actions: ["created", "updated", "deleted"], ids: "batch numbers (opened, closed, edited, deleted, and the totals a sale / refund / cash movement adds)", pos: "GET /batches/current (the till's own batch) or GET /batches/:id; the till's batch closed elsewhere = back to the open-batch screen." },
  { type: "sessions.changed", scope: "location", actions: ["created", "updated", "deleted"], ids: "staff session numbers (clock in / out, edits)", pos: "GET /staff-sessions/:id (who is clocked in)." },
  { type: "cash_movements.changed", scope: "location", actions: ["created", "updated", "deleted"], ids: "cash movement numbers (Pay In / Pay Out)", pos: "Cash movements open: GET /cash-movements/:id for each id." },
  { type: "staff.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "staff (user) numbers: created, edited (name, PIN, role, location, password), deactivated, deleted", pos: "GET /staff?ids=… (the PIN list for offline sign-in; an id missing from the reply = deleted, remove it). The signed-in staff member deactivated / deleted: the server also sends kicked; finish the sale on screen, then sign out." },
  { type: "devices.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "device numbers (registered, renamed, moved, switched on / off; not the heartbeat)", pos: "GET /devices/lists again. This till switched off: the server also sends kicked; lock the till." },
  { type: "license.changed", scope: "store", actions: ["created", "updated", "deleted"], ids: "null; data { status, expires_at } of the license that changed", pos: "status expired / suspended / revoked: block selling and say why (the API answers 403 from now on, the socket stays open so the renewal reaches the till); active / trial / pending again: unblock and GET /licenses/current." },
  { type: "store.reset", scope: "store", actions: ["updated"], ids: "null", pos: "The store's data was cleared: do a full sync (as for reset: true)." },
]

const CATALOG = SYNC_EVENTS.map(
  (event) => `${event.type} — ${event.scope === "store" ? "every till of the store (location null)" : "the tills of that location"}; action ${event.actions.join(" | ")}; ids = ${event.ids}. The till: ${event.pos}`
).join(" • ")

const EVENTS = [
  { seq: 41, type: "products.changed", action: "updated", location: null, ids: [2], data: null, origin_device: null, at: at(1) },
  { seq: 42, type: "stock.changed", action: "updated", location: 1, ids: [1, 5], data: null, origin_device: 2, at: at(2) },
  { seq: 43, type: "discounts.changed", action: "created", location: null, ids: [3], data: { kind: "bulk" }, origin_device: null, at: at(3) },
  { seq: 44, type: "products.changed", action: "deleted", location: null, ids: [7], data: null, origin_device: null, at: at(4) },
  { seq: 45, type: "orders.changed", action: "created", location: 1, ids: [118], data: null, origin_device: 2, at: at(5) },
  { seq: 46, type: "batches.changed", action: "updated", location: 1, ids: [9], data: null, origin_device: 2, at: at(5) },
  { seq: 47, type: "customers.changed", action: "updated", location: null, ids: [12], data: null, origin_device: 2, at: at(5) },
  { seq: 48, type: "store.settings.changed", action: "updated", location: null, ids: null, data: { part: "currency" }, origin_device: null, at: at(6) },
]

// The real-time socket: how a till connects and what it does with each message.
export const SOCKET_GUIDE =
  "Real-time (Socket.IO 4): connect to the API's base URL (without /api/v1) with path /socket.io and the access token: io(BASE_URL, { path: \"/socket.io\", transports: [\"websocket\"], auth: { token: \"<access token>\" } }) — Kotlin: io.socket:socket.io-client 2.x, IO.Options().apply { path = \"/socket.io\"; transports = arrayOf(\"websocket\"); auth = mapOf(\"token\" to token) }. A store admin may add auth.locationId (location number) to hear only that location's stock events. The socket client reconnects by itself (server restart, network drop). " +
  "Messages: \"hello\" { last_seq, location, device } right after connecting — if last_seq is past the till's saved seq, catch up with GET /sync/events?after=<saved seq>. \"sync\" { seq, type, action, location, ids, data, origin_device, at } — the same event GET /sync/events gives, sent the moment the change is saved, to the tills that may see it (the same rooms as the API: store-wide events to every till, a location's events to that location's tills and the store admins). The till: skip it if seq ≤ its saved seq or origin_device is its own device; else handle it at once (refresh those ids), then ~1–2 s after the last \"sync\" message run the catch-up GET /sync/events?after=<saved seq>, which saves the new last_seq (skip the seqs already handled from the socket). Do not save last_seq from socket messages alone: a till does not hear other locations' events, so seq numbers jump, and only the catch-up can tell nothing was missed. \"kicked\" { reason } — the server closes the connection at once; do not reconnect. reason: \"Signed out\" (this session logged out), \"Account Suspended\" (staff member deactivated, or their location switched off), \"Account deleted\", \"Session has ended. Sign in again.\" (signed out everywhere / password reset), \"Your role or location changed. Sign in again.\", \"POS device is deactivated\" (lock the till), \"POS device moved to another location. Sign in again.\". In the middle of a sale: let the cashier finish and pay that sale (it is saved offline like any other), then show the sign-in / lock screen. " +
  "A refused connection: connect_error with err.message and err.data.status — 401 (bad / expired token, session ended, account or device deactivated) or 403 (not store staff, license) = sign in again; 404 = the locationId is wrong. Any other drop: the client retries by itself; meanwhile the 15-second catch-up keeps the till up to date."

const ok = (message, data) => ({ label: "200 OK", status: 200, body: { success: true, message, data } })

export const SYNC_EPS = [
  {
    id: "sync-events",
    tag: "sync",
    method: "GET",
    path: "/api/v1/sync/events",
    summary: "Sync Events (catch-up) & the real-time socket",
    description:
      "Real-time sync: the changes of the store since the till's last one. Every change a till must hear about is an event numbered seq (1, 2, 3… per store, never a gap). The till saves the last seq it handled (last_seq of the reply, kept in its local database) and asks GET /sync/events?after=<that seq> — on start, after (re)connecting the socket, after a socket event (below), and every 2 minutes as a backup (every 15 seconds when there is no socket); with has_more true it asks again at once with the new last_seq. " +
      "An event is thin: { seq, type, action (created | updated | deleted), location (location number; null = the whole store), ids (the numbers of the rows that changed; null = too many to list, refresh everything of that type), data (e.g. { kind } for discounts), origin_device (the device number of the till that made the change; null = the dashboard / server), at }. It never carries the data itself: the till fetches those rows again through the usual APIs. A till skips the events whose origin_device is its own device (it already has the change). A type the till does not know = do a full sync (new types never break an old till). Several events for the same rows close together: handle them once (wait ~0.5 s and merge). A bulk request (items[]) gives one event per kind of change (1000 products repriced = one products.changed), and a long one sends what it did so far every ~2 s; more than 500 rows = ids null. " +
      "reset: true = the till is too far behind (it missed events older than 14 days, or the store's data was cleared): do a full sync, then save last_seq and carry on from there. A till's first start: a full sync, then save the last_seq of GET /sync/events (any after) — events after it are the changes since. " +
      "Who sees what: a manager / cashier gets the store-wide events and those of their own location; a store admin gets every event, or with locationId (number or UUID) the store-wide ones and that location's. last_seq always moves past the events of other locations too. Query: after (default 0), limit (1–500, default 200), locationId (store admin). Store admin, manager or cashier. " +
      `${SOCKET_GUIDE} ` +
      `Event Catalog: ${CATALOG}`,
    query: [
      { name: "after", default: "40", required: false },
      { name: "limit", default: "200", required: false },
      { name: "locationId", default: "", required: false },
    ],
    responses: [
      ok("OK", { reset: false, events: EVENTS, last_seq: 48, has_more: false }),
      { label: "200 — more to come (limit=2)", status: 200, body: { success: true, message: "OK", data: { reset: false, events: EVENTS.slice(0, 2), last_seq: 42, has_more: true } } },
      { label: "200 — nothing new", status: 200, body: { success: true, message: "OK", data: { reset: false, events: [], last_seq: 48, has_more: false } } },
      { label: "200 — reset (full sync)", status: 200, body: { success: true, message: "Full Sync Needed", data: { reset: true, events: [], last_seq: 48, has_more: false } } },
      { label: "400", status: 400, body: { success: false, message: "after must be a whole number of 0 or more" } },
    ],
  },
]

// ?ids= on the lists a till refreshes after an event: the endpoint ids of these docs entries.
export const IDS_FILTER_EPS = ["prod-list", "prod-stock", "cat-list", "customer-list", "sup-list", "staff-list", "order-history"]
export const IDS_FILTER_NOTE =
  " ids: only these rows — their short numbers, comma separated (ids=5,7,9; at most 200), as a sync event's ids give them (Real-time Sync). Every matching row comes on one page (page / limit are not used); the other filters still apply. An id missing from the reply = deleted, or not sold / not seen at this location: remove it from the till. On /products/stock the ids are product numbers: every stock row of those products and their variants."
