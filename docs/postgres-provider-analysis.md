# Postgres provider analysis

> Written 2026-12-17 for open question 1 of the
> [multi-person agent API PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md):
> which hosted Postgres, and where. Built only from the providers' and
> Cloudflare's published pricing pages, limits and docs, all read on
> 2026-12-17. No account was created, nothing was spent and nothing was
> benchmarked. All prices are US dollars; a month is 730 hours.

## Recommendation

**Neon, Launch plan, a fixed 0.25 CU compute with scale-to-zero turned off,
in `aws-us-east-1`.** The Worker uses the placement hint `aws:us-east-1`. The
Hyperdrive configuration uses Neon's direct (not `-pooler`) connection string,
with query caching turned off.

It rests on three facts:

1. **Cheapest always-on option at the volumes expected.** $19.35 a month
   against Supabase Pro's $25.00, and it stays cheaper while stored data is
   under about 22 to 29 GB.
2. **No connectivity risk.** Hyperdrive reaches it with the direct string.
   Supabase Pro's direct connection is IPv6 only, and Cloudflare does not
   document Hyperdrive reaching IPv6-only origins, so Supabase may need its
   $4 a month IPv4 add-on.
3. **Room to grow without a restart.** Neon autoscales; a Supabase resize is
   a planned restart. Neon allows 112 connections at 0.25 CU against 60 on
   Supabase Micro.

What would change the answer:

- **Retained data past about 25 GB** (for example 1M turns a month with no
  retention policy). Supabase bills provisioned disk at $0.125/GB against
  Neon's $0.35/GB of data, so at 1M turns month 12 costs about $62 on
  Supabase and $100 on Neon. Deleting or archiving old events keeps Neon
  cheaper.
- **Needing Supabase's other products** (Auth, Storage, Realtime).
- **Most users outside the US.** Both providers offer eu-central-1,
  eu-west-2, ap-southeast-1, ap-southeast-2 and sa-east-1.
- **Write bursts near the compute's limits.** Neon publishes no CPU or IOPS
  figure for 0.25 CU. One size up is 0.5 CU (+$19.34).

## Summary

| | Neon | Supabase |
|---|---|---|
| Cheapest always-on setup | Launch plan, fixed 0.25 CU (1 GB RAM), scale-to-zero off | Pro plan, Micro compute (1 GB RAM, shared CPU) |
| Always-on monthly cost | $19.35 plus storage | $25.00 (plus $4.02 if the IPv4 add-on is needed) |
| 10k / 100k / 1M turns, month 1 | $19.39 / $19.74 / $23.25 | $25.00 / $25.00 / $27.38 |
| 10k / 100k / 1M turns, month 12, no retention policy | $20.16 / $27.44 / $100.25 | $25.00 / $27.38 / $62.44 |
| Works with Hyperdrive | Yes, with the direct string | Yes, with the direct string, which is IPv6 only on Pro |

## Always-on cost

**Neon.** The Free plan does not work: scale-to-zero is fixed at 5 minutes
and cannot be turned off, and its 100 CU-hour cap is below the 182.5 an
always-on 0.25 CU needs. The Launch plan has no minimum; compute is $0.106
per CU-hour, and scale-to-zero ("after 5 min, can be disabled") must be
switched off. 0.25 CU x 730 h = 182.5 CU-h = $19.35. Storage is $0.35 per
GB-month of data, instant restore $0.20 per GB-month of change history
(1-day window by default), and 500 GB of egress is included.

**Supabase.** The Free plan pauses a project after a week of inactivity.
Pro is $25 a month and "projects on paid plans aren't paused for
inactivity". Micro compute (730 h x $0.01344 = $9.81) is covered by Pro's
$10 compute credit. 8 GB of disk is included, then $0.125 per GB-month of
provisioned size; 250 GB of egress is included.

## Cost of the write load

Assumptions: a store transaction of about 5 statements; 3 to 10 finished
items per turn (6 typical), each one insert; one lease renewal every 5
seconds (6 for a 30-second turn, 24 for a 2-minute one); a release
transaction; so about 21 statements per typical turn and 43 at worst. About
20 KB stored per turn. No events deleted. Neither provider charges per
request or per connection, and Hyperdrive charges nothing for queries on
Workers Paid (the Workers Free plan allows 100,000 Hyperdrive queries a day,
which 100k and 1M turns a month exceed).

