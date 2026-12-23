'use client';
import { Select } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';

type Props = {
  label: string;
  options: { value: string; label: string }[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  title?: string;
};

export function Choice({ label, options, title, ...props }: Props) {
  return (
    <Select.Root {...props}>
      <Select.Trigger aria-label={label} title={title} className="choice">
        <Select.Value />
        <Select.Icon asChild>
          <ChevronDown aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          align="start"
          sideOffset={5}
          collisionPadding={10}
          className="choice-menu"
        >
          <Select.Viewport>
            {options.map((option) => (
              <Select.Item className="choice-item" key={option.value} value={option.value}>
                <Select.ItemText>{option.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check size={15} aria-hidden="true" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
