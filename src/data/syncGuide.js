/*
 * The "Information" dialog of GET /sync/events: the whole real-time sync design, written for the
 * Kotlin developer of the POS desktop app (and the AI assistant they paste it into). Markdown, so it
 * can be copied or downloaded as one file. The event table comes from SYNC_EVENTS: one source.
 */
import { SYNC_EVENTS } from "./realtimeDocs.js"

const cell = (text) => String(text).replace(/\|/g, "/")

const EVENT_TABLE = [
  "| type | who hears it | ids | what the POS does |",
  "|---|---|---|---|",
  ...SYNC_EVENTS.map(
    (event) =>
      `| \`${event.type}\` | ${event.scope === "store" ? "every till of the store (location null)" : "the tills of that location"} | ${cell(event.ids)} | ${cell(event.pos)} |`
  ),
].join("\n")

export const SYNC_GUIDE = `# Real-time Sync — POS Desktop (Kotlin) Integration Guide

This guide is the complete contract between the backend and the POS desktop app for real-time sync. Give it as-is to whoever (or whatever AI assistant) implements the POS side: everything the POS must do is here. Every path below is under the API base URL (\`https://<host>/api/v1\`) unless it says otherwise.

## 1. The idea in one minute

- Every change a till must know about (a product edited on the dashboard, stock sold on another till, a customer's balance, a staff member deactivated…) is saved on the server as an **event** with a number: \`seq\` = 1, 2, 3… per store, **never a gap**.
- An event is **thin**: it says *what kind of thing* changed and *which rows* (\`type\` + \`ids\`). It never carries the data. The POS fetches those rows again through the normal list APIs with \`?ids=\`.
- The server **pushes** each event the moment it is saved, over **Socket.IO** → the POS updates in about a second.
- The POS also **pulls** with \`GET /sync/events?after=<last_seq>\` → nothing is lost while the POS was offline, the socket dropped, or a message was missed.
- The POS keeps **one number** in its local database: \`last_seq\` (the last event it has handled). That is the whole state of sync.

So the POS needs three things:

1. A **socket listener** (a trigger: "something changed, here is what").
2. A **catch-up loop** over \`GET /sync/events\` (the source of truth; it alone moves \`last_seq\`).
3. An **event handler**: for each event type, call one list API with \`?ids=\` and upsert / delete rows in the local DB.

## 2. The event

\`\`\`json
{
  "seq": 42,
  "type": "stock.changed",
  "action": "updated",
  "location": 1,
  "ids": [1, 5],
  "data": null,
  "origin_device": 2,
  "at": "2026-12-04T10:02:00.000Z"
}
\`\`\`

| field | meaning |
|---|---|
| \`seq\` | the event's number in this store (1, 2, 3…, never a gap on the server) |
| \`type\` | what changed — see the Event Catalog (section 7) |
| \`action\` | \`created\` / \`updated\` / \`deleted\` (a hint only: the POS does the same refresh for all three) |
| \`location\` | location number for location-only events; \`null\` = the whole store |
| \`ids\` | the **numbers** (\`product_number\`, \`customer_number\`… — the same \`id\` the POS lists return) of the rows that changed; \`null\` = too many to list or not row-based: refresh the whole list of that type |
| \`data\` | extra hints for a few types: \`discounts.changed\` → \`{ kind: "order" / "bulk" / "bundle" }\`, \`store.settings.changed\` → \`{ part: "store" / "currency" / "tax_rates" }\`, \`license.changed\` → \`{ status, expires_at }\`; otherwise \`null\` |
| \`origin_device\` | the device number of the till that made the change; \`null\` = dashboard / server |
| \`at\` | when it was saved (UTC, ms) |

## 3. The catch-up API — GET /sync/events

\`GET /api/v1/sync/events?after=<last_seq>&limit=200\` with \`Authorization: Bearer <token>\`.

\`\`\`json
{ "success": true, "message": "OK",
  "data": { "reset": false, "events": [ /* events with seq > after, oldest first */ ], "last_seq": 48, "has_more": false } }
\`\`\`

- \`after\`: the POS's saved \`last_seq\` (0 on a brand-new till). \`limit\`: 1–500, default 200.
- \`last_seq\`: **save this** after the page's events are handled. It can be bigger than the last event's \`seq\` in the page (events of other locations are not shown to this till, but \`last_seq\` still moves past them).
- \`has_more: true\` → call again **at once** with the new \`last_seq\`, until \`has_more\` is false.
- \`reset: true\` → the till is too far behind (events are kept **14 days**) or the store's data was cleared. \`events\` is empty. Do a **full sync** (download everything again, as on first install), then save \`last_seq\` from this reply.
- A store admin's token may add \`locationId\` (number) to see one location's events; the till's own token already has its location, so normally leave it out.
- Who sees what: store-wide events go to every till; a location's events (stock, orders, refunds, batches, sessions, cash movements) go to that location's tills and the store admin.

**When to run the catch-up**

1. App start (after login / with the saved token).
2. Right after the socket connects or reconnects (on the \`hello\` message).
3. ~1–2 seconds after the **last** \`sync\` message of a burst (debounce).
4. Every **2 minutes** as a backup while the socket is connected; every **15 seconds** while it is not.
5. Never two at the same time (use one Mutex / single coroutine).

**A brand-new till** (or after \`reset\`): full sync first, then \`GET /sync/events?after=0&limit=1\` and save its \`last_seq\` (ignore the events) — everything after that number is a change since the full sync.

## 4. The socket — Socket.IO 4

- Library: \`io.socket:socket.io-client\` **2.x** (Java/Kotlin; compatible with a Socket.IO 4 server).
- URL: the server root **without** \`/api/v1\` (e.g. \`https://api.example.com\`), \`path = "/socket.io"\`, websocket transport.
- Auth: the same token the till uses for the API (the POS login \`token\`), in \`auth.token\`. The till's location comes from the token.

\`\`\`kotlin
val opts = IO.Options().apply {
    path = "/socket.io"
    transports = arrayOf(WebSocket.NAME)
    auth = mapOf("token" to token)
    reconnection = true            // the library reconnects by itself
}
val socket = IO.socket(SERVER_ROOT, opts)
\`\`\`

**Messages the server sends**

| message | payload | what the POS does |
|---|---|---|
| \`hello\` | \`{ last_seq, location, device }\` | right after connecting. Remember \`device\` (this till's device number, to skip its own events). Run the catch-up. |
| \`sync\` | one event (section 2) | skip if \`seq ≤ saved last_seq\` or \`origin_device == my device\`; else handle it **now** (refresh those ids), then schedule the catch-up in ~1–2 s. **Do not save \`last_seq\` from a socket message.** |
| \`kicked\` | \`{ reason }\` | the server closes the socket. **Do not reconnect.** Finish the sale on screen, then sign out / lock (section 6). |

**Why \`last_seq\` comes only from the catch-up**: the socket only delivers the events this till may see, so \`seq\` numbers jump (e.g. 41 → 44 because 42–43 were another location's). Only \`GET /sync/events\` can say "nothing was missed up to N".

**A refused connection** — \`EVENT_CONNECT_ERROR\` with \`err.data.status\`:

- \`401\` — bad / expired token, session ended, account or device deactivated → sign in again.
- \`403\` — not store staff, or license blocked → sign in again / show the license screen.
- \`404\` — the \`locationId\` sent is wrong.
- anything else (network) → the library retries by itself; meanwhile the 15-second catch-up keeps the till up to date.

## 5. Handling events (the event handler)

1. **Collect** the events to handle (a socket event, or a catch-up page).
2. **Skip** those with \`origin_device == my device\` (the till already has its own change) — but still move \`last_seq\` past them in the catch-up.
3. A bulk change on the dashboard (\`items[]\`) arrives merged: one event per kind of change, and a long request sends what it has done so far every ~2 s (so 1000 products repriced = a handful of \`products.changed\` events, not 1000). More than 500 rows in one event = \`ids: null\`.
4. **Group by type** and merge the ids (\`products.changed [2]\` + \`products.changed [5,7]\` → one call \`?ids=2,5,7\`). Wait ~0.5 s on the socket to merge a burst.
5. For each type, do what the Event Catalog says — usually **one call**: \`GET /<list>?ids=5,7,9\`:
   - every row in the reply → **upsert** into the local DB (replace the whole row);
   - every requested id **missing from the reply** → the row was deleted / deactivated / is not at this location → **delete or hide** it locally.
   - \`ids: null\` → refresh the whole list of that type (the same calls as the full sync for that type).
   - more than 200 ids → split into calls of 200 (\`?ids=\` takes at most 200).
6. An **unknown type** (a newer server) → do a full sync. New types never break an old POS.
7. After the page is handled and written to the local DB, **save \`last_seq\`** (in the same local transaction if possible). Handling an event twice is harmless (it is a refresh), so a crash before saving only repeats work.

**Lists that take \`?ids=\`** (numbers, comma separated, at most 200; every match on one page; other filters still apply):
\`/products\`, \`/products/stock\` (ids = product numbers → every stock row of those products and their variants), \`/categories\`, \`/customers\`, \`/suppliers\`, \`/staff\`, \`/orders\`. Their docs are the normal list entries in this app.

## 6. Security events (kicks, staff, devices, license)

\`kicked\` reasons and what to do (in the middle of a sale: let the cashier finish and pay — it is saved offline like any other — then act):

- \`"Signed out"\` — this session logged out → sign-in screen.
- \`"Account Suspended"\` — the signed-in staff member was deactivated, or their location switched off → sign-in screen.
- \`"Account deleted"\` → sign-in screen.
- \`"Session has ended. Sign in again."\` — signed out everywhere / password reset → sign-in screen.
- \`"Your role or location changed. Sign in again."\` → sign-in screen.
- \`"POS device is deactivated"\` → lock the till.
- \`"POS device moved to another location. Sign in again."\` → sign-in screen.

Delete the saved token on every kick; do **not** reconnect the socket until a new sign-in.

Cashiers sign in with a PIN on the till (no token of their own): \`staff.changed\` → \`GET /staff?ids=…\` keeps the offline PIN list right. If the cashier currently working is missing from the reply or \`is_active\` is false, end their work after the current sale.

\`license.changed\` (\`data.status\`): \`expired\` / \`suspended\` / \`revoked\` → block selling and say why (the API answers 403 from now on; the socket stays open so the renewal can reach the till). \`active\` / \`trial\` / \`pending\` → unblock and \`GET /licenses/current\`. The automatic nightly expiry does send this event, but a till that was offline should also check the license on start (as today).

## 7. Event Catalog

${EVENT_TABLE}

Paths are under \`/api/v1\`. "History open" = only if that screen is open; otherwise there is nothing to do (the next time the screen opens it loads fresh data).

## 8. Suggested Kotlin structure

\`\`\`kotlin
class SyncManager(
    private val api: PosApi,           // Retrofit / Ktor client, Bearer token
    private val db: LocalDb,           // Room / SQLDelight
    private val handlers: EventHandlers,
    private val scope: CoroutineScope,
) {
    private val catchUpLock = Mutex()
    private var myDevice: Int? = null
    private var socket: Socket? = null
    private var debounceJob: Job? = null

    fun start(serverRoot: String, token: String) {
        scope.launch { catchUp() }                       // 1. on start
        socket = IO.socket(serverRoot, IO.Options().apply {
            path = "/socket.io"; transports = arrayOf(WebSocket.NAME); auth = mapOf("token" to token)
        }).apply {
            on("hello") { args ->
                myDevice = (args[0] as JSONObject).opt("device") as? Int
                scope.launch { catchUp() }               // 2. after (re)connect
            }
            on("sync") { args -> onSocketEvent(SyncEvent.from(args[0] as JSONObject)) }
            on("kicked") { args -> onKicked((args[0] as JSONObject).getString("reason")) }
            on(Socket.EVENT_CONNECT_ERROR) { args -> onConnectError(args) }   // 401/403 → sign in
            connect()
        }
        scope.launch { while (isActive) { delay(if (socket?.connected() == true) 120_000 else 15_000); catchUp() } }
    }

    private fun onSocketEvent(e: SyncEvent) {
        if (e.seq <= db.lastSeq() || e.originDevice == myDevice) return
        scope.launch { handlers.apply(listOf(e)) }       // fast path: refresh now
        debounceJob?.cancel()
        debounceJob = scope.launch { delay(1500); catchUp() }   // 3. confirm + move last_seq
    }

    suspend fun catchUp() = catchUpLock.withLock {
        while (true) {
            val page = api.syncEvents(after = db.lastSeq(), limit = 200)
            if (page.reset) { fullSync(); db.saveLastSeq(page.lastSeq); return }
            handlers.apply(page.events.filter { it.originDevice != myDevice })
            db.saveLastSeq(page.lastSeq)
            if (!page.hasMore) return
        }
    }

    private fun onKicked(reason: String) {
        socket?.disconnect(); socket = null              // never reconnect after a kick
        // finish the current sale, delete the token, show sign-in / lock with the reason
    }
}

// EventHandlers.apply(events): group by type, merge ids, one ?ids= call per type,
// upsert rows in the reply, delete requested ids missing from the reply, ids == null → reload that list,
// unknown type → fullSync().
\`\`\`

## 9. Edge cases

- **Offline for a long time** (more than 14 days) → the catch-up answers \`reset: true\` → full sync. Shorter: the catch-up pages through everything (\`has_more\`), nothing is lost.
- **App closed or crashed in the middle of a sync** → \`last_seq\` was not saved for the unfinished page → on the next start the same events come again. Handling an event twice is safe (it is a refresh), so just handle them again.
- **Internet drops in the middle of a catch-up** → stop, keep the saved \`last_seq\`, try again on the next timer / reconnect. Never save a \`last_seq\` whose events were not written.
- **A price changes while the item is in the cart** → the lines already in the cart keep the price they were added with; an item added after the refresh gets the new price. Do not change a cart under the cashier's hands.
- **A product deleted / hidden while it is in the cart** → leave the cart line as it is and let the cashier finish; it disappears from search and the product grid only.
- **The signed-in staff member or the till is blocked in the middle of a sale** → \`kicked\` arrives; finish and save that sale first, then sign out / lock.
- **The sale screen must never wait for sync**: the catch-up and refreshes run in the background; a slow network only makes the update later.
- **Order of events**: always by \`seq\`, never by \`at\` (clocks differ).
- **Many events at once** (a bulk change): debounce ~0.5 s, merge ids per type, \`?ids=\` in pieces of 200.

## 10. Rules — do / don't

- ✅ Save \`last_seq\` only from \`GET /sync/events\`, after the events are written locally.
- ✅ Treat every event as "refresh these rows"; never assume the event carries data.
- ✅ An id missing from a \`?ids=\` reply = remove it locally.
- ✅ One catch-up at a time; \`has_more\` → keep going.
- ✅ \`reset: true\` or \`store.reset\` → full sync.
- ❌ Don't save \`last_seq\` from socket messages (seq numbers jump between locations).
- ❌ Don't reconnect after \`kicked\`.
- ❌ Don't call one API per id — use \`?ids=\` (one call for all ids of a type).
- ❌ Don't block the sale screen while syncing; sync runs in the background.

## 11. Test checklist (with a test store)

1. Edit a product's price on the dashboard → the POS shows the new price within ~1–2 s.
2. Sell on till A → till B (same location) shows the new stock; a till of another location does **not** get that \`stock.changed\`.
3. Turn the POS's network off, make 5 changes on the dashboard, turn it on → all 5 arrive (catch-up), in order.
4. Delete a product / customer on the dashboard → it disappears from the POS.
5. Deactivate the signed-in manager on the dashboard → \`kicked\` "Account Suspended" → sign-in screen; the socket does not reconnect.
6. Deactivate a cashier → their PIN no longer works on the POS.
7. Clear the store's data (super admin) → \`store.reset\` → the POS does a full sync.
8. Restart the server → the socket reconnects by itself, \`hello\` → catch-up, nothing lost.
9. A change made on this till does not make it refetch its own change (\`origin_device\`).
10. Reprice 1000 products from the dashboard (bulk) → a few merged events, the POS stays usable while it refreshes.
11. Put an item in the cart, change its price on the dashboard → the cart line keeps its price; adding it again uses the new one.
12. Close the app in the middle of a big catch-up, open it again → it continues and ends with the same data.
`
