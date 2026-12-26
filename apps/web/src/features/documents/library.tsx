'use client';
import { Choice } from '@/components/ui/choice';
import { useState, useMemo } from 'react';
import Link from 'next/link';
import { FileText } from 'lucide-react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  flexRender,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { statuses, type Doc } from '@docmind/shared/ui';
import { useDocs } from '@/lib/data';
import { Loading, Failure, Badge, Empty } from '@/components/ui/base';
import { Actions } from './actions';
import { Dropzone } from './dropzone';
export function Library({ id }: { id: string }) {
  const [page, setPage] = useState(1),
    [status, filter] = useState(''),
    [search, find] = useState(''),
    [sorting, sort] = useState<SortingState>([]);
  const q = useDocs(id, page, status);
  const data = useMemo(
    () =>
      q.data?.documents.filter((d) => d.filename.toLowerCase().includes(search.toLowerCase())) ??
      [],
    [q.data, search],
  );
  const columns = useMemo<ColumnDef<Doc>[]>(
    () => [
      {
        accessorKey: 'filename',
        header: 'Filename',
        cell: ({ row }) => (
          <Link href={'/w/' + id + '/documents/' + row.original.id}>
            <FileText size={15} />
            {row.original.filename}
          </Link>
        ),
      },
      {
        accessorKey: 'sizeBytes',
        header: 'Size',
        cell: ({ row }) => Math.ceil(row.original.sizeBytes / 1024) + ' KB',
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) =>
          row.original.status === 'failed' ? (
            <a
              href={
                '/w/' +
                id +
                '/activity?targetType=document&targetId=' +
                row.original.id +
                '&outcome=failure&latest=1'
              }
              aria-label="View document failure"
            >
              <Badge status="failed" />
            </a>
          ) : (
            <Badge status={row.original.status} />
          ),
      },
      {
        accessorKey: 'pageCount',
        header: 'Pages',
        cell: ({ row }) => row.original.pageCount ?? '—',
      },
      {
        id: 'uploader',
        header: 'Uploaded by',
        cell: () => <span title="Uploader details are unavailable">Unavailable</span>,
      },
      {
        accessorKey: 'createdAt',
        header: 'Added',
        cell: ({ row }) => new Date(row.original.createdAt).toLocaleDateString(),
      },
      {
        id: 'actions',
        header: 'Actions',
        cell: ({ row }) => <Actions id={id} doc={row.original} />,
      },
    ],
    [id],
  );
  const t = useReactTable({
    columns,
    data,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    state: { sorting },
    onSortingChange: sort,
  });
  return (
    <>
      <h1>Documents</h1>
      <p>Upload and manage your workspace sources.</p>
      <Dropzone key={id} id={id} />
      <div className="toolbar">
        <input
          aria-label="Search filenames on this page"
          placeholder="Search this page…"
          value={search}
          onChange={(e) => find(e.target.value)}
        />
        <Choice
          label="Status filter"
          value={status || 'all'}
          onValueChange={(value) => {
            filter(value === 'all' ? '' : value);
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All statuses' },
            ...statuses.map((s) => ({
              value: s,
              label: s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_', ' '),
            })),
          ]}
        />
      </div>
      {q.error ? (
        <Failure error={q.error} retry={q.refetch} />
      ) : q.isPending ? (
        <Loading />
      ) : data.length === 0 ? (
        <Empty title={search || status ? 'No matching documents' : 'Your library is ready'}>
          <p>
            {search || status
              ? 'Try another filename or status.'
              : 'Upload a document to begin indexing.'}
          </p>
        </Empty>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              {t.getHeaderGroups().map((g) => (
                <tr key={g.id}>
                  {g.headers.map((h) => (
                    <th key={h.id}>
                      {h.column.getCanSort() ? (
                        <button onClick={h.column.getToggleSortingHandler()}>
                          {String(h.column.columnDef.header)} ↕
                        </button>
                      ) : (
                        String(h.column.columnDef.header)
                      )}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {t.getRowModel().rows.map((r) => (
                <tr key={r.id}>
                  {r.getVisibleCells().map((c) => (
                    <td key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="toolbar">
        <button disabled={page === 1} onClick={() => setPage(page - 1)}>
          Previous
        </button>
        Page {page}
        <button disabled={!q.data?.hasMore} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </div>
    </>
  );
}
