from __future__ import annotations

"""Prepare both executable selections before a hosted runner stops."""

import ast
from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
from typing import Optional

from aim_next import broker_routes, recovery_io
from aim_next.codex_transition import PENDING, RECORD_LIMIT, flush_directory, write_receipt
from aim_next.profile import load_profile, read_binding
from tools import runner_runtime

PIN = 'aim_next/codex_broker.py'
PACKAGED_0167_WRAPPER = '50ab38ba21d0d9f8346f32f41848382f15b556190f3c7a07e885a4fb73e379c8'


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def pin(repo, revision):
    require(re.fullmatch('[0-9a-f]{40}', revision), 'use the full reviewed Codex source revision')
    source = runner_runtime.git(repo, 'ls-tree', revision, '--', PIN).decode('utf-8').strip()
    if not source:
        return None
    require(source.startswith('100644 blob '), 'the reviewed Codex pin is not a regular Git source file')
    try:
        module = ast.parse(runner_runtime.git(repo, 'show', revision + ':' + PIN))
        values = [node.value.value for node in module.body if isinstance(node, ast.Assign)
                  and any(isinstance(name, ast.Name) and name.id == 'VERSION' for name in node.targets)
                  and isinstance(node.value, ast.Constant)]
    except (SyntaxError, UnicodeError) as error:
        raise Refused('the reviewed Codex pin cannot be read') from error
    require(len(values) == 1 and isinstance(values[0], str) and
            re.fullmatch(r'[0-9A-Za-z][0-9A-Za-z.+-]{0,39}', values[0]),
            'the reviewed Codex pin is not a literal version')
    return values[0]


def digest(value):
    return hashlib.sha256(value).hexdigest()


def reviewed_path(entry):
    require(isinstance(entry, dict) and set(entry) == {'path', 'sha256'}
            and isinstance(entry['sha256'], str) and re.fullmatch('[0-9a-f]{64}', entry['sha256']),
            'executable paths and their reviewed SHA-256 values are required')
    return broker_routes._codex_executable(entry['path']), entry['sha256']


