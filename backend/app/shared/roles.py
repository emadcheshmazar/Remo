from enum import Enum


class UserRole(str, Enum):
    ADMIN = "ADMIN"
    MANAGER = "MANAGER"
    SUPERVISOR = "SUPERVISOR"
    MEMBER = "MEMBER"


MANAGEABLE_ROLES: dict[str, list[str]] = {
    # Admin owns full user management: preset accounts + Jira-imported members.
    UserRole.ADMIN: [UserRole.MANAGER, UserRole.SUPERVISOR, UserRole.MEMBER],
    UserRole.MANAGER: [UserRole.SUPERVISOR, UserRole.MEMBER],
    UserRole.SUPERVISOR: [UserRole.MEMBER],
    UserRole.MEMBER: [],
}
