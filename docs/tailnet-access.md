# Phone access through Tailscale

Theseus runs two IPv4 loopback listeners in one process. The Mac uses its
existing local address and session. The people listener has the configured
Tailscale HTTPS origin and requires a passkey session. Both use the same
database read lanes and command slots.

Keep external access closed until Multi-user 1a passes its security tests and
phone rehearsal. Nobody else joins the tailnet for Theseus before that gate.
Without a people session, `/` serves the sign-in page with no bearer. Setup
opens at `/setup` with the secret in the fragment. Both pages fetch the
challenge before the tap, so the browser can start the passkey prompt from the
person's gesture. Making a passkey leaves the browser signed out until the
person chooses Continue with your passkey. Public assets have no session data.
The four JSON POST endpoints require the configured people
Origin and have listener-wide rate limits.

| Path | Request | Response |
| --- | --- | --- |
| `/api/auth/setup/options` | `setup_token` from the link fragment | `challenge_id`, WebAuthn `options`, `person_name` and `expires_ms` |
| `/api/auth/setup/verify` | `setup_token`, `challenge_id`, `credential` | `enrolled` |
| `/api/auth/sign-in/options` | Empty JSON object | `challenge_ticket` and WebAuthn `options` |
| `/api/auth/sign-in/verify` | `challenge_ticket`, `credential`, optional `return` | Session cookie and a relative `location` |

Sign-in can return to `/` or `/?topic=…&message=…`. The topic and optional
message identifiers are checked without looking up either record. The session
cookie has the `__Host-` prefix, `Path=/`, `Secure`, `HttpOnly` and `SameSite=Lax`.
The signed-in document's bearer is specific to that cookie's session and to
the running server. Authenticated page responses use `no-store` and `no-referrer`.
Before admitting people, reserve the HTTPS hostname for services trusted with
the session cookie. Browsers send host-only cookies to HTTPS ports on the same
hostname. A separate port beside a different application on that host still
shares the cookie boundary.

Protected people API reads and writes check both the session cookie and the
bearer. The build stamp at `/api/build` and the sandbox document at
`/interactive-html` use the live session cookie for browser boot and navigation.
The PDF form carries its bearer in the form and still needs the same cookie.
The verified actor is used for bootstrap, views, commands, agent invitations,
attachments and phone check. Shared reads are keyed by actor and session.
Health, Releases and the tools list retain their instance-wide scope in 1a.
The person's name in the rail opens Sign out. `POST /api/auth/sign-out` takes
an empty JSON object and the same cookie and bearer. It ends that session and
clears its cookie.

If a people session ends while a page is open, the sign-in bar stops live
updates and new requests. The composer keeps its writing on the device under
the original instance and actor. If the browser has a session for another
person, the old page hides that person's protected content and leaves the
sign-in action. Only the original author can restore the parked writing.

The people WebSocket requires the session cookie, the session bearer in its
offered subprotocols and the configured Origin. A stream checks its session
on every wake and stops at idle or absolute expiry even with no new commits.
It reads the outcome stamp of its person. The Health light still describes
the instance. The two listeners share 16 stream and 64 active connection slots.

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
