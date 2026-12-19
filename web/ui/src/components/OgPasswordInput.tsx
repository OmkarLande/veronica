import * as React from "react";
import { OgField, cx, type OgInputProps } from "@og-ui/react";
import { Eye, EyeOff } from "lucide-react";

export interface OgPasswordInputProps extends Omit<OgInputProps, "type"> {}

export const OgPasswordInput = React.forwardRef<HTMLInputElement, OgPasswordInputProps>(
  ({ className, label, hint, error, invalid, required, id, ...props }, ref) => {
    const [show, setShow] = React.useState(false);
    const autoId = React.useId();
    const inputId = id ?? autoId;
    const hintId = `${inputId}-hint`;
    const errorId = `${inputId}-error`;
    const isInvalid = Boolean(error || invalid || props["aria-invalid"]);
    const describedBy =
      [props["aria-describedby"], error ? errorId : hint ? hintId : undefined]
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
        <div className="og-password">
          <input
            ref={ref}
            id={inputId}
            type={show ? "text" : "password"}
            required={required}
            aria-invalid={isInvalid || undefined}
            aria-describedby={describedBy}
            className={cx("og-input !pr-10", className)}
            {...props}
          />
          <button
            type="button"
            className="og-password__toggle"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            title={show ? "Hide" : "Show"}
          >
            {show ? (
              <EyeOff className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Eye className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </OgField>
    );
  }
);
OgPasswordInput.displayName = "OgPasswordInput";
