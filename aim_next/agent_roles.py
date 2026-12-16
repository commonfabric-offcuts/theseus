from __future__ import annotations

"""Instance-wide agent role revisions."""

from .contract import LIMITS, Refusal, _identifier, _page_size, _revision
from .delivery import _now_ms
from .owner_signal import RECIPIENT as RESERVED_OWNER
from .route_pins import RoutePinError


# Schema 83 fixed the original bits. Either bit in a merged role grants it.
# Coordinate (64) has no current meaning and can never grant Operate.
OPERATE_BIT = 128
ROLE_BITS = {
    'intake': 2 | 4,
    'build': 8,
    'preview': 1 | 16,
    'audit': 32,
    'operate': OPERATE_BIT,
}
AGENT_ROLES = tuple(ROLE_BITS)
RESOLVED_ROLES = ('build', 'audit', 'preview')
ROLE_MASK_SQL = "(role_mask | (operate * %d))" % OPERATE_BIT

ROLE_SCHEMA = [
    "CREATE TABLE agent_role_versions ("
    "actor_id TEXT NOT NULL REFERENCES actors(id), "
    "version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version>=1), "
    "role_mask INTEGER NOT NULL CHECK(typeof(role_mask)='integer' AND role_mask BETWEEN 0 AND 127), "
    "editor_id TEXT NOT NULL REFERENCES actors(id), "
    "recorded_ms INTEGER NOT NULL CHECK(typeof(recorded_ms)='integer' AND recorded_ms>=0), "
    "PRIMARY KEY(actor_id,version))",
    "CREATE TRIGGER agent_roles_only_agents BEFORE INSERT ON agent_role_versions "
    "WHEN NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.actor_id AND kind='agent') "
    "BEGIN SELECT RAISE(ABORT,'role versions require an agent'); END",
    "CREATE TRIGGER agent_roles_append_only BEFORE INSERT ON agent_role_versions WHEN EXISTS ("
    "SELECT 1 FROM agent_role_versions WHERE actor_id=NEW.actor_id AND version=NEW.version) "
    "BEGIN SELECT RAISE(ABORT,'role version already exists'); END",
    "CREATE TRIGGER agent_roles_immutable_update BEFORE UPDATE ON agent_role_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable role version'); END",
    "CREATE TRIGGER agent_roles_immutable_delete BEFORE DELETE ON agent_role_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable role version'); END",
]

ROLE_DOWN = ("DROP TABLE agent_role_versions",)
ROLE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM agent_role_versions)"
OPERATE_UP = [
    "ALTER TABLE agent_role_versions ADD COLUMN operate INTEGER NOT NULL DEFAULT 0 CHECK(operate IN (0,1))",
]
OPERATE_DOWN = ("ALTER TABLE agent_role_versions DROP COLUMN operate",)
OPERATE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM agent_role_versions WHERE operate=1)"


def recorded_agent_owner(db, agent):
    row = db.execute(
        "SELECT coalesce(s.owner_id,inviter.id,(SELECT id FROM actors WHERE id=? AND kind='human')) "
        "FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
        "LEFT JOIN agent_invitations i ON i.agent_id=a.id "
        "LEFT JOIN actors inviter ON inviter.id=i.inviter_id AND inviter.kind='human' "
        "WHERE a.id=? AND a.kind='agent'",
        (RESERVED_OWNER, agent)).fetchone()
    return row[0] if row else None


def roles_in_mask(mask):
    return [role for role, bit in ROLE_BITS.items() if mask & bit]


def _latest(db, agent):
    return db.execute(f'SELECT version,{ROLE_MASK_SQL} AS role_mask,editor_id,recorded_ms FROM agent_role_versions '
                      'WHERE actor_id=? ORDER BY version DESC LIMIT 1', (agent,)).fetchone()


def has_role(db, actor, role):
    latest = _latest(db, actor)
    return bool(latest is not None and latest['role_mask'] & ROLE_BITS[role])


def _record(row):
    return {'version': row['version'], 'roles': roles_in_mask(row['role_mask']),
            'editor_id': row['editor_id'], 'recorded_ms': row['recorded_ms']}


def role_holders(db, workspace, role, limit=LIMITS['workspace_members']):
    """The eligible holders within the team where the work occurs."""
    return [row[0] for row in db.execute(
        "SELECT a.id FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
        "LEFT JOIN hosted_seats s ON s.agent_id=a.id "
        "WHERE m.workspace_id=? AND a.kind='agent' AND a.enabled=1 "
        "AND (s.id IS NULL OR (s.state='ready' AND s.end_state IS NULL)) AND "
        f"(SELECT {ROLE_MASK_SQL} FROM agent_role_versions WHERE actor_id=a.id ORDER BY version DESC LIMIT 1) & ? "
        "ORDER BY m.actor_id LIMIT ?", (workspace, ROLE_BITS[role], limit))]


