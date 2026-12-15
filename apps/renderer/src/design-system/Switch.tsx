import { Switch as RadixSwitch } from "radix-ui";

export function Switch({
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  id,
  ariaLabel,
  className = "",
}: {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <RadixSwitch.Root
      id={id}
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className ? `ds-switch ${className}` : "ds-switch"}
    >
      <RadixSwitch.Thumb className="ds-switch-thumb" />
    </RadixSwitch.Root>
  );
}
