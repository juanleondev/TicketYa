import { cn } from "@/lib/utils";

/** A few options side by side, one of them chosen. */
export function Choice<Value extends string>({
  legend,
  name,
  options,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  options: Readonly<Record<Value, string>>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium text-sm">{legend}</legend>
      <div className="flex w-fit gap-1 rounded-lg bg-muted p-1">
        {Object.entries<string>(options).map(([option, label]) => (
          <label
            key={option}
            className={cn(
              "flex h-9 cursor-pointer items-center rounded-md px-4 text-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50 lg:h-7",
              option === value ? "bg-card font-medium text-primary shadow-xs" : "text-muted-foreground",
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={option === value}
              onChange={() => onChange(option as Value)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