| Turns a month | Statements a month | Average statements a second | Data growth a month |
|---|---|---|---|
| 10k | 0.21M to 0.43M | 0.08 to 0.16 | 0.2 GB |
| 100k | 2.1M to 4.3M | 0.8 to 1.6 | 2 GB |
| 1M | 21M to 43M | 8 to 16 | 20 GB |

Neon costs about $19.35 + $0.35 x S, where S is GB stored. Supabase costs
about $24 + $0.139 to $0.1875 x S, depending on how much empty disk it has
provisioned (its disk grows by 50% when 90% full). They cost the same at S
of about 22 to 29 GB.

## Fit with Hyperdrive

These hold for both providers, and the store is written to them:

- **Hyperdrive pools in transaction mode.** A transaction stays on one origin
  connection, so `BEGIN ... SELECT ... FOR UPDATE ... COMMIT` works, and row
  locks end at `COMMIT`. Session-level advisory locks and `LISTEN/NOTIFY` do
  not work.
- **Keep transactions short.** A transaction held for a whole turn pins one
  origin connection per running turn. So the lease lives in the session row:
  a token and an expiry, renewed by one conditional `UPDATE ... WHERE
  lease_token = $1`, using the database's clock.
- **Turn off Hyperdrive's query cache for this configuration.** Reads are
  cached for 60 seconds by default and writes do not invalidate the cache,
  so a cached session load could return a stale lease or miss events.
- **node-postgres 8.16.3 or later, with a new `Client` per request.**
- **Use the direct connection string**, not the provider's own pooler
  (Neon's `-pooler` host, Supabase's Supavisor or PgBouncer), which would
  pool twice.
- Hyperdrive limits a statement to 60 seconds and closes idle connections
  after 10 minutes. Set its origin connection limit below the database's
  (112 on Neon 0.25 CU, 60 on Supabase Micro); the number is the team's.

## Regions and placement

Neon (AWS): us-east-1, us-east-2, us-west-2, eu-central-1, eu-west-2,
ap-southeast-1, ap-southeast-2, sa-east-1. Supabase (AWS): the same and
more. Every region on both lists is an AWS region, so a Worker can target it
with a placement hint such as `placement.region = "aws:us-east-1"`.
Placement applies to `fetch` handlers. It matters here because a store
transaction is several sequential round trips: Cloudflare puts each at 20 to
30 ms from far away and 1 to 3 ms when placed beside the database.

## What would break "a session costs nothing to start or wake"

- Neon's Launch plan suspends after 5 idle minutes by default. Turn
  scale-to-zero off and set a 0.25 CU minimum.
- Either Free plan, for the reasons above.
- Hyperdrive's 10-minute idle timeout means the first query after a quiet
  period pays for a new origin connection, on either provider.

## Sources

- Neon pricing: https://neon.com/pricing
- Neon plans: https://neon.com/docs/introduction/plans
- Neon scale to zero: https://neon.com/docs/introduction/scale-to-zero
- Neon connection pooling: https://neon.com/docs/connect/connection-pooling
- Neon regions: https://neon.com/docs/introduction/regions
- Neon with Hyperdrive: https://neon.com/docs/guides/cloudflare-hyperdrive
- Supabase pricing: https://supabase.com/pricing
- Supabase compute and disk: https://supabase.com/docs/guides/platform/compute-and-disk
- Supabase compute usage: https://supabase.com/docs/guides/platform/manage-your-usage/compute
- Supabase disk size: https://supabase.com/docs/guides/platform/manage-your-usage/disk-size
- Supabase database size: https://supabase.com/docs/guides/platform/database-size
- Supabase IPv4 add-on: https://supabase.com/docs/guides/platform/manage-your-usage/ipv4
- Supabase connecting: https://supabase.com/docs/guides/database/connecting-to-postgres
- Supabase regions: https://supabase.com/docs/guides/platform/regions
- Hyperdrive with Neon: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/neon/
- Hyperdrive with Supabase: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/
- Hyperdrive connection pooling: https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/
- Hyperdrive connection lifecycle: https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/
- Hyperdrive query caching: https://developers.cloudflare.com/hyperdrive/concepts/query-caching/
- Hyperdrive limits: https://developers.cloudflare.com/hyperdrive/platform/limits/
- Hyperdrive pricing: https://developers.cloudflare.com/hyperdrive/platform/pricing/
- Workers placement: https://developers.cloudflare.com/workers/configuration/placement/