@dataclass(frozen=True)
class Executable:
    path: str
    sha256: str
    version: str

    @classmethod
    def from_review(cls, entry, version):
        return cls(*reviewed_path(entry), version)

    def check(self):
        path = Path(broker_routes._codex_executable(self.path))
        with path.open('rb') as binary:
            checksum = hashlib.sha256()
            for block in iter(lambda: binary.read(1024 * 1024), b''):
                checksum.update(block)
            require(checksum.hexdigest() == self.sha256, 'a staged Codex executable differs from the reviewed bytes')
        verification = subprocess.run(['/usr/bin/codesign', '--verify', '--strict', self.path],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
        require(verification.returncode == 0, 'a staged Codex executable failed signature verification')
        version = subprocess.run([self.path, '--version'], capture_output=True, text=True, timeout=15)
        require(version.returncode == 0 and version.stdout.strip() == 'codex-cli ' + self.version,
                'a staged executable differs from its reviewed Codex code pin')


@dataclass(frozen=True)
class InstalledWrapper:
    path: str
    sha256: str

    def check(self, previous):
        wrapper = Path(broker_routes._codex_executable(self.path))
        with wrapper.open('rb') as script:
            checksum = digest(script.read(4096))
        require(self.sha256 == PACKAGED_0167_WRAPPER == checksum,
                'the installed wrapper differs from the reviewed 0.167 package launcher')
        # The pinned script execs this sibling with its arguments and environment.
        native = wrapper.parent.parent / 'CodexCLI.app' / 'Contents' / 'MacOS' / 'codex'
        require(wrapper.name == 'codex' and wrapper.parent.name == 'bin' and
                str(native) == previous.path and previous.version == '0.167.0-alpha.3.2',
                'the installed wrapper does not select the reviewed signed previous executable')


@dataclass(frozen=True)
class Route:
    path: Path
    before: bytes
    after: bytes
    rollback: Optional[bytes] = None

    def selections(self):
        values = {'before': self.before, 'after': self.after}
        if self.rollback is not None:
            values['rollback'] = self.rollback
        return values


def _route_bytes(fields, executable):
    return (json.dumps(dict(fields, codex_executable=executable), indent=1) + '\n').encode('utf-8')


def _routes(config, profile, current, replacement, seats, connectors, *, rollback=None):
    from_map, hosted = broker_routes.load_route_table(config.routes, profile,
        selected_executable=str(config.live / 'bin' / 'aim-next-codex-broker'))
    require(set(from_map) == set(hosted), 'the selected runner has a broker route outside this hosted executable transition')
    paths = dict(from_map)
    managed = {seat['actor_id']: seat for seat in seats}
    for seat in seats:
        actor, path = seat['actor_id'], seat['config']
        require(actor not in paths or paths[actor] == path, 'operator and managed route paths disagree')
        paths[actor] = path
    require(len(paths) == len(set(paths.values())), 'the staged route files are not independent')
    require(set(connectors) <= set(paths), 'the connector baseline names an actor outside this runner')
    checked, proof = [], {}
    for actor, path in sorted(paths.items()):
        path = Path(path)
        before = runner_runtime._regular(path)
        installed = broker_routes.preflight_hosted(str(path), actor, profile)
        require(installed.codex_executable == current, 'a hosted route does not use the reviewed current executable')
        require(runner_runtime._regular(path) == before, 'a hosted route changed during validation')
        fields = json.loads(before)
        require(fields.get('actor_id') == actor and fields.get('codex_executable') == current,
                'a hosted route changed while it was read')
        settings = managed.get(actor)
        if settings is not None:
            require(settings['thread_id'] == installed.destination['thread_id'],
                    'a managed plan and its installed route have different threads')
        baseline = connectors.get(actor, {})
        require(set(baseline) == set(installed.mcp_servers or {}),
                'give status baselines for all connectors of each affected hosted route')
        proof[actor] = {'thread_id': installed.destination['thread_id'], 'executable': replacement,
                        'model': settings['model'] if settings is not None else installed.model,
                        'reasoning_effort': (settings['reasoning_effort'] if settings is not None
                                             else installed.reasoning_effort), 'connectors': baseline}
        fallback = _route_bytes(fields, rollback) if rollback is not None else None
        checked.append(Route(path, before, _route_bytes(fields, replacement), fallback))
    require(checked, 'the executable transition has no hosted routes')
    return checked, proof


def _connector_baseline(value):
    require(type(value) is dict, 'the reviewed connector baselines must name hosted actors')
    for servers in value.values():
        require(type(servers) is dict, 'each actor has named connector status baselines')
        for status in servers.values():
            require(type(status) is dict and set(status) == {'auth_status', 'required_tools'} and
                    isinstance(status['auth_status'], str) and re.fullmatch('[A-Za-z][A-Za-z0-9_-]{0,39}', status['auth_status'])
                    and type(status['required_tools']) is list and
                    all(isinstance(tool, str) and re.fullmatch('[A-Za-z0-9_.-]{1,100}', tool)
                        for tool in status['required_tools']), 'use only connector authentication status and required tool names')
    return value


@dataclass
class Transition:
    config: object
    store: object
    previous: Executable
    candidate: Executable
    map_bytes: bytes
    seats: list
    routes: list
    proof: dict
    verify_previous: bool = True
    installed_wrapper: Optional[InstalledWrapper] = None
    entire_inventory: bool = False

    @property
    def installed_path(self):
        return self.installed_wrapper.path if self.installed_wrapper else self.previous.path

    def evidence(self):
        selection = {'previous': vars(self.previous), 'candidate': vars(self.candidate),
                     'map_sha256': digest(self.map_bytes),
                     'routes': [dict(path=str(route.path), **{name: digest(raw)
                                                             for name, raw in route.selections().items()})
                                for route in self.routes],
                     'managed_seats': [{'id': seat['id'], 'version': seat['version']} for seat in self.seats]}
        if self.installed_wrapper:
            selection['installed_wrapper'] = vars(self.installed_wrapper)
        if self.entire_inventory:
            selection['entire_inventory'] = True
        return selection

    def check_executables(self):
        if self.installed_wrapper:
            self.installed_wrapper.check(self.previous)
        if self.verify_previous:
            self.previous.check()
        self.candidate.check()

    def check_inventory(self, expected):
        if self.entire_inventory:
            require(self.store.hosted_seat_executable_plans(None) == expected,
                    'a managed seat does not use the exact staged executable selection')

    def recheck(self, *, binaries=False):
        if binaries:
            self.check_executables()
        require(runner_runtime._regular(self.config.routes) == self.map_bytes and
                all(runner_runtime._regular(route.path) == route.before for route in self.routes),
                'a hosted route changed since the executable transition was staged')
        require(self.store.hosted_seat_executable_plans(self.installed_path) == self.seats and
                not self.store.hosted_seat_executable_plans(self.candidate.path),
                'the managed executable plans changed since preflight')
        self.check_inventory(self.seats)

    def stage(self, evidence):
        """Keep the tested replacement and the rollback bytes private."""
        directory = evidence / 'codex-transition'
        directory.mkdir(mode=0o700, exist_ok=True)
        recovery_io.checked(directory, directory=True)
        for number, route in enumerate(self.routes):
            for direction, payload in route.selections().items():
                path = directory / ('%03d-%s.json' % (number, direction))
                if not os.path.lexists(path):
                    _private_bytes(path, payload)
                recovery_io.checked(path)
                require(runner_runtime._regular(path) == payload,
                        'the staged route could not be verified in both directions')
                recovery_io.flush_path(path)
        recovery_io.flush_path(directory, directory=True)
        flush_directory(evidence)

    def apply(self):
        """Converge the exact journalled routes and plans while the runner is stopped."""
        with self.store.runner_guard(self.config.runner_id) as guard:
            require(self.store.runner_status()['state'] == 'stopped', 'the captured runner did not stop cleanly')
            self.check_executables()
            require(runner_runtime._regular(self.config.routes) == self.map_bytes,
                    'the hosted route map changed since the executable transition was staged')
            current = [runner_runtime._regular(route.path) for route in self.routes]
            require(all(raw in (route.before, route.after) for raw, route in zip(current, self.routes)),
                    'a staged route has bytes outside this transition')
            previous = self.store.hosted_seat_executable_plans(self.installed_path)
            candidate = self.store.hosted_seat_executable_plans(self.candidate.path)
            advanced = [dict(seat, version=seat['version'] + 1) for seat in self.seats]
            requires_adoption = previous == self.seats and not candidate
            require(requires_adoption or (not previous and candidate == advanced),
                    'the managed plans do not match either staged selection')
            self.check_inventory(self.seats if requires_adoption else advanced)
            for raw, route in zip(current, self.routes):
                if raw == route.before:
                    _replace(route.path, route.before, route.after)
                else:
                    # The earlier rename may have survived an interrupted
                    # directory flush. Confirm durability before adopting it.
                    recovery_io.flush_path(route.path)
                    flush_directory(route.path.parent)
            if not requires_adoption:
                return {'status': 'already_changed', 'plans': candidate}
            return self.store.change_hosted_seat_executable(
                guard, self.installed_path, self.candidate.path, self.seats, entire_inventory=self.entire_inventory)

    def journal(self, evidence, *, supersedes=None, **state):
        path = self.config.instance / PENDING
        request = self.request(state['target'])
        receipt = dict(state, v=1, binding=_binding(self.config), instance_id=self.store.instance_id,
                       evidence=str(evidence.resolve()), selection=self.evidence(), seats=self.seats, proof=self.proof,
                       verify_previous=self.verify_previous,
                       request_sha256=digest(recovery_io.encode(request)))
        # Persist the captured process identities before the first signal.
        require(load_pending(self.config) == supersedes, 'the pending executable transition changed')
        write_receipt(path, receipt, limit=RECORD_LIMIT)

    def save_backup(self, directory, checksum):
        receipt = load_pending(self.config)
        require(receipt is not None and receipt['instance_id'] == self.store.instance_id and
                receipt['binding'] == _binding(self.config),
                'the interrupted executable transition changed before backup')
        receipt.update(backup_dir=str(directory), backup_digest=checksum)
        write_receipt(self.config.instance / PENDING, receipt, limit=RECORD_LIMIT)

    def request(self, revision):
        return {'v': 1, 'instance_id': self.store.instance_id, 'revision': revision, 'threads': self.proof}

    def complete(self):
        path = self.config.instance / PENDING
        path.unlink()
        flush_directory(path.parent)


def load_pending(config, *, durable=False):
    path = config.instance / PENDING
    if os.path.lexists(path):
        receipt, checksum = recovery_io.read_record(path, RECORD_LIMIT)
        if durable:
            recovery_io.flush_path(path)
            flush_directory(path.parent)
            require(recovery_io.read_record(path, RECORD_LIMIT)[1] == checksum, 'the pending executable transition changed')
        return receipt
    return None


@contextmanager
def operation(config, *, exclusive=True):
    path = config.instance / '.codex-transition.lock'
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        recovery_io.check_info(os.fstat(fd))
        try:
            fcntl.flock(fd, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise Refused('another Codex executable transition is using this instance') from error
        yield
    finally:
        os.close(fd)


def recover(config, receipt):
    require(receipt['v'] == 1 and _binding(config) == receipt['binding'],
            'the pending executable transition binds another config')
    profile = load_profile(config.runner_profile)
    require(profile.instance_id == receipt['instance_id'] and profile.db_path.parent == config.instance,
            'the pending transition binds another instance')
    selection = receipt['selection']
    current, replacement = [Executable(**selection[name]) for name in ('previous', 'candidate')]
    wrapper = InstalledWrapper(**selection['installed_wrapper']) if 'installed_wrapper' in selection else None
    entire_inventory = selection.get('entire_inventory', False)
    require(type(entire_inventory) is bool and (not wrapper or (entire_inventory and receipt['verify_previous'] is True)),
            'the journal differs from its staged wrapper guard')
    require(current.version == pin(config.live, receipt['installed_source']) and
            replacement.version == pin(config.live, receipt['target']),
            'the staged executable selection differs from the source pins')
    directory = Path(receipt['evidence']) / 'codex-transition'
    recovery_io.checked(directory, directory=True)
    routes = []
    for number, route in enumerate(selection['routes']):
        content = {}
        directions = ('before', 'after', 'rollback') if wrapper else ('before', 'after')
        require(set(route) == {'path', *directions}, 'the journal differs from its staged route selections')
        for direction in directions:
            path = directory / ('%03d-%s.json' % (number, direction))
            recovery_io.checked(path)
            content[direction] = runner_runtime._regular(path)
            require(digest(content[direction]) == route[direction], 'a staged route differs from its recorded hash')
        if wrapper:
            fields = json.loads(content['before'])
            require(fields.get('codex_executable') == wrapper.path and
                    content['after'] == _route_bytes(fields, replacement.path) and
                    content['rollback'] == _route_bytes(fields, current.path),
                    'the journaled wrapper routes do not match the reviewed selections')
        routes.append(Route(Path(route['path']), **content))
    map_bytes = runner_runtime._regular(config.routes)
    require(digest(map_bytes) == selection['map_sha256'], 'the hosted route map differs from the stopped transition')
    transition = Transition(config, profile.store(), current, replacement, map_bytes, receipt['seats'], routes,
                            receipt['proof'], verify_previous=receipt['verify_previous'], installed_wrapper=wrapper,
                            entire_inventory=entire_inventory)
    require(digest(recovery_io.encode(transition.request(receipt['target']))) == receipt['request_sha256'],
            'the pending transition proof differs from its recorded hash')
    return transition


def _binding(config):
    values = {key: str(value) if isinstance(value, Path) else value for key, value in config._asdict().items()}
    return dict(values,
                runner_profile_sha256=digest(runner_runtime._regular(Path(config.runner_profile))),
                server_profile_sha256=digest(runner_runtime._regular(Path(config.server_profile))))


def _private_bytes(path, payload):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(payload)
        stream.flush()
        recovery_io.full_flush(stream.fileno())


def _replace(path, expected, payload):
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix='.' + path.name + '.', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            recovery_io.full_flush(stream.fileno())
        require(runner_runtime._regular(path) == expected, 'a staged route no longer has the expected bytes')
        temporary.replace(path)
        flush_directory(path.parent)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _review(review):
    require(type(review) is dict and set(review) == {'path', 'sha256'}, 'name the reviewed transition file and digest')
    path = Path(review['path'])
    require(path.is_absolute() and path.resolve() == path, 'the reviewed transition file must have a canonical absolute path')
    raw = runner_runtime._regular(path)
    require(len(raw) <= 256 * 1024 and digest(raw) == review['sha256'], 'the staged transition differs from the reviewed file')
    value = json.loads(raw)
    fields = {'v', 'instance_id', 'previous', 'candidate', 'connectors'}
    require(type(value) is dict and type(value.get('v')) is int and
            ((value['v'] == 1 and set(value) == fields) or
             (value['v'] == 2 and set(value) == fields | {'installed_wrapper'})),
            'invalid reviewed Codex transition record')
    return value


def reversal(forward, source, target, review):
    config = forward.config
    require(pin(config.live, source) == forward.candidate.version and pin(config.live, target) == forward.previous.version
            and runner_runtime.schema(config.live, source) == runner_runtime.schema(config.live, target),
            'the reversal must restore the previous Codex pin on the same schema')
    value = _review(review)
    original, failed = forward.previous, forward.candidate
    require(value['v'] == 1 and value['instance_id'] == forward.store.instance_id and
            value['previous'] == {'path': failed.path, 'sha256': failed.sha256} and
            value['candidate'] == {'path': original.path, 'sha256': original.sha256},
            'the reversal differs from the approved executable selections')
    baselines = _connector_baseline(value['connectors'])
    require({actor: entry['connectors'] for actor, entry in forward.proof.items() if entry['connectors']} ==
            {actor: entries for actor, entries in baselines.items() if entries},
            'the reversal changes the captured connector status baselines')
    seats = [dict(seat, version=seat['version'] + 1) for seat in forward.seats]
    routes = [Route(route.path, route.after, route.rollback if forward.installed_wrapper else route.before)
              for route in forward.routes]
    proof = {actor: dict(entry, executable=original.path, executable_sha256=original.sha256)
             for actor, entry in forward.proof.items()}
    # The previous executable here is the failed one being removed. Its
    # reviewed identity comes from the journal and it need not be runnable.
    reverse = Transition(config, forward.store, failed, original, forward.map_bytes, seats, routes, proof,
                         verify_previous=False, entire_inventory=forward.entire_inventory)
    reverse.recheck(binaries=True)
    return reverse


def prepare(config, source, target, review=None):
    if not runner_runtime.hosted_routes(config):
        require(review is None, 'a Codex transition requires a hosted runner')
        return None
    before, after = pin(config.live, source), pin(config.live, target)
    if before == after:
        require(review is None, 'a Codex transition requires a changed reviewed code pin')
        return None
    require(before is not None and after is not None and review is not None,
            'the Codex code pin changed without a reviewed executable transition')
    require(runner_runtime.schema(config.live, source) == runner_runtime.schema(config.live, target),
            'the executable transition must use the same Core schema in both directions')
    value = _review(review)
    profile = load_profile(config.runner_profile)
    server = read_binding(config.server_profile)
    require(value['instance_id'] == profile.instance_id == server.instance_id and
            profile.db_path == server.db_path and profile.binding == server.binding and
            profile.db_path.parent == config.instance,
            'the reviewed executable transition binds another instance')
    connectors = _connector_baseline(value['connectors'])
    previous, candidate = (Executable.from_review(value[name], pin_value)
                           for name, pin_value in [('previous', before), ('candidate', after)])
    require(previous.path != candidate.path and previous.sha256 != candidate.sha256,
            'stage the previous and candidate at distinct executable paths')
    wrapper = InstalledWrapper(*reviewed_path(value['installed_wrapper'])) if value['v'] == 2 else None
    if wrapper:
        require(wrapper.path != candidate.path, 'the installed wrapper is not a signed candidate')
        wrapper.check(previous)
    previous.check()
    candidate.check()
    store = profile.store()
    installed = wrapper.path if wrapper else previous.path
    seats = store.hosted_seat_executable_plans(installed)
    map_bytes = runner_runtime._regular(config.routes)
    routes, proof = _routes(config, profile, installed, candidate.path, seats, connectors,
                            rollback=previous.path if wrapper else None)
    for thread in proof.values():
        thread['executable_sha256'] = candidate.sha256
    transition = Transition(config, store, previous, candidate, map_bytes, seats, routes, proof,
                            installed_wrapper=wrapper, entire_inventory=wrapper is not None)
    transition.recheck()
    return transition
