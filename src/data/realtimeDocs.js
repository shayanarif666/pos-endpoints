/*
 * Real-time sync (Phase 1): the catch-up API and the Event Catalog. Every change a till must hear
 * about is saved as an event with a number (seq: 1, 2, 3… per store, no gaps); a till keeps the last
 * seq it handled and asks for what came after. Later phases push the same events over a socket.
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
    pos: "GET /products/:id for each id and replace that product with its variants; deleted = hide it.",
  },
  {
    type: "stock.changed",
    scope: "location",
    actions: ["updated"],
    ids: "product numbers (a variant's stock names its product)",
    pos: "Refresh the qty of those products at this location (GET /products/:id, or GET /product-stocks?locationId=).",
  },
  {
    type: "discounts.changed",
    scope: "store",
    actions: ["created", "updated", "deleted"],
    ids: "the discount numbers of data.kind: order = /discounts, bulk = /bulk-discounts, bundle = /bundle-discounts",
    pos: "GET that list again (or GET /order-discounts for every discount of a cart).",
  },
]

const CATALOG = SYNC_EVENTS.map(
  (event) => `${event.type} — ${event.scope === "store" ? "every till of the store (location null)" : "the tills of that location"}; action ${event.actions.join(" | ")}; ids = ${event.ids}. The till: ${event.pos}`
).join(" • ")

const EVENTS = [
  { seq: 41, type: "products.changed", action: "updated", location: null, ids: [2], data: null, origin_device: null, at: at(1) },
  { seq: 42, type: "stock.changed", action: "updated", location: 1, ids: [1, 5], data: null, origin_device: 2, at: at(2) },
  { seq: 43, type: "discounts.changed", action: "created", location: null, ids: [3], data: { kind: "bulk" }, origin_device: null, at: at(3) },
  { seq: 44, type: "products.changed", action: "deleted", location: null, ids: [7], data: null, origin_device: null, at: at(4) },
]

const ok = (message, data) => ({ label: "200 OK", status: 200, body: { success: true, message, data } })

export const SYNC_EPS = [
  {
    id: "sync-events",
    tag: "sync",
    method: "GET",
    path: "/api/v1/sync/events",
    summary: "Sync Events (catch-up)",
    description:
      "Real-time sync: the changes of the store since the till's last one. Every change a till must hear about is an event numbered seq (1, 2, 3… per store, never a gap). The till saves the last seq it handled (last_seq of the reply, kept in its local database) and asks GET /sync/events?after=<that seq> — on start, after reconnecting, and every 15 seconds; with has_more true it asks again at once with the new last_seq. " +
      "An event is thin: { seq, type, action (created | updated | deleted), location (location number; null = the whole store), ids (the numbers of the rows that changed; null = too many to list, refresh everything of that type), data (e.g. { kind } for discounts), origin_device (the device number of the till that made the change; null = the dashboard / server), at }. It never carries the data itself: the till fetches those rows again through the usual APIs. A till skips the events whose origin_device is its own device (it already has the change). A type the till does not know = do a full sync (new types never break an old till). Several events for the same rows close together: handle them once (wait ~0.5 s and merge). " +
      "reset: true = the till is too far behind (it missed events older than 14 days, or the store's data was cleared): do a full sync, then save last_seq and carry on from there. A till's first start: a full sync, then save the last_seq of GET /sync/events (any after) — events after it are the changes since. " +
      "Who sees what: a manager / cashier gets the store-wide events and those of their own location; a store admin gets every event, or with locationId (number or UUID) the store-wide ones and that location's. last_seq always moves past the events of other locations too. Query: after (default 0), limit (1–500, default 200), locationId (store admin). Store admin, manager or cashier. " +
      `Event Catalog: ${CATALOG}`,
    query: [
      { name: "after", default: "40", required: false },
      { name: "limit", default: "200", required: false },
      { name: "locationId", default: "", required: false },
    ],
    responses: [
      ok("OK", { reset: false, events: EVENTS, last_seq: 44, has_more: false }),
      { label: "200 — more to come (limit=2)", status: 200, body: { success: true, message: "OK", data: { reset: false, events: EVENTS.slice(0, 2), last_seq: 42, has_more: true } } },
      { label: "200 — nothing new", status: 200, body: { success: true, message: "OK", data: { reset: false, events: [], last_seq: 44, has_more: false } } },
      { label: "200 — reset (full sync)", status: 200, body: { success: true, message: "Full Sync Needed", data: { reset: true, events: [], last_seq: 44, has_more: false } } },
      { label: "400", status: 400, body: { success: false, message: "after must be a whole number of 0 or more" } },
    ],
  },
]
