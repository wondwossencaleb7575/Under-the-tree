# Under the Tree: Phase 4 performance measurements
date: 2026-12-17T20:09:42.354Z
node: v22.23.5 · 4 CPU (Intel(R) Xeon(R) Processor @ 2.10GHz) · 16 GiB RAM · linux
database: PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1) on x86_64-pc-linux-gnu on the same machine · fsync=off max_connections=200 shared_buffers=16384 synchronous_commit=on
app: real Express app over HTTP on 127.0.0.1, pool max from config, statement_timeout 5 s
repeats per measurement: 25

background data: 2,000 other trees with 20 gifts each (40,000 gifts)

## Public tree (before the reveal)
| gifts on tree | GET /tree/:slug | HTML size | GET /api/trees/:slug | count query (EXPLAIN ANALYZE) |
|---:|---|---:|---|---|
| 0 | p50 4.8 ms · p95 10.9 ms · max 18.8 ms | 38,981 B | p50 2.8 ms · p95 3.1 ms · max 3.5 ms | 0.02 ms, Index Only Scan |
| 1,000 | p50 4.9 ms · p95 6.8 ms · max 7.3 ms | 114,637 B | p50 3.2 ms · p95 4.6 ms · max 5.0 ms | 0.16 ms, Index Only Scan |
| 10,000 | p50 5.9 ms · p95 9.5 ms · max 14.1 ms | 113,897 B | p50 4.2 ms · p95 5.1 ms · max 5.2 ms | 1.96 ms, Index Only Scan |
| 50,000 | p50 10.2 ms · p95 16.9 ms · max 23.0 ms | 115,554 B | p50 7.1 ms · p95 9.0 ms · max 9.4 ms | 6.62 ms, Index Only Scan |

## Gift submission (POST /send/:slug, JSON, distinct senders)
| gifts already on tree | sequential latency |
|---:|---|
| 0 | p50 6.5 ms · p95 11.0 ms · max 14.9 ms |
| 1,000 | p50 6.4 ms · p95 7.9 ms · max 12.5 ms |
| 10,000 | p50 8.3 ms · p95 9.7 ms · max 15.5 ms |
| 50,000 | p50 14.1 ms · p95 18.1 ms · max 21.0 ms |

concurrent burst: 20 gifts at once to one tree (50,025 gifts): 20/20 answered 201, stored 20, wall 118.4 ms, per request p50 90.1 ms · p95 109.2 ms · max 109.2 ms
concurrent burst: 50 gifts at once to one tree (50,045 gifts): 50/50 answered 201, stored 50, wall 244.4 ms, per request p50 200.5 ms · p95 221.9 ms · max 225.8 ms

## Owner after the reveal (database functions, as the app role, over the pool)
| gifts | summary (reveal check + counts) | boxes page 1 | boxes last page | one gift | open one gift | memory book page 1 (all opened) | GET /my-tree/open |
|---:|---|---|---|---|---|---|---|
| 0 | p50 0.9 ms · p95 1.4 ms · max 1.9 ms | p50 0.9 ms · p95 1.2 ms · max 1.8 ms | p50 1.0 ms · p95 1.2 ms · max 1.3 ms | p50 1.1 ms · p95 1.4 ms · max 1.7 ms | p50 0.7 ms · p95 1.3 ms · max 1.6 ms | p50 1.3 ms · p95 2.9 ms · max 3.0 ms | p50 5.6 ms · p95 10.2 ms · max 10.6 ms |
| 1,000 | p50 0.6 ms · p95 0.8 ms · max 0.9 ms | p50 1.0 ms · p95 1.4 ms · max 1.6 ms | p50 1.6 ms · p95 2.5 ms · max 3.0 ms | p50 0.8 ms · p95 1.2 ms · max 1.2 ms | p50 0.8 ms · p95 1.1 ms · max 1.3 ms | p50 1.2 ms · p95 1.5 ms · max 2.3 ms | p50 6.8 ms · p95 8.8 ms · max 9.2 ms |
| 10,000 | p50 1.3 ms · p95 1.8 ms · max 1.9 ms | p50 0.6 ms · p95 0.8 ms · max 1.1 ms | p50 11.5 ms · p95 13.2 ms · max 16.3 ms | p50 0.6 ms · p95 0.8 ms · max 1.3 ms | p50 0.5 ms · p95 0.8 ms · max 0.9 ms | p50 1.0 ms · p95 1.8 ms · max 2.1 ms | p50 8.0 ms · p95 9.2 ms · max 9.5 ms |
| 50,000 | p50 4.3 ms · p95 5.9 ms · max 10.7 ms | p50 0.7 ms · p95 1.0 ms · max 1.2 ms | p50 63.7 ms · p95 68.3 ms · max 73.8 ms | p50 1.0 ms · p95 1.3 ms · max 1.4 ms | p50 0.8 ms · p95 1.1 ms · max 1.2 ms | p50 1.2 ms · p95 1.5 ms · max 2.8 ms | p50 20.5 ms · p95 23.6 ms · max 25.1 ms |

## Moderation queue
1,000 open gift reports + 1,000 open tree reports: oldest-50 gift reports query 0.04 ms (Index Scan)

## Deletion (owner deletes a tree; gifts, sessions, events and reports go with it)
| gifts | owner_delete_tree |
|---:|---|
| 50,000 | 356.5 ms (deleted) |
| 10,000 | 81.5 ms (deleted) |
| 1,000 | 8.5 ms (deleted) |
| 0 | 1.4 ms (deleted) |

## Retention purge (P4-02 scenario: 2,000 trees × 100 gifts reach their deletion date)
gifts in the database before: 240,000
day 1: submission fingerprints: 101 batch calls (2,000 rows per kind per call), total 6945.7 ms, slowest call 87.6 ms (limit 5,000 ms)
day 30: network codes: 101 batch calls (2,000 rows per kind per call), total 6812.7 ms, slowest call 146.0 ms (limit 5,000 ms)
31 March: trees and gifts deleted: 121 batch calls (2,000 rows per kind per call), total 4749.8 ms, slowest call 108.3 ms (limit 5,000 ms)
gifts left after 31 March: 0
