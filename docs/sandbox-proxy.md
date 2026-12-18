# Outbound HTTPS through the sandbox proxy

**Read this whenever an outbound HTTPS request fails in an agent sandbox with an
error that does not look like a network error** — an assertion inside a HTTP
client, an aborted stream, or a bare `403` from something that should not be
returning `403`.

Agent sandboxes route outbound HTTPS through a local CONNECT proxy
(`HTTPS_PROXY`) whose CA is trusted by the image. Two distinct failures come out
of that arrangement, and they need different fixes.

## Diagnose first

The proxy reports its own state, including the last hosts it refused:

```bash
curl -sS "$HTTPS_PROXY/__agentproxy/status"
```

`recentRelayFailures` names the exact host and the reason, which is faster and
more reliable than reading a stack trace. `noProxy` lists the hosts already
dialled directly.

## Failure 1 — the host is not permitted by the network policy

The gateway answers the CONNECT with `403` and every client reports it in its own
dialect:

```
curl: (56) CONNECT tunnel failed, response 403
```
```
✘ [ERROR] Failed to start the remote proxy session.
          Error reloading remote server: Proxy response (403) !== 200 when HTTP Tunneling
```

The second is `wrangler dev` trying to reach Cloudflare for a binding it serves
remotely. The self-host template's one active binding, the Worker Loader, runs
locally, and so does Hyperdrive if uncommented, so `pnpm dev` should not need
it; if it appears, a binding with no local mode was added to `wrangler.jsonc`. See
[the development environment guide](dev-environment.md#5-run-the-server-on-workers-locally).

The general fix is to widen the environment's network policy — the host list is
in [the sandbox environment](sandbox.md#network-access). Do not work around a
policy denial by disabling TLS verification or unsetting `HTTPS_PROXY`.

## Failure 2 — the client breaks on the tunnel

The host is permitted, `curl` reaches it, and one specific client still fails.
`undici`, the HTTP client inside Node's `fetch` and wrangler, can abort
mid-stream on the CONNECT tunnel with an internal assertion rather than an
error:

```
AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
  assert(!this.paused)
    at Parser.finish (.../undici/lib/dispatcher/client-h1.js:368:5)
```

It shows up on large downloads: it was first seen on a 125 MB binary fetched
from `github.com` during `pnpm install`, for a dependency the repository no
longer has. `curl` streamed the same file through the same proxy without
complaint, so the tunnel is not the problem in itself.

The fix is to let that host bypass the proxy and dial directly, which is
CA-trusted and works. For the current shell:

```sh
for host in github.com objects.githubusercontent.com; do   # the host(s) that failed
  case ",$no_proxy," in *",$host,"*) ;; *) export no_proxy="${no_proxy:+$no_proxy,}$host" ;; esac
  case ",$NO_PROXY," in *",$host,"*) ;; *) export NO_PROXY="${NO_PROXY:+$NO_PROXY,}$host" ;; esac
done
```

With those exported, retry the command that failed.

The persistent list lives in `/etc/profile.d/zz-avalon-noproxy.sh`, written by
the environment setup script in [the sandbox environment](sandbox.md#setup-script)
and sourced by both login and interactive shells. To make a new host permanent,
add it there and tell whoever maintains the environment; a session export alone
disappears with the container.