def audit_holders(db, workspace):
    """Eligible Audit holders, oldest uninterrupted assignment first."""
    holders = role_holders(db, workspace, 'audit')
    if len(holders) < 2:
        return holders

    def started(agent):
        # Locate the last revision without Audit, then the revision that added it.
        row = db.execute(
            "SELECT recorded_ms FROM agent_role_versions WHERE actor_id=? AND version>coalesce(("
            "SELECT version FROM agent_role_versions WHERE actor_id=? AND (role_mask & ?)=0 "
            "ORDER BY version DESC LIMIT 1),0) ORDER BY version LIMIT 1",
            (agent, agent, ROLE_BITS['audit'])).fetchone()
        return row[0], agent

    return sorted(holders, key=started)


def resolve_role(db, workspace, role):
    """Resolve a role to one agent for work that needs one target."""
    holders = audit_holders(db, workspace)[:1] if role == 'audit' else role_holders(db, workspace, role, 2)
    if len(holders) == 1:
        return {'status': 'assigned', 'actor_id': holders[0]}
    return {'status': 'ambiguous' if holders else 'unassigned', 'actor_id': None}


class AgentRoles:
    def _view_role_stations(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))["id"]
        holders, positions, stations = [], {}, {}
        for role in AGENT_ROLES:
            stations[role] = []
            for member in role_holders(db, workspace, role):
                if member not in positions:
                    try:
                        hosted = bool(self._hosted_thread(db, member))
                    except RoutePinError:
                        hosted = False
                    positions[member] = len(holders)
                    holders.append({"actor_id": member, "hosted": hosted})
                stations[role].append(positions[member])
        return {"instance_id": self.instance_id, "workspace_id": workspace, "holders": holders, "stations": stations}

    def _role_access(self, db, actor, agent):
        agent = _identifier(agent, 'actor_id')
        if recorded_agent_owner(db, agent) != actor:
            raise Refusal('FORBIDDEN', 'Agent roles can be edited and their history read by the recorded owner')
        return agent

    def _team_roles(self, db, reader, agent):
        current = _latest(db, agent)
        return {'roles': roles_in_mask(current['role_mask']) if current else [],
                'role_revision': current['version'] if current else 0,
                'can_edit_roles': reader == recorded_agent_owner(db, agent)}

    def _command_agent_roles_set(self, db, actor, envelope):
        target, args = envelope['target'], envelope['args']
        if set(target) != {'actor_id'} or set(args) != {'roles'}:
            raise Refusal('INVALID_ARGUMENT', 'Name an agent and its complete role set')
        agent = self._role_access(db, actor, target['actor_id'])
        roles = args['roles']
        if (not isinstance(roles, list) or len(roles) > len(AGENT_ROLES)
                or any(type(role) is not str or role not in ROLE_BITS for role in roles)
                or len(set(roles)) != len(roles)):
            raise Refusal('INVALID_ARGUMENT', 'Choose distinct roles from the agent role catalog')
        current = _latest(db, agent)
        version, old_mask = (current['version'], current['role_mask']) if current else (0, 0)
        _revision(envelope['expected'], 'role_revision', version)
        mask = sum(ROLE_BITS[role] for role in roles)
        new_roles = roles_in_mask(mask)
        if new_roles == roles_in_mask(old_mask):
            return {'actor_id': agent, 'role_revision': version, 'roles': new_roles, 'unchanged': True}, []
        version += 1
        db.execute('INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms,operate) '
                   'VALUES(?,?,?,?,?,?)', (agent, version, mask & ~OPERATE_BIT, actor, _now_ms(), bool(mask & OPERATE_BIT)))
        self._change(db, 'actor', actor, 'agent_roles', agent, version)
        return {'actor_id': agent, 'role_revision': version, 'roles': new_roles}, [
            {'kind': 'agent_roles', 'id': agent, 'version': version}]

    def _view_agent_roles(self, db, actor, args):
        catalog = {'catalog': list(AGENT_ROLES), 'resolved_roles': list(RESOLVED_ROLES)}
        if not args:
            return {'instance_id': self.instance_id, **catalog}
        agent = self._role_access(db, actor, args.get('actor_id'))
        limit = _page_size(args)
        before = args.get('before_version')
        if 'before_version' in args and (type(before) is not int or not 1 <= before <= 9223372036854775807):
            raise Refusal('INVALID_ARGUMENT', 'Use a positive role version to page history')
        current = _latest(db, agent)
        columns = f'version,{ROLE_MASK_SQL} AS role_mask,editor_id,recorded_ms'
        if before is None:
            rows = db.execute(f'SELECT {columns} FROM agent_role_versions '
                              'WHERE actor_id=? ORDER BY version DESC LIMIT ?', (agent, limit + 1)).fetchall()
        else:
            rows = db.execute(f'SELECT {columns} FROM agent_role_versions '
                              'WHERE actor_id=? AND version<? ORDER BY version DESC LIMIT ?', (agent, before, limit + 1)).fetchall()
        items = [_record(row) for row in rows[:limit]]
        return {'instance_id': self.instance_id, 'actor_id': agent, **catalog,
                'roles': roles_in_mask(current['role_mask']) if current else [],
                'role_revision': current['version'] if current else 0,
                'resolved_roles': list(RESOLVED_ROLES), 'history': items, 'next_before_version': items[-1]['version'] if len(rows) > limit else None}
