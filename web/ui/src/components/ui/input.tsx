import * as React from "react";
import {
  OgField,
  OgInput,
  OgSelect,
  OgTextarea,
  type OgInputProps,
  type OgSelectProps,
  type OgTextareaProps,
} from "@og-ui/react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<HTMLInputElement, OgInputProps>(
  ({ className, type, label, hint, error, invalid, required, id, ...props }, ref) => {
    const [show, setShow] = React.useState(false);
    const autoId = React.useId();

    if (type === "password") {
      const inputId = id ?? autoId;
      const hintId = `${inputId}-hint`;
      const errorId = `${inputId}-error`;
      const isInvalid = Boolean(error || invalid || props["aria-invalid"]);
      const describedBy = [props["aria-describedby"], error ? errorId : hint ? hintId : undefined]
        .filter(Boolean)
        .join(" ") || undefined;

      return (
        <OgField
          label={label}
          hint={hint}
          error={error}
          required={required}
          htmlFor={inputId}
          hintId={hintId}
          errorId={errorId}
        >
          <div className={cn("relative w-full", className)}>
            <input
              ref={ref}
              id={inputId}
              type={show ? "text" : "password"}
              required={required}
              aria-invalid={isInvalid || undefined}
              aria-describedby={describedBy}
              className="og-input w-full !pr-10"
              {...props}
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? "Hide password" : "Show password"}
              aria-pressed={show}
              title={show ? "Hide" : "Show"}
              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-7 h-7 rounded-full text-muted hover:text-foreground hover:bg-[color-mix(in_oklab,var(--og-color-text)_8%,transparent)] transition-colors cursor-pointer"
            >
              {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </OgField>
      );
    }

    return (
      <OgInput
        ref={ref}
        id={id}
        type={type}
        label={label}
        hint={hint}
        error={error}
        invalid={invalid}
        required={required}
        className={className}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, OgTextareaProps>(
  ({ className, ...props }, ref) => (
    <OgTextarea ref={ref} className={cn("font-mono text-[12.5px]", className)} {...props} />
  )
);
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, OgSelectProps>(
  ({ className, ...props }, ref) => <OgSelect ref={ref} className={className} {...props} />
);
Select.displayName = "Select";
