# Retained first-use operations

This is the operator procedure for one separately configured Theseus instance.
The operator installs and starts services as separate steps. A local activation receipt supplies the
actual paths, revision, port, IDs and results. Existing AIM remains available;
no migration, legacy data access or legacy wake-route change is part of setup.

For a new delivery team, select the portable [build-master role](seats/build-master.md) and its [short shipping agreement](how-we-ship.md) before native provisioning.

## Prepare one instance

Use a new canonical private root outside the repository's temporary test data.
Record the selected database, authority, instance ID, actor IDs, profiles and
operation IDs before their respective acts. Preserve incomplete artifacts;
never adopt a directory because it looks empty or retry setup with invented
identities after an uncertain result.

Use a dedicated source checkout under a private parent. For a managed Mac
installation, [build the pinned SQLite extension](tools.md#guarded-sqlite-runtime)
once. Supply its output directory when creating the team. Stop any services
sharing this checkout parent before installing the extension.

```sh
bin/aim-next-admin bootstrap --sqlite-build /absolute/verified-build \
  --roster /absolute/team.json \
  --destination /absolute/new-instance --origin https://board.example.ts.net \
  --codex-executable /absolute/codex --template builder=/absolute/private-codex-home
```

With `--sqlite-build`, bootstrap checks the reviewed output, installs it
beside the physical checkout if absent, and starts a new isolated interpreter
to load it. It verifies the managed runtime before creating the destination.
A failed check stops setup. The install survives a later refusal and never
replaces an existing binding. Bootstrap also stages the same binding for the
new instance’s runner snapshots. Omit the flag to use an existing installation.
With no installation and no flag, an unmanaged checkout creates a DELETE
database even if its system SQLite reports a recent version.

The version 1 roster is JSON. It describes the team independently of this
Mac's Codex executable, private signed-in homes, and board origin. Instance
and outcome IDs use up to 64 ASCII letters, digits, dots, underscores or
hyphens and start with a letter or digit.

```json
{
  "v": 1,
  "instance_id": "workshop",
  "owner": {"id": "mira", "name": "Mira"},
  "outcomes": [{"id": "release-work", "title": "Release work"}],
  "pipeline": {"outcome": "release-work", "title": "Releases", "ships_in_releases": true},
  "agents": [{
    "name": "Harbor Builder",
    "color": "blue",
    "harness": "codex",
    "template": "builder",
    "model": "gpt-6.2-sol",
    "effort": "medium",
    "roles": ["build"],
    "outcomes": ["release-work"],
    "prompt": "Build the next item and record its verification.",
    "skills": ["theseus-team-assessment"]
  }]
}
```

The owner owns every listed outcome. Each outcome may supply a purpose and a
`reach` or `keep` kind, and each agent joins its listed outcomes. The first one
records the invitation. The pipeline uses normal Core settings, with optional
`title`, `unit_one`, `unit_many`, `sized`, and `ships_in_releases`. Agent IDs
follow Core's invitation naming rule. Color sets the owner's normal color
choice. Roles and current prompts are saved in Core, with a read instruction
with an absolute path for each listed repository skill. The exact roster remains a private portable
record in the new directory.

Each Codex agent requires a named template mapped by a repeatable
`--template NAME=/absolute/private-home` argument. Its model and effort can be
omitted to use the selected host's defaults. The command runs the hosted
provisioning path to start, persist and pin its thread using that signed-in
home. Bootstrap checks the account once per selected home before creating
the destination, and the host checks it again when provisioning each seat.
Core delivers any saved standing prompt to a seat without a repository
role file on its first work delivery. A roster may also name a `claude-code` or `carbon` agent. It receives a profile and
setup records for its own watcher. Its harness settings stay in the roster.
The optional agent fields are color, model, effort, roles, prompt and skills.
Older version 1 rosters can still provide `triage` and `filing` for Intake
or `design` for Design, whose role key is `preview`. Bootstrap skips the
retired `coordinate` role.
Specify `template` only for a hosted Codex agent.

The destination must be new and absolute. The command writes new private
profiles for the owner and all seats, a private `owner-setup.json` with the
fresh enrollment link, and `routes.json` for the runner. It prints the receipt
paths and the new identities. It starts no server or persistent runner.
A refusal after creating the directory leaves the roster and partial
artifacts in place. For a hosted provisioning refusal, `provision-refusal.json`
names earlier provisioned threads and any identified thread from the refused
step. Inspect that result before choosing a new destination.
Use the operator's separate server and runner start procedure below.

### Updating a standalone instance

Stop the server, supervisor, runner and other users of the instance. Verify
a recovery backup first. Put the reviewed update in the configured clean Git
checkout. [Install the managed binding](tools.md#guarded-sqlite-runtime) for
the checkout and any runner snapshots before updating. Use the same instance
configuration as for [startup](tools.md) and run from that checkout:

```sh
/usr/bin/python3 -IB tools/setup_instance.py --config /absolute/instance.json update
```

This invokes the deployment runtime check for the selected commit, service
Python and runner source, then runs the bound admin migration. It neither
fetches code nor restarts services. A retained runner snapshot that needs
replacement requires the normal deployment procedure. Require a successful
migration receipt with `journal_mode` set to `wal` before restarting. On
refusal or an unconfirmed result, stay stopped and preserve all sidecars.
For a rollback to system SQLite, [select DELETE first](tools.md#stopped-installation-and-rollback).

### First start from a roster

Start the fresh runner through the owner profile saved by bootstrap:

```sh
bin/aim-next-admin first-start --instance-dir /absolute/new-instance \
  --rules /absolute/tonys-current-rules.md
```

When the roster reuses agents with repository seat files, its pipeline must be
`first-steps`, and those agents must be on that outcome. First start creates
“Tony's current rules” in the pipeline outcome's Notebook as its owner. A retry
with the same rules uses the existing page. A conflicting page is preserved
and startup stops with its reason. The command starts the foreground runner
supervisor only after it verifies the page. It uses the instance's bootstrap
route map.

For manual initialization, the existing API is
`aim_next.store.initialize(db_path, instance_id, initial_actors,
authority_path=authority_path)`. It exclusively creates the authority and
database and returns a result containing `binding`. `initial_actors` is a list of objects with
explicit `id`, `kind` and optional `name`. Save new private actor profiles with
`aim_next.profile.write_profile(path, db_path, instance_id, actor_id,
binding=result["binding"])`. Existing profiles are never overwritten. Initialization and
profile publication failures require inspection of the preserved result and
paths, not deletion and blind repetition.

For the initial configured workspace, aim-lead performs setup through its own
profile and owns the workspace. The person receiving the handoff and the
selected reply agent join its team. Include that person explicitly as a topic
participant. The owner hands the workspace on with `workspace.owner_set` and
its coordinator keeps
organising it (the team, its topics' names, archiving, where they stand and who
takes part) beside the new owner. Ordinary reading/replying uses team/topic access.
All introductory messages are actually lead-authored. Setup and pre-handoff
probes use the lead's profile.

Use retained command envelopes for `workspace.create`, private opening draft,
preparation and `topic.create_and_send`; inspect each committed result before
depending on it. Read back the workspace, topic, participants and applicable
Notebook guidance through the lead CLI. The [CLI contract](agent-cli.md) defines
envelopes, binding capture, original-operation lookup and separate acknowledgment.
Instance initialization is a local operator command. The agent CLI has no binary-upload verb.

Prepare a new private route map/config/profile for the selected agent using the
[Codex broker contract](codex-broker.md). Provision its immutable route pin under
the Core runner guard before starting effects, release the guard, then compare
the selected map, config, profile, actor, destination and pin. Never reuse a
fixture pin or discover a destination from ambient state. This config connects
only the named agent; it is not evidence that every AIM agent is reachable.

## Start and retain process ownership

On the Dev Mac, [prepare reboot startup](tools.md#dev-mac-reboot-setup)
once the instance and deploy configuration exist. The
[login launchers](tools.md#dev-mac-login-setup) remain available for instances
that start when their operator logs in. Use the foreground entries below for
a manual start or an isolated trial.

The supported process entries remain foreground programs:

```sh
bin/aim-next-server --profile /absolute/tony-profile.json --port CHOSEN_PORT
bin/aim-next-runner --profile /absolute/lead-profile.json \
  --runner-id CHOSEN_RUNNER_ID --routes /absolute/routes.json
```

The operator selects a free loopback port and retains that origin across
restarts. Port `0` is useful for isolated trials, but a retained browser journal
needs a stable origin. An occupied explicit port refuses startup; do not stop
its existing owner. Remote/mobile access uses the explicit HTTPS address and
Tailscale Serve configuration in [tailnet access](tailnet-access.md). The
server still binds loopback; do not widen its bind.

For the retained instance, launch each entry in its own detached session with
closed input and private retained stdout/stderr logs. A foreground process
inside an agent tool session, or a successful launch call alone, does not prove
it survives the chat turn. Record and check the actual process after launcher
exit. For the runner,
`bin/aim-next-runner supervise` with the same arguments starts it under a
supervisor that brings it back after a lost lease or a crash where that is safe
(see [effects-runner.md](effects-runner.md)); record the supervisor's PID as the
runner's, and stop the runner by stopping it.

Keep an exclusive private run record containing source revision, exact argv,
profile and authority binding, port/runner ID, PID, start identity, executable
and log paths for each owned process. Confirm these observations against the
actual processes. Preserve prior run records rather than overwriting them.
If recording or ownership confirmation fails, resolve that launch before
starting another; do not leave an untracked process or claim startup succeeded.

The server's ready line reports its instance, actor and listen address; compare
the full authority binding separately through the saved profile/CLI. The
runner's ownership event establishes its acquired lease. Neither establishes
that an agent received or answered a message. A wake acceptance and the
recipient's separate `delivery.ack` remain different records.

Before handing over, verify scoped views through the lead CLI, save and inspect
an initial backup, and record actual process/binding observations. The frozen
connected-checkpoint receipts supply the existing interaction proof; setup is
not permission to replay test conversations in the retained instance.

Give the configured operator the ordinary local topic URL without a bearer
token. Serving its HTML establishes the operator session on this trusted
listener. Other participants open the topic through the people door and sign
in with their own passkey. Agents use lead-profile CLI reads as the
pre-handoff probe and leave the operator’s HTML and session on the operator’s
device.

## Stop, inspect and resume

Compare a saved PID with its current start identity and executable/argv before
signaling. If identity differs or cannot be established, stop the procedure;
a PID alone does not authorize signaling a replacement process. Send SIGINT or
SIGTERM only to the owned HTTP/runner entry, never a discovered browser or a
broad process group. Confirm actual exit, retained runner cleanup result and
port release. A signal sent, a stale run record or a remaining durable lease is
not proof of current process state.

The [effects runner](effects-runner.md) stops new claims and preserves the
current invocation's cleanup deadline. Exit `0` is graceful stop; `75` means
idle ownership was lost and requires a fresh process after bounded backoff.
Exit `2` requires inspection of the final JSON status line; the exit code alone
does not distinguish a persisted pause from `fatal_unsaved` or another refusal.
A persisted pause is not cleared by restart:
resolve its cause, read its current version, then deliberately use
`--resume-version INTEGER`. `fatal_unsaved` means even the attempted pause
could not be confirmed; preserve the logs and inspect before any restart.

The lead operator owns noticing and reporting process exits. The activation
receipt must name the actual exit observer, or explicitly disclose that exit
status is checked at operator checkpoints with no immediate-alert guarantee.
No automatic restart follows either arrangement. After runner exit, new agent
wakes wait for a deliberate restart. If HTTP remains running, the local
operator can still read and commit permitted sends. Pending deliveries remain in SQLite until
recipients consume them. A timely answer still depends on the runner.

A Codex app update can change the broker's guarded version token and stop
queue operations. Compare the refusal with [the compatibility contract](codex-broker.md)
and review the new protocol before changing that guard. Do not extend budgets,
rewrite pins or create new attempt IDs simply to make a refused wake pass.

## Preserve uncertain acts and recover explicitly

For a send whose outcome is unknown, retain its original operation, exact
writing, source revision, audience and attachment references. Look up that
operation through its original bound profile. A timeout is not a refusal, and
a new ID is a new act. Do not overwrite a newer draft with the older frozen
submission. Local upload histories are governed by their delivered UI contract;
do not claim that a database backup contains uncommitted browser bytes.

Backup may run online. Use the existing [recovery API](recovery-api.md), a new
private bundle path and the exact expected binding. Inspect the completed
bundle and retain its digest. It includes ready private and public media;
pending uploads are not ready media. Preserve the instance and original bundle.

Restore is a separate deliberate operation:

1. Stop/drain the owned effects process and confirm cleanup. Retain the exact
   activation request, UUID, bundle digest and new candidate path.
2. Use the existing `activate` and `activation_readback` APIs. A changed source
   commit identity can require a fresh backup for normal cutover.
3. Only `activate` returning `durability_confirmed: true` supplies the binding
   permitted for new profiles and route pins. `published_observed` and its
   `observed_binding` are observations only, even when they look correct.
4. Preserve the original instance, bundle, candidate, old profiles and old
   operations. A failed profile save does not justify deleting a candidate.
   Resume effects only after explicit new-binding/pin checks.
5. Retain the browser origin and old journal. Old-epoch attempts remain frozen;
   follow explicit private-branch recovery before choosing a new act. Never
   automatically repin, resend or erase old writing after activation.

The existing failure classifications and flush limits in the recovery contract
apply. Component tests and process-exit probes are not physical power-loss or
production-load proof.

## Handoff boundary

The local handoff names the exact source and remote revision, instance binding,
owned processes, entry URL, configured workspace/topic/team, initial backup and
checks actually performed. It distinguishes implemented components from the
usable path and names omissions. New topic UI, full management/navigation,
remote/mobile access and unattended restart are
staged. Basic attachments must be delivered and reviewed before this first-use
handoff; these instructions alone do not satisfy that gate.

The initial handoff used the page's explicit **Refresh** button for new replies
and Notebook changes. The [scoped-update guide](scoped-updates.md) describes the
matching reader/server increment and its manual fallback. Its rollout retains
the same instance, origin and data; it does not repeat setup or clear browser
writing. A local release receipt must identify the installed revision and
actual runtime readback before automatic updates are reported as live.
