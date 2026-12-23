'use client';
import { Command } from 'cmdk';
import { Modal } from '@/components/ui/base';
export function Palette({
  items,
  close,
}: {
  items: { label: string; run: () => void }[];
  close: () => void;
}) {
  return (
    <Modal title="Command menu" open close={close}>
      <Command>
        <Command.Input
          autoFocus
          placeholder="Find a page or action…"
          aria-label="Search commands"
        />
        <Command.List>
          <Command.Empty>No matching commands</Command.Empty>
          {items.map((i) => (
            <Command.Item
              key={i.label}
              onSelect={() => {
                close();
                i.run();
              }}
            >
              {i.label}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </Modal>
  );
}
