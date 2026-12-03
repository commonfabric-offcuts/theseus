# Phone access through Tailscale

Theseus runs two IPv4 loopback listeners in one process. The Mac uses its
existing local address and session. The people listener has the configured
Tailscale HTTPS origin and requires a passkey session. Both use the same
database read lanes and command slots.

Keep external access closed until Multi-user 1a passes its security tests and
phone rehearsal. Nobody else joins the tailnet for Theseus before that gate.
The listener introduced here refuses people requests until its session and
sign-in routes are in place.

For the transition, leave the current `tailnet_origin` and Serve route in
place. Without `people_port`, the Mac listener starts independently of the
Serve status query and accepts the configured tailnet origin. Health shows
“Passkey sign-in for other devices isn't set up yet, so Tony's phone reaches
Theseus the way it does today (docs/tailnet-access.md).”
This keeps Tony’s phone on its current address until the separate phone
cutover. Save the current config and Serve route before that cutover. If the
phone check fails, restore both and restart on the single-door config.

When the people listener is ready, select a separate loopback port and a
tailnet HTTPS port. Keep each existing Serve route in place. Use the HTTPS
port in the origin when it differs from 443.

```sh
tailscale serve status --json
tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PEOPLE_PORT"
tailscale serve status --json
bin/aim-next-server --profile "$INSTANCE_PROFILE" --port "$LOCAL_PORT" \
  --people-port "$PEOPLE_PORT" --tailnet-origin "$TAILNET_ORIGIN"
```

The route must be tailnet-only with Funnel off. The configured HTTPS origin
must forward its root to the people port alone. Keep all additional routes
away from the two listener ports. Startup reads Serve's configuration and
checks that the two listeners refuse each other's hosts and origins before
reporting ready. The Mac listener accepts its loopback host and never serves
the tailnet hostname. The people listener refuses the Mac bearer.

For a deploy configuration use `people_port` with `tailnet_origin`. Supply
both values before stopping the existing process. A local-only installation
uses `--port` with its existing profile. Reload the Mac when its process
restarts to pick up its new local token. Keep its browser journal on the
existing local origin.

Check the people URL from a phone connected to the tailnet. Follow
[device-evidence.md](device-evidence.md) for the phone check. To take down
only the people's forwarding endpoint, use `tailscale serve --https="$HTTPS_PORT" off`.
