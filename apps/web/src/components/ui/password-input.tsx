import { EyeIcon, EyeOffIcon } from "lucide-react"
import * as React from "react"
import { cn } from "@/lib/utils"
import { Input } from "./input"

/** A password field with an eye button to show or hide what was typed. `className` sizes the wrapper. */
function PasswordInput({ className, ...props }: Omit<React.ComponentProps<"input">, "type">) {
  const [shown, setShown] = React.useState(false)
  return (
    <div className={cn("relative", className)}>
      <Input {...props} type={shown ? "text" : "password"} className="pr-9" />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        title={shown ? "Hide password" : "Show password"}
        disabled={props.disabled}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
      >
        {shown ? <EyeOffIcon className="size-4" aria-hidden /> : <EyeIcon className="size-4" aria-hidden />}
      </button>
    </div>
  )
}

export { PasswordInput }
