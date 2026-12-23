import type { ChangeEventHandler } from 'react';

interface MovementSelectionTargetProps {
  readonly name: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly title?: string | undefined;
  readonly onChange: ChangeEventHandler<HTMLInputElement>;
}

export function MovementSelectionTarget({ name, ...props }: MovementSelectionTargetProps) {
  return (
    <label className="transaction-select-target">
      <input type="checkbox" aria-label={name} {...props} />
    </label>
  );
}
