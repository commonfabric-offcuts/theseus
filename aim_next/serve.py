from __future__ import annotations

import argparse
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import signal
import sys
from threading import Thread

from aim_next import journal
from aim_next.profile import load_profile, ProfileError
from aim_next.server import ProfileStores, ReadAdmission, create_people_listener, create_server, tailnet_authority
from aim_next.store import StoreError
from aim_next.outside_http import DEFAULT_AGENTS_PORT, create_outside_listener
from aim_next.tailnet_route import verify_tailnet_route


def server_for_profile(profile_path, port, web_root=None, *, tailnet_origin=None, people_port=None,
                       agents_port=None, parallel_reads=False):
    if type(port) is not int or not 0 <= port <= 65535:
        raise ValueError("Choose an explicit loopback port from 0 through 65535")
    if type(parallel_reads) is not bool:
        raise ValueError("Parallel reads require an explicit boolean")
    if people_port is not None and tailnet_origin is None:
        raise ValueError("The people port requires a tailnet origin")
    if tailnet_origin is not None and people_port is None:
        raise ValueError("A tailnet origin requires a separate people port")
    if people_port is not None:
        tailnet_authority(tailnet_origin)
        if type(people_port) is not int or not 0 < people_port <= 65535 or people_port == port:
            raise ValueError("Choose a people port separate from the local port")
    profile = load_profile(profile_path)
    web_root = Path(web_root) if web_root is not None else Path(__file__).resolve().parents[1] / "web"
    if not (web_root / "index.html").is_file():
        raise ValueError("The reader shell is not available in this checkout")
    capabilities = profile.store().view(profile.actor_id, "capabilities", {})
    if capabilities.get("error") or capabilities.get("instance_id") != profile.instance_id:
        raise ProfileError("The instance/actor binding could not be confirmed")
    if parallel_reads:
        runtime = capabilities.get("runtime")
        if journal.preferred() != "wal" or not isinstance(runtime, dict) or runtime.get("journal_mode") != "wal":
            raise ValueError("Parallel reads require verified SQLite WAL")
    local = create_server(ProfileStores(profile), profile.instance_id, profile.actor_id, web_root,
                          port=port, max_json_bytes=capabilities["limits"]["http_envelope_bytes"],
                          operator_name=capabilities.get('actor_name'),
                          live=(profile.db_path, (profile.authority_path,)),
                          # An invited agent's sign-in file goes beside this one (docs/agents.md, "Inviting an agent").
                          sign_in_folder=Path(profile_path).resolve().parent)
    try:
        # Install before any listener shares the partition or starts serving.
        # Store checks the journal again on every connection.
        if parallel_reads:
            local.read_admission = ReadAdmission(foreground_slots=2)
        if people_port is not None:
            verify_tailnet_route(tailnet_origin, local.server_port, people_port)
            create_people_listener(local, people_port, tailnet_origin)
        if agents_port is not None:
            create_outside_listener(local, agents_port)
        profile.store().register_link_origins(local.link_origins)
    except BaseException:
        local.server_close()
        raise
    return local


def check_listener_fences(local, people):
    cases = (
        (local, 'GET', '/', people.authority, None, 403, 'HOST_REFUSED'),
        (local, 'GET', '/api/bootstrap', local.authority, people.origin, 403, 'ORIGIN_REFUSED'),
        (people, 'GET', '/', local.authority, None, 403, 'HOST_REFUSED'),
        (people, 'POST', '/api/view', people.authority, local.origin, 403, 'ORIGIN_REFUSED'),
        (people, 'GET', '/api/bootstrap', people.authority, None, 401, 'PERSON_SESSION_REQUIRED'),
        (people, 'GET', '/api/live', people.authority, people.origin, 401, 'PERSON_SESSION_REQUIRED'),
    )
    for server, method, path, host, origin, status, code in cases:
        conn = HTTPConnection('127.0.0.1', server.server_port, timeout=2)
        headers = {'Host': host, 'Authorization': 'Bearer ' + local.session_token, 'Connection': 'close'}
        if origin is not None:
            headers['Origin'] = origin
        try:
            conn.request(method, path, headers=headers)
            response = conn.getresponse()
            answer = json.loads(response.read(2048))
            if (response.status, answer.get('error', {}).get('code')) != (status, code):
                raise ValueError('The listener fences could not be verified')
        except (OSError, HTTPException, ValueError, AttributeError) as error:
            raise ValueError('The listener fences could not be verified') from error
        finally:
            conn.close()


def serve_pair(local, announce):
    people = local.people_listener
    running = []
    try:
        for server in (local, people, local.outside_listener):
            if server is None:
                continue
            worker = Thread(target=server.serve_forever, kwargs={'poll_interval': 0.2}, daemon=True)
            worker.start()
            running.append((server, worker))
        if people is not None:
            check_listener_fences(local, people)
        announce()
        while all(worker.is_alive() for _, worker in running):
            running[0][1].join(0.2)
        raise ValueError('A listener stopped serving')
    finally:
        for server, worker in reversed(running):
            server.shutdown()
            worker.join()


def main(argv=None):
    parser = argparse.ArgumentParser(description="Serve one explicitly bound AIM Next instance on loopback.")
    parser.add_argument("--profile", required=True, help="Private actor/instance profile")
    parser.add_argument("--port", required=True, type=int, help="Explicit loopback port; 0 asks the OS for a free port")
    parser.add_argument("--parallel-reads", action="store_true",
                        help="Use two foreground read slots on a verified WAL database")
    parser.add_argument("--tailnet-origin", help="One explicit HTTPS .ts.net origin served by Tailscale Serve")
    parser.add_argument("--people-port", type=int, help="Separate loopback port for the people listener")
    parser.add_argument("--agents-port", type=int, nargs="?", const=DEFAULT_AGENTS_PORT,
                        help="Enable the separate loopback listener for outside agents (default port 5295)")
    args = parser.parse_args(argv)
    agents_port = args.agents_port
    if agents_port is None and args.people_port is not None:
        agents_port = DEFAULT_AGENTS_PORT
    try:
        server = server_for_profile(args.profile, args.port, tailnet_origin=args.tailnet_origin,
                                    people_port=args.people_port, agents_port=agents_port,
                                    parallel_reads=args.parallel_reads)
    except (ProfileError, StoreError, OSError, ValueError) as error:
        print("AIM Next did not start: %s%s" % ("%s: " % error.code if getattr(error, "code", None) else "", error),
              file=sys.stderr)
        return 2

    def stop(signum, frame):
        raise KeyboardInterrupt

    previous = signal.signal(signal.SIGTERM, stop)
    def announce():
        ready = {"status": "ready", "url": server.origin,
                 "instance_id": server.instance_id, "actor": server.actor}
        if server.people_listener is not None:
            ready["tailnet_url"] = server.people_listener.origin
            ready["people_port"] = server.people_listener.server_port
        if server.outside_listener is not None:
            ready["agents_port"] = server.outside_listener.server_port
        print(json.dumps(ready), flush=True)
    try:
        if server.people_listener is None and server.outside_listener is None:
            announce()
            server.serve_forever(poll_interval=0.2)
        else:
            serve_pair(server, announce)
    except KeyboardInterrupt:
        pass
    except ValueError as error:
        print('AIM Next did not start: %s' % error, file=sys.stderr)
        return 2
    finally:
        server.server_close()
        signal.signal(signal.SIGTERM, previous)
    return 0


if __name__ == "__main__":
    sys.exit(main())
