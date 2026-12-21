# Lead Desk incident report

Run `npm test` on Node 22.13 or newer. The original test command treated the test directory as a module on Node 22.23.1. After correcting discovery, all four original tests passed. At commit c827ca0, `TZ=UTC npm test` reproduced six failures before the application changes.

## 1. Which day did the digest cover?

At 09:00 IST on 1 January, the digest should cover 31 December. I inserted four leads around the two midnights. On a UTC host the email included the last millisecond of 31 December but missed the first. I couldn't reproduce a missing late-night row with the supplied UTC timestamps.

The start used the host's midnight while the end specified India time. A Mumbai deployment alone doesn't set the process time zone. Both boundaries now use India time. The query includes the start and stops before the next midnight. The test checks names in the email as well as the count.

## 2. A fresh API instance reported zero

A row already in SQLite counted as zero. Each Express instance kept its own total and reset it only on the next submission. The stats route now counts persisted timestamps in today's IST window using a date index. Inserts and reads use the same clock. The test starts with an external write, adds a form submission and advances to midnight without another write.

## 3. A list of 400 leads took 602 statements

The fixture has 200 assigned leads. Authentication and the list cost two queries, then the route looked up 200 owners and counted notes 400 times. At the README's estimated 10 ms per round trip, that's about six seconds of network time alone.

A left join keeps unassigned leads. An indexed count inside the same SQL statement avoids a separate network call for each lead. The test counts prepared statements and checks owner names, missing owners and zero and multiple notes. The same request now prepares two statements including authentication.

## 4. A manager could read another team's leads

The access helper gave managers admin scope. Detail and note routes checked only whether the ID existed. All three now apply the same visibility rule. An inaccessible ID returns 404. The scheduler still emails the sales head, but its HTTP response contains only the date and count so it can't leak the full list.

The tests exercise admin, manager and member access to assigned, unassigned and cross-team leads. In Chrome, the seeded Sales manager saw 266 Sales rows and the Accounts manager saw 134 Accounts rows. The demo still trusts the user selector. A real deployment needs authenticated identity and restricted scheduler access.

## 5. Old notes appeared blank

Migration 003 added a nullable column, then copied text only where that new column already had a value. The detail route reads the new column. Migration 004 copies the old body only into null content, preserving later edits. The seed script also writes both fields because it inserts after migrations run.

The upgrade test recreates the missing and edited values, runs the repair twice and reads the notes through the API. Migrations 001 through 003 remain unchanged.

## 6. Two taps created two receipts

Two simultaneous requests with the same form ID returned different lead IDs. Both awaited email before inserting, and SQLite allowed duplicate keys.

Migration 006 keeps the earliest ID for each key and clears the redundant keys without deleting leads or their notes. The unique index decides which insert wins. Only that request sends mail. A retry returns the existing ID. The form disables Send while waiting. Separate keys and submissions without keys remain independent.

Tests cover concurrent and sequential retries, actual outbox counts and an upgrade with historical duplicates. This prevents duplicate sends for a key. If the provider fails after insertion, a retry won't resend. Reliable delivery would require a durable delivery queue with provider-side deduplication.

## Additional checks

A retry with a changed message returned 200 and discarded the edit. The API now compares the original fields before returning a receipt. A mismatch returns 409. The form keeps the edit, explains the conflict and assigns a fresh key for a deliberate second submission. Fields stay disabled during the request so a late response cannot clear newer edits.

The API also accepted an email consisting of a single @ and threw a TypeError on numeric note text. It now checks for nonempty parts around one @ with no spaces, and checks the note type before trimming. Invalid inputs return 400. The note editor keeps the lead and draft visible after a failed save.
