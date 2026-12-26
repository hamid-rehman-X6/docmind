import {
  addWorkspaceMember,
  changeWorkspaceMemberRole,
  createWorkspaceForUser,
  deleteWorkspace,
  getWorkspace,
  listUserWorkspaces,
  listWorkspaceMembers,
  removeWorkspaceMember,
  renameWorkspace,
  WorkspaceMutationError,
  type Database,
  type WorkspaceRole,
  type WorkspaceAudit,
} from '@docmind/db';
import {
  BadRequest,
  Conflict,
  Forbidden,
  LastOwnerConflict,
  NotFound,
  Unauthorized,
} from '../../errors.ts';
import { workspaceSlug } from './slug.ts';

async function workspaceResult<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (!(error instanceof WorkspaceMutationError)) throw error;
    switch (error.code) {
      case 'WORKSPACE_NOT_FOUND':
        throw new NotFound('Workspace not found.');
      case 'USER_NOT_FOUND':
        throw new NotFound('User not found.');
      case 'MEMBER_NOT_FOUND':
        throw new NotFound('Workspace member not found.');
      case 'FORBIDDEN':
        throw new Forbidden();
      case 'NAME_MISMATCH':
        throw new BadRequest('Confirmation must match the workspace name.');
      case 'LAST_OWNER':
        throw new LastOwnerConflict('The workspace must retain at least one owner.');
      case 'DUPLICATE_MEMBER':
        throw new Conflict('The user is already a workspace member.');
    }
  }
}

export function createWorkspaceService(db: Database) {
  return {
    async create(userId: string, name: string) {
      try {
        return await createWorkspaceForUser(db, userId, { name, slug: workspaceSlug(name) });
      } catch (error) {
        if (error instanceof WorkspaceMutationError && error.code === 'USER_NOT_FOUND')
          throw new Unauthorized();
        throw error;
      }
    },
    list: (userId: string) => listUserWorkspaces(db, userId),
    async get(workspace: { id: string; role: WorkspaceRole }) {
      const row = await getWorkspace(db, workspace.id);
      if (!row) throw new NotFound('Workspace not found.');
      return { ...row, role: workspace.role };
    },
    rename: (workspaceId: string, userId: string, name: string) =>
      workspaceResult(renameWorkspace(db, workspaceId, userId, name)),
    delete: (workspaceId: string, userId: string, confirmName: string, audit?: WorkspaceAudit) =>
      workspaceResult(deleteWorkspace(db, workspaceId, userId, confirmName, audit)),
    members: (workspaceId: string) => listWorkspaceMembers(db, workspaceId),
    addMember: (workspaceId: string, userId: string, email: string, role: WorkspaceRole) =>
      workspaceResult(addWorkspaceMember(db, workspaceId, userId, email, role)),
    changeRole: (
      workspaceId: string,
      userId: string,
      memberId: string,
      role: WorkspaceRole,
      audit?: WorkspaceAudit,
    ) => workspaceResult(changeWorkspaceMemberRole(db, workspaceId, userId, memberId, role, audit)),
    removeMember: (workspaceId: string, userId: string, memberId: string, audit?: WorkspaceAudit) =>
      workspaceResult(removeWorkspaceMember(db, workspaceId, userId, memberId, audit)),
  };
}
