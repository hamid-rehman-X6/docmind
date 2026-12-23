'use client';
import { Choice } from '@/components/ui/choice';
import { useState } from 'react';
import { z } from 'zod';
import { member, role } from '@docmind/shared/ui';
import { api } from '@/lib/api';
import { base, useAction, useMe, useRead, useWorkspace } from '@/lib/data';
import { Badge, Failure, Loading, Modal } from '@/components/ui/base';
export function Members({ id }: { id: string }) {
  const path = base(id) + '/members',
    q = useRead(path, z.object({ members: member.array() })),
    w = useWorkspace(id),
    me = useMe(),
    a = useAction(),
    [open, set] = useState(false),
    [remove, target] = useState<z.infer<typeof member> | null>(null);
  if (q.error) return <Failure error={q.error} retry={q.refetch} />;
  if (!q.data || !w.data) return <Loading />;
  const mine = w.data.role,
    owners = q.data.members.filter((m) => m.role === 'owner').length;
  return (
    <>
      <header>
        <h1>Members</h1>
        {mine !== 'member' && (
          <button className="primary" onClick={() => set(true)}>
            Add member
          </button>
        )}
      </header>
      <div className="card">
        {q.data.members.map((m) => {
          const last = m.role === 'owner' && owners === 1,
            self = m.userId === me.data?.user.id;
          return (
            <div key={m.userId} className="listrow">
              <div>
                <strong>{m.name}</strong>
                <small>{m.email}</small>
              </div>
              {mine === 'owner' ? (
                <Choice
                  label={'Role for ' + m.name}
                  disabled={last || a.isPending}
                  title={last ? 'Keep at least one owner' : undefined}
                  value={m.role}
                  onValueChange={(value) =>
                    a.mutate(() =>
                      api(path + '/' + m.userId, z.object({ userId: z.uuid(), role }), 'PATCH', {
                        role: value,
                      }),
                    )
                  }
                  options={role.options.map((x) => ({
                    value: x,
                    label: x.charAt(0).toUpperCase() + x.slice(1),
                  }))}
                />
              ) : (
                <Badge status={m.role} />
              )}{' '}
              {(self || mine === 'owner' || (mine === 'admin' && m.role !== 'owner')) && (
                <button
                  title={last ? 'Keep at least one owner' : undefined}
                  disabled={last || a.isPending}
                  onClick={() => target(m)}
                >
                  {self ? 'Leave workspace' : 'Remove'}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <Modal title="Add member" open={open} close={() => set(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = Object.fromEntries(new FormData(e.currentTarget));
            a.mutate(async () => {
              await api(path, member, 'POST', data);
              set(false);
            });
          }}
        >
          <label>
            Email of existing account
            <input required name="email" type="email" />
          </label>
          <label>
            Role
            <Choice
              label="Role"
              name="role"
              defaultValue="member"
              options={role.options
                .filter((x) => x !== 'owner' || mine === 'owner')
                .map((x) => ({ value: x, label: x.charAt(0).toUpperCase() + x.slice(1) }))}
            />
          </label>
          <button disabled={a.isPending}>Add member</button>
        </form>
      </Modal>
      <Modal title="Remove workspace access?" open={!!remove} close={() => target(null)}>
        <p>{remove?.name} will lose access to this library.</p>
        <button
          disabled={a.isPending}
          onClick={() =>
            a.mutate(async () => {
              if (!remove) return;
              await api(path + '/' + remove.userId, z.undefined(), 'DELETE');
              if (remove.userId === me.data?.user.id) location.assign('/workspaces?choose=1');
              target(null);
            })
          }
        >
          Confirm removal
        </button>
      </Modal>
    </>
  );
}
